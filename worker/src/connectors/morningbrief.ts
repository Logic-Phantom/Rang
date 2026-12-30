// MorningBrief 커넥터: state 브랜치의 랭 전용 암호화 내보내기(rang/latest.json.enc)를 읽는다.
// 토큰 RANG_READ_TOKEN 은 MorningBrief 저장소 하나에 Contents 읽기 권한만 가진 fine-grained 토큰이다.
import { logSafe } from '../privacy/policy';
import type { AppDeps, Env } from '../env';
import { kstDay } from '../lib/time';
import { decryptShared } from '../security/crypto';
import { DEMO_DIGESTS, DEMO_FIXEDCOST_REPORT } from './demoData';

export type ServiceKey = 'jarvis' | 'fixedcost' | 'chiply' | 'cheongyak';
export type ServiceState = 'ok' | 'partial' | 'late' | 'error' | 'auth';

export interface Metric {
  label: string;
  value: number;
  unit: string;
  tone?: string;
}
export interface Digest {
  date: string;
  headline: string;
  lines: string[];
  metrics: Metric[];
  level?: string;
  report_url?: string;
}
export interface ServiceSnapshot {
  key: ServiceKey;
  name: string;
  state: ServiceState;
  digest: Digest | null;
  report: Record<string, unknown> | null;
  fetchedAt: string | null;
  /** 오늘(KST) 것이고 state 가 ok/partial 인지 */
  fresh: boolean;
  /** 원래 자료의 날짜와 내용 유무. digest 는 오늘 것이 아니면 비우므로, 지난 주기를 볼 때는 이것을 쓴다 */
  digestDate?: string | null;
  digestEmpty?: boolean;
}
export interface BriefSnapshot {
  available: boolean;
  /** 읽지 못한 이유(사용자에게 보여 줄 문장) */
  reason: string | null;
  generatedAt: string | null;
  services: Partial<Record<ServiceKey, ServiceSnapshot>>;
}

const NAMES: Record<ServiceKey, string> = { jarvis: '자비스', fixedcost: '고정비', chiply: '칩플리', cheongyak: '청약' };

interface ExportFile {
  schema: string;
  generated_at: string;
  services: { key: ServiceKey; name?: string; state: ServiceState; digest: Digest | null; report?: Record<string, unknown> | null; fetched_at?: string | null }[];
}

export function normalize(file: ExportFile, today: string): BriefSnapshot {
  const services: BriefSnapshot['services'] = {};
  for (const s of file.services ?? []) {
    if (!(s.key in NAMES)) continue;
    const isToday = s.digest?.date === today;
    // 빠진 칸이 있어도 답 전체가 멈추지 않게 빈 값으로 맞춘다. 비었다는 것은 쓰는 쪽에서 말한다
    const digest = s.digest && { ...s.digest, headline: s.digest.headline ?? '', lines: s.digest.lines ?? [], metrics: s.digest.metrics ?? [] };
    const fresh = isToday && (s.state === 'ok' || s.state === 'partial');
    services[s.key] = {
      key: s.key,
      name: s.name ?? NAMES[s.key],
      // 오늘 것이 아니면 어제 값을 오늘처럼 쓰지 않도록 digest 를 비운다
      state: isToday || s.state === 'error' || s.state === 'auth' ? s.state : 'late',
      digest: isToday ? digest : null,
      report: isToday ? (s.report ?? null) : null,
      fetchedAt: s.fetched_at ?? null,
      fresh,
      digestDate: s.digest?.date ?? null,
      digestEmpty: !!s.digest && !s.digest.headline && !s.digest.lines?.length,
    };
  }
  return { available: true, reason: null, generatedAt: file.generated_at ?? null, services };
}

function demo(now: Date): BriefSnapshot {
  const today = kstDay(now);
  const file: ExportFile = {
    schema: 'rang-export.v1',
    generated_at: now.toISOString(),
    services: (Object.keys(NAMES) as ServiceKey[]).map((key) => ({
      key,
      state: key === 'chiply' ? 'partial' : 'ok',
      digest: { ...(DEMO_DIGESTS[key] as unknown as Digest), date: today },
      report: key === 'fixedcost' ? (DEMO_FIXEDCOST_REPORT as unknown as Record<string, unknown>) : null,
      fetched_at: now.toISOString(),
    })),
  };
  return normalize(file, today);
}

const cache = new Map<string, { at: number; value: BriefSnapshot }>();

export async function loadBrief(env: Env, deps: AppDeps, opts: { /** 5분 캐시를 쓰지 않는다 */ fresh?: boolean } = {}): Promise<BriefSnapshot> {
  const now = deps.now();
  if (env.APP_MODE === 'demo') return demo(now);
  if (!env.RANG_READ_TOKEN || !env.RANG_SHARE_KEY) {
    return { available: false, reason: '아침 브리핑 연결이 아직 설정되지 않았어요(RANG_READ_TOKEN·RANG_SHARE_KEY).', generatedAt: null, services: {} };
  }
  const hit = cache.get('brief');
  if (!opts.fresh && hit && now.getTime() - hit.at < 5 * 60_000) return hit.value;
  const repo = env.MORNINGBRIEF_REPO ?? 'Logic-Phantom/MorningBrief';
  const path = env.MORNINGBRIEF_PATH ?? 'rang/latest.json.enc';
  try {
    const res = await deps.fetch(`https://api.github.com/repos/${repo}/contents/${path}?ref=state`, {
      headers: {
        authorization: `Bearer ${env.RANG_READ_TOKEN}`,
        accept: 'application/vnd.github.raw+json',
        'user-agent': 'rang-worker',
        'x-github-api-version': '2022-11-28',
      },
    });
    if (res.status === 401 || res.status === 403) return { available: false, reason: '아침 브리핑 읽기 토큰이 만료됐거나 권한이 없어요.', generatedAt: null, services: {} };
    if (res.status === 404) return { available: false, reason: '아침 브리핑에 랭용 내보내기가 아직 없어요.', generatedAt: null, services: {} };
    if (!res.ok) return { available: false, reason: `아침 브리핑을 읽지 못했어요(HTTP ${res.status}).`, generatedAt: null, services: {} };
    const plain = await decryptShared(env.RANG_SHARE_KEY, await res.text());
    const value = normalize(JSON.parse(plain) as ExportFile, kstDay(now));
    cache.set('brief', { at: now.getTime(), value });
    return value;
  } catch (err) {
    console.error('morningbrief_load_failed', logSafe((err as Error).message));
    return { available: false, reason: '아침 브리핑을 읽는 중 오류가 났어요.', generatedAt: null, services: {} };
  }
}

export function metric(d: Digest | null | undefined, label: string): number | null {
  const m = d?.metrics?.find((x) => x.label === label);
  return typeof m?.value === 'number' ? m.value : null;
}

/** 자비스의 우산 판정. needed·later(늦게 비 소식)는 챙긴다. unknown 은 모름 */
const umbrellaVerdict = (state: unknown): boolean | null => (state === 'needed' || state === 'later' ? true : state === 'not_needed' ? false : null);

/** 오늘 우산이 필요한지. 모르면 null. "우산 필요 없음"에도 우산이라는 글자가 있어 글자만 보고 판단하지 않는다 */
export function needsUmbrella(s: Pick<ServiceSnapshot, 'digest' | 'report'> | null | undefined): boolean | null {
  // 자비스 보고서의 판정이 먼저다. unknown 은 아래 문구와 강수확률로 본다
  const verdict = umbrellaVerdict((s?.report?.weather as { umbrella?: unknown } | null | undefined)?.umbrella);
  if (verdict !== null) return verdict;
  const headline = s?.digest?.headline ?? '';
  if (/우산\S*\s*(필요\s*없|없어도)/.test(headline)) return false;
  if (/우산\S*\s*챙|비 소식/.test(headline) || (metric(s?.digest, '강수확률') ?? 0) >= 60) return true;
  return null;
}

export interface DayForecast {
  /** KST YYYY-MM-DD */
  date: string;
  lo: number;
  hi: number;
  rain: number | null;
  umbrella: boolean | null;
}
/** 내일 이후 예보(자비스 보고서의 weather.daily). 예보가 없는 날은 목록에 없다. 우산은 needsUmbrella 와 같은 기준 */
export function dailyForecast(s: Pick<ServiceSnapshot, 'report'> | null | undefined): DayForecast[] {
  const daily = (s?.report?.weather as { daily?: unknown } | null | undefined)?.daily;
  if (!Array.isArray(daily)) return [];
  return (daily as { date?: unknown; tmin?: unknown; tmax?: unknown; pop?: unknown; umbrella?: unknown }[]).flatMap((d) => {
    if (typeof d?.date !== 'string' || typeof d.tmin !== 'number' || typeof d.tmax !== 'number') return [];
    const rain = typeof d.pop === 'number' ? d.pop : null;
    return [{ date: d.date, lo: d.tmin, hi: d.tmax, rain, umbrella: umbrellaVerdict(d.umbrella) ?? ((rain ?? 0) >= 60 ? true : null) }];
  });
}

/** 원 → "43.8만원" */
export function won(v: number): string {
  if (Math.abs(v) >= 10_000) return `${(Math.round(v / 1000) / 10).toLocaleString('ko-KR')}만원`;
  return `${Math.round(v).toLocaleString('ko-KR')}원`;
}
