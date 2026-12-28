// 자동화 건강검진(D-67). 정해진 규칙으로만 판단하고, 확인하지 못한 것을 정상으로 적지 않는다. 자동 재실행은 없다.
// 읽는 것: 재실행에 쓰는 기존 토큰의 GitHub 실행 이력, MorningBrief 내보내기. 새 외부 연결은 만들지 않는다.
import { HEALTH_LABEL, HEALTH_PROBLEMS, type HealthRow, type HealthState, type HealthView } from '../../../shared/ops';
import { APP_ONLY_KINDS } from '../alerts/policy';
import { kindPref, logTransition, raiseAlert } from '../alerts/store';
import { loadBrief, type BriefSnapshot, type ServiceKey } from '../connectors/morningbrief';
import type { AppDeps, Env } from '../env';
import { all, first, run } from '../lib/db';
import { fromKst, kstDay, kstParts } from '../lib/time';
import { logSafe } from '../privacy/policy';
import { GH, ghJson, mapRunStatus, workflowList, type GhRun } from '../workflows/tracker';
import { safeLink } from './links';

export const HEALTH_INTERVAL_MS = 3 * 3600_000;
const SNAPSHOT = 'ops_health';
/** GitHub 예약 실행은 늦게 시작할 수 있다. 마지막 예비 시각에서 이만큼 더 기다린 뒤에만 누락으로 본다 */
export const GRACE_MS = 2 * 3600_000;
/** 외부 예약(HQ·디스패처)은 GitHub 예약보다 먼저 돌린다(예: 06:50 과 07:26). 이만큼 이른 실행까지 이번 주기로 본다 */
export const EARLY_MS = 3 * 3600_000;
/** 연속 실패가 이만큼이면 반복 실패 */
export const REPEAT_FAILURES = 3;
const MIN = 60_000;
const DAY = 86_400_000;

export interface Schedule {
  /** KST. 첫 번째가 본 실행, 나머지는 예비 */
  times: string[];
  /** 매주 하는 것만(0=일요일) */
  dow?: number;
  /** 기본(GRACE_MS)보다 오래 기다려야 하는 것만 */
  graceMs?: number;
}
export interface Target {
  key: string;
  label: string;
  schedule: Schedule;
  /** 새로 만든 작업의 시작일(KST). 이보다 앞선 주기는 누락으로 보지 않는다 */
  since?: string;
  /** 실행 이력을 볼 저장소와 워크플로. 없으면 볼 길이 없는 이유 */
  runs?: { repo: string; workflow: string };
  noRuns?: string;
  /** MorningBrief 내보내기로 결과물을 확인할 수 있는 서비스 */
  output?: ServiceKey | 'brief';
}

const PRIVATE_REPO = '비공개 저장소라 랭의 토큰으로 실행 이력을 볼 수 없어요.';
/** 예정 시각은 각 저장소 .github/workflows 의 cron 을 KST 로 옮긴 것(2026-12-23 확인). cron 을 바꾸면 여기도 바꾼다 */
export const TARGETS: Target[] = [
  { key: 'jarvis', label: '자비스', schedule: { times: ['06:47', '08:23'] }, output: 'jarvis' },
  { key: 'fixedcost', label: '고정비', schedule: { times: ['07:19', '08:43'] }, output: 'fixedcost' },
  { key: 'chiply', label: '칩플리', schedule: { times: ['07:13', '08:37'] }, output: 'chiply' },
  { key: 'cheongyak', label: '청약', schedule: { times: ['07:26', '08:49'] }, output: 'cheongyak' },
  { key: 'benefits', label: '정부 혜택 수집', schedule: { times: ['19:23'], dow: 0, graceMs: 12 * 3600_000 /* GitHub 예약이 6시간 넘게 밀린 적이 있다(2026-12-27) */ }, since: '2026-12-22', runs: { repo: 'Logic-Phantom/SubscriptionRadar', workflow: 'benefits.yml' } },
  { key: 'morningbrief', label: '아침 브리핑', schedule: { times: ['07:12', '09:10'] }, noRuns: '실행 이력 권한은 없고 결과물만 확인해요.', output: 'brief' },
  { key: 'issueflow', label: '이슈플로우', schedule: { times: ['07:00', '12:40', '19:40'] }, runs: { repo: 'Logic-Phantom/IssueFlow-', workflow: 'daily.yml' } },
  { key: 'haru', label: '하루발견', schedule: { times: ['06:35', '07:10', '12:40'] }, runs: { repo: 'Logic-Phantom/haru-discovery', workflow: 'daily-facebook.yml' } },
  { key: 'factbok', label: '팩트복AI', schedule: { times: ['07:00', '12:40'] }, noRuns: PRIVATE_REPO },
  { key: 'strange', label: '기묘한 기록', schedule: { times: ['06:30'] }, noRuns: PRIVATE_REPO },
];
/** 존재는 알지만 이 기준으로 보지 않는 것. 정상으로 적지 않는다 */
const UNWATCHED: { key: string; label: string; reason: string }[] = [{ key: 'automatehq', label: 'HQ 스케줄러', reason: '10분마다 도는 작업이라 하루 단위 기준에 맞지 않아요. HQ 장애는 기존 알림으로 와요.' }];

// ---------------- 공통 실행 요약(docs/RUN_SUMMARY_SCHEMA.md, schema_version 1) ----------------
export interface RunSummary {
  status: string;
  model_requested: string | null;
  model_actual: string | null;
  fallback_used: boolean | null;
  analytics_status: string | null;
  error_code: string | null;
}
/** 모르는 버전이나 모양이면 null(판단 보류). 추정해서 읽지 않는다 */
export function parseRunSummary(raw: unknown): RunSummary | null {
  const v = raw as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || v.schema_version !== 1 || !['PASS', 'PARTIAL', 'FAIL', 'BLOCKED'].includes(String(v.status))) return null;
  const s = (x: unknown) => (typeof x === 'string' ? x : null);
  return { status: String(v.status), model_requested: s(v.model_requested), model_actual: s(v.model_actual), fallback_used: typeof v.fallback_used === 'boolean' ? v.fallback_used : null, analytics_status: s(v.analytics_status), error_code: s(v.error_code) };
}

/** 다른 모델이 답했는지. -001, -preview-09-2026 같은 버전 꼬리표만 다르면 같은 모델, -lite 는 다른 모델 */
export function modelReplaced(s: Pick<RunSummary, 'model_requested' | 'model_actual'>): boolean {
  if (!s.model_requested || !s.model_actual) return false;
  const [want, got] = [s.model_requested, s.model_actual].map((m) => m.replace(/^models\//, '')) as [string, string];
  return got !== want && !(got.startsWith(want) && /^-(\d{3}|(preview-)?\d{2}-\d{4})$/.test(got.slice(want.length)));
}

// ---------------- 규칙(순수 함수) ----------------
export interface RunObs {
  at: string;
  status: 'completed' | 'failed' | 'cancelled' | 'running';
  url: string | null;
}
export interface OutputObs {
  /** 결과물이 만들어진 시각. 모르면 null */
  at: string | null;
  /** 이번 주기의 결과물인지 */
  current: boolean;
  empty: boolean;
}
export interface HealthInput {
  now: Date;
  schedule: Schedule;
  since?: string;
  /** 최근 것부터. null = 볼 길이 없음 */
  runs: RunObs[] | null;
  runsReason?: string | null;
  /** 읽기에 실패함(권한이 아니라 일시 오류) */
  runsError?: boolean;
  /** undefined = 확인할 결과물이 없는 작업, null = 읽지 못함 */
  output?: OutputObs | null;
  /** undefined = 실행 요약을 받지 못함 */
  summary?: unknown;
}
export interface Verdict {
  state: HealthState;
  reason: string;
  lastRunAt: string | null;
  outputAt: string | null;
  sourceUrl: string | null;
  /** 이번 주기의 날짜(같은 문제를 하루에 한 번만 카드로 만든다) */
  cycle: string;
}

const graceOf = (s: Schedule) => s.graceMs ?? GRACE_MS;
/** 지금 봐야 할 주기: 본 실행 시각이 지난 가장 최근 날 */
export function cycleOf(s: Schedule, now: Date): { start: Date; deadline: Date; day: string } {
  const [h, m] = s.times[0]!.split(':').map(Number) as [number, number];
  const p = kstParts(now);
  let start = fromKst(p.y, p.m, p.d, h, m);
  while (start > now || (s.dow !== undefined && kstParts(start).dow !== s.dow)) start = new Date(start.getTime() - DAY);
  const last = s.times.at(-1)!.split(':').map(Number) as [number, number];
  const k = kstParts(start);
  return { start, deadline: new Date(fromKst(k.y, k.m, k.d, last[0], last[1]).getTime() + graceOf(s)), day: kstDay(start) };
}

const beforeStart = (since: string | undefined, day: string) => !!since && day < since;

export function judge(i: HealthInput): Verdict {
  const c = cycleOf(i.schedule, i.now);
  const latest = i.runs?.[0] ?? null;
  const base = { lastRunAt: latest?.at ?? null, outputAt: i.output?.at ?? null, sourceUrl: latest?.url ?? null, cycle: c.day };
  const v = (state: HealthState, reason: string): Verdict => ({ ...base, state, reason });
  const late = i.now >= c.deadline;
  const outputOk = !!i.output && i.output.current && !i.output.empty;

  if (!i.runs) {
    if (i.output === undefined) return v(i.runsError ? 'unknown' : 'unlinked', i.runsReason ?? '실행 이력을 볼 길이 없어요.');
    if (!i.output) return v('unlinked', '결과물을 읽지 못했어요.');
    if (outputOk) return v('ok', '실행 이력은 못 보지만 이번 결과물이 있어요.');
    if (!late) return v('waiting', '아직 기다리는 시간 안이에요.');
    return i.output.current ? v('empty_output', '결과물이 비어 있어요.') : v('stale', '마지막 결과물이 이번 주기 것이 아니에요.');
  }

  // 일찍 시작한 실행도 이번 주기로 본다
  const mine = i.runs.filter((r) => Date.parse(r.at) >= c.start.getTime() - EARLY_MS);
  const good = mine.find((r) => r.status === 'completed');
  if (!good) {
    if (mine.some((r) => r.status === 'running')) return v('waiting', '지금 실행 중이에요.');
    const failed = mine.find((r) => r.status === 'failed');
    if (failed) {
      const settled = i.runs.filter((r) => r.status === 'completed' || r.status === 'failed');
      const ok = settled.findIndex((r) => r.status === 'completed');
      const streak = ok < 0 ? settled.length : ok;
      if (streak >= REPEAT_FAILURES) return { ...v('failed_repeat', `최근 실행이 ${streak}번 이어서 실패했어요.`), sourceUrl: failed.url };
      if (!late) return { ...v('waiting', '실패했지만 예비 실행이나 기다리는 시간이 남았어요.'), sourceUrl: failed.url };
      return { ...v('failed', '이번 주기에 성공한 실행이 없어요.'), sourceUrl: failed.url };
    }
    if (beforeStart(i.since, c.day)) return v('waiting', '새로 만든 작업이라 첫 예정 시각을 기다리고 있어요.');
    if (!late) return v('waiting', '예정 시각은 지났지만 아직 기다리는 시간 안이에요.');
    if (mine.length) return v('unknown', '이번 주기의 실행이 취소돼 판단하지 않았어요.');
    return v('missed', `예정 시각과 허용 지연 ${graceOf(i.schedule) / 3600_000}시간이 지났는데 실행 기록이 없어요.`);
  }
  base.sourceUrl = good.url;

  // 실행이 성공했어도 결과물을 본 것만 정상으로 적는다
  if (i.output && !outputOk && late) return i.output.current ? v('empty_output', '실행은 성공했지만 결과물이 비어 있어요.') : v('stale', '실행은 성공했지만 결과물이 이번 주기 것이 아니에요.');
  if (i.summary !== undefined) {
    const s = parseRunSummary(i.summary);
    if (!s) return v('unknown', '실행 요약의 버전이나 모양을 몰라서 판단하지 않았어요.');
    if (s.status === 'FAIL' || s.status === 'BLOCKED') return v('failed', `실행 요약의 상태가 ${s.status}예요${s.error_code ? `(${s.error_code})` : ''}.`);
    if (s.analytics_status === 'api_disabled' || s.analytics_status === 'no_scope') return v('source_error', `지표 수집 상태가 ${s.analytics_status}예요.`);
    if (s.status === 'PARTIAL') return v('unknown', '실행 요약이 일부만 됐다고 적어서 판단하지 않았어요.');
    if (s.fallback_used || modelReplaced(s)) return v('fallback', `요청한 모델은 ${s.model_requested ?? '확인 못 함'}, 실제로 답한 모델은 ${s.model_actual ?? '확인 못 함'}예요.`);
  }
  if (outputOk) return v('ok', '실행과 이번 결과물을 모두 확인했어요.');
  return v('ran', i.output === undefined ? '실행은 성공했어요. 결과물은 랭에서 확인할 수 없어요.' : '실행은 성공했어요. 결과물은 아직 확인하지 못했어요.');
}

const SUGGEST: Partial<Record<HealthState, string>> = {
  failed: '실행 로그에서 실패한 단계를 확인하세요.',
  failed_repeat: '같은 원인이 이어지는지 로그를 비교하세요. 게시나 발송이 있는 작업은 중복 실행에 주의하세요.',
  missed: 'GitHub Actions에서 예약이 꺼져 있지 않은지 확인하세요.',
  empty_output: '원천 사이트나 수집 조건이 바뀌었는지 확인하세요.',
  stale: '결과물을 올리는 단계가 성공했는지 확인하세요.',
  source_error: 'API 사용 설정과 권한 범위를 확인하세요.',
  fallback: '기본 모델의 한도나 장애를 확인하세요. 결과는 만들어졌어요.',
};

// ---------------- 자료 읽기 ----------------
async function readRuns(env: Env, deps: AppDeps, t: Target): Promise<Pick<HealthInput, 'runs' | 'runsReason' | 'runsError'>> {
  if (t.noRuns) return { runs: null, runsReason: t.noRuns };
  const entry = workflowList(env).find((w) => w.key === t.key);
  const where = t.runs ?? (entry && { repo: entry.repo, workflow: entry.workflow });
  if (!where || !env.RANG_DISPATCH_TOKEN) return { runs: null, runsReason: '실행 이력을 읽을 토큰이나 대상 설정이 없어요.' };
  try {
    const r = await ghJson<{ workflow_runs?: GhRun[] }>(env, deps, `${GH}/repos/${where.repo}/actions/workflows/${encodeURIComponent(where.workflow)}/runs?branch=${entry?.ref ?? 'main'}&per_page=15`);
    if ([401, 403, 404].includes(r.status)) return { runs: null, runsReason: `실행 이력을 볼 권한이 없어요(HTTP ${r.status}).` };
    if (!r.ok || !Array.isArray(r.body?.workflow_runs)) return { runs: null, runsError: true, runsReason: `실행 이력을 읽지 못했어요(HTTP ${r.status}).` };
    return {
      runs: r.body.workflow_runs
        .map((x): RunObs => {
          const s = mapRunStatus(x);
          return { at: x.run_started_at ?? x.created_at, status: s === 'completed' || s === 'failed' || s === 'cancelled' ? s : 'running', url: safeLink(x.html_url) };
        })
        // 응답 순서를 믿지 않는다
        .sort((a, b) => b.at.localeCompare(a.at)),
    };
  } catch (err) {
    console.error('health_runs_failed', t.key, logSafe((err as Error)?.message ?? String(err)));
    return { runs: null, runsError: true, runsReason: '실행 이력을 읽지 못했어요(연결 오류).' };
  }
}

/** 자정부터 다음 예정 시각까지는 어제 만든 것이 이번 주기의 결과물이다 */
export function readOutput(t: Pick<Target, 'output' | 'schedule'>, brief: BriefSnapshot | null, now: Date): OutputObs | null | undefined {
  if (!t.output) return undefined;
  if (!brief?.available) return null;
  const { day } = cycleOf(t.schedule, now);
  if (t.output === 'brief') return { at: brief.generatedAt, current: !!brief.generatedAt && kstDay(new Date(brief.generatedAt)) >= day, empty: !Object.values(brief.services).some((s) => s?.digest || (s?.digestDate && !s.digestEmpty)) };
  const s = brief.services[t.output];
  const date = s?.digestDate ?? s?.digest?.date ?? null;
  return { at: s?.fetchedAt ?? null, current: !!date && date >= day, empty: s?.digestEmpty ?? (!!s?.digest && !s.digest.headline && !s.digest.lines.length) };
}

/** 데모: 화면에서 여러 상태를 볼 수 있게 가짜 관측을 같은 규칙에 넣는다 */
function demoInput(t: Target, now: Date): Partial<HealthInput> {
  const c = cycleOf(t.schedule, now);
  const run = (min: number, status: RunObs['status'], days = 0): RunObs => ({ at: new Date(c.start.getTime() + min * MIN - days * DAY).toISOString(), status, url: null });
  if (t.key === 'issueflow') return { runs: [run(4, 'failed'), run(4, 'failed', 1), run(4, 'failed', 2)] };
  if (t.key === 'haru') return { runs: [run(3, 'completed')], summary: { schema_version: 1, status: 'PASS', model_requested: 'gemini-3.8-flash', model_actual: 'gemini-3.5-flash-lite', fallback_used: true } };
  if (t.key === 'benefits') return { runs: [run(5, 'completed')] };
  return t.noRuns ? {} : { runs: [run(6, 'completed')] };
}

// ---------------- 점검 실행과 저장 ----------------
interface Saved {
  checkedAt: string;
  rows: HealthRow[];
  /** 대상별로 마지막에 카드로 만든 문제("상태:주기") */
  raised: Record<string, string>;
}
async function load(env: Env): Promise<Saved | null> {
  const r = await first<{ data_json: string }>(env.DB, `SELECT data_json FROM change_snapshots WHERE source = ?`, SNAPSHOT);
  try {
    return r ? (JSON.parse(r.data_json) as Saved) : null;
  } catch {
    return null;
  }
}

/** 브리핑 서비스는 기존 장애 알림과 같은 원인 ID 를 써서 한 카드로 묶는다 */
const causeOf = (t: Target) => (t.output && t.output !== 'brief' ? `svc:${t.key}` : `health:${t.key}`);

export async function runHealthCheck(env: Env, deps: AppDeps): Promise<HealthView> {
  const now = deps.now();
  const demo = env.APP_MODE === 'demo';
  const [brief, prev, pref] = await Promise.all([loadBrief(env, deps).catch(() => null), load(env), kindPref(env, 'health')]);
  const raised = { ...prev?.raised };
  const rows = await Promise.all(
    TARGETS.map(async (t) => {
      const obs = demo ? { runs: null, runsReason: t.noRuns, ...demoInput(t, now) } : await readRuns(env, deps, t);
      const v = judge({ now, schedule: t.schedule, since: t.since, output: readOutput(t, brief, now), ...obs });
      const row: HealthRow = {
        key: t.key,
        label: t.label,
        state: v.state,
        reason: v.reason,
        suggestion: SUGGEST[v.state] ?? null,
        schedule: `${t.schedule.dow === undefined ? '매일' : `매주 ${'일월화수목금토'[t.schedule.dow]}요일`} ${t.schedule.times.join(', ')}. 마지막 시각에서 ${graceOf(t.schedule) / 3600_000}시간까지 기다림`,
        lastRunAt: v.lastRunAt,
        outputAt: v.outputAt,
        sourceUrl: v.sourceUrl,
      };
      return { t, v, row };
    }),
  );
  for (const { t, v, row } of rows) {
    const cause = causeOf(t);
    if (HEALTH_PROBLEMS.includes(v.state)) {
      const mark = `${v.state}:${v.cycle}`;
      if (raised[t.key] === mark || pref.muted) continue;
      await raiseAlert(env, now, { kind: 'health', causeKey: cause, title: `${t.label}: ${HEALTH_LABEL[v.state]}`, detail: [row.reason, row.suggestion].filter(Boolean).join(' '), ref: v.state, incidentTitle: `${t.label} 장애` });
      raised[t.key] = mark;
    } else if (v.state === 'ok' || (v.state === 'waiting' && beforeStart(t.since, v.cycle)) || (v.state === 'ran' && /^(failed|failed_repeat|missed):/.test(raised[t.key] ?? ''))) {
      // 회복을 직접 확인했을 때만 닫는다. 다른 원천이 함께 묶인 카드는 건드리지 않는다
      for (const r of await all<{ id: string; status: 'open' | 'snoozed'; kind: string }>(env.DB, `SELECT id, status, kind FROM alert_items WHERE cause_key = ? AND status IN ('open','snoozed')`, cause)) {
        if (!APP_ONLY_KINDS.has(r.kind)) continue;
        await run(env.DB, `UPDATE alert_items SET status = 'resolved', last_at = ? WHERE id = ?`, now.toISOString(), r.id);
        await logTransition(env, now, r.id, r.status, 'resolved', 'system', '회복 확인');
      }
      delete raised[t.key];
    }
  }
  const saved: Saved = { checkedAt: now.toISOString(), rows: rows.map((r) => r.row), raised };
  await run(
    env.DB,
    `INSERT INTO change_snapshots (source, data_json, fingerprint, compared_at, updated_at) VALUES (?,?,'',?,?)
     ON CONFLICT(source) DO UPDATE SET data_json = excluded.data_json, compared_at = excluded.compared_at, updated_at = excluded.updated_at`,
    SNAPSHOT,
    JSON.stringify(saved),
    now.toISOString(),
    now.toISOString(),
  );
  return view(saved);
}

const view = (s: Saved | null): HealthView => ({
  checkedAt: s?.checkedAt ?? null,
  rows: s ? [...s.rows, ...UNWATCHED.map((u) => ({ ...u, state: 'unwatched' as const, suggestion: null, schedule: null, lastRunAt: null, outputAt: null, sourceUrl: null }))] : [],
  summaryLink: { state: 'unlinked', reason: '공통 실행 요약은 GitHub Actions 로그에만 있어 랭이 읽지 못해요. 모델 폴백과 지표 권한 이상은 아직 여기서 알 수 없어요.' },
});
export const getHealth = async (env: Env): Promise<HealthView> => view(await load(env));
export async function healthDue(env: Env, now: Date): Promise<boolean> {
  const s = await load(env);
  return !s || now.getTime() - Date.parse(s.checkedAt) >= HEALTH_INTERVAL_MS;
}
