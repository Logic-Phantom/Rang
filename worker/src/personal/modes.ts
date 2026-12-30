// R50-04 모드: 집중·업무·외출·수면·회의(하나) + 절약·프라이버시(덧씌움). 합친 정책은 가장 제한적인 쪽.
// 상태는 설정 한 줄(mode.state)에 두어 새로고침·재시작 뒤에도 유지된다. 모드 전환은 승인을 대신하지 않는다.
import { ACTIVITY_MODES, MODE_LABEL, type ActiveMode, type Mode, type ModePolicy, type ModeStateDto, type ModeSummaryDto } from '../../../shared/personal';
import { APP_ONLY_KINDS, SENDABLE_SQL } from '../alerts/policy';
import type { AppDeps, Env } from '../env';
import { all, run } from '../lib/db';
import { featureOn } from '../lib/features';
import { getSetting, putSetting } from '../lib/kv';
import { fmtKst, fromKst, hmKst, kstParts } from '../lib/time';
import { lifeForKakao } from '../life/kakaoDetail';

const STATE_KEY = 'mode.state';
const SUMMARY_KEY = 'mode.lastSummary';
const MAX_MS = 24 * 3600_000;

export const NO_POLICY: ModePolicy = { holdAlerts: 'none', tts: true, ai: true, background: true, maskNotify: false, maskScreens: false };
const RANK = { none: 0, p2: 1, non_urgent: 2 } as const;
const isActivity = (m: string) => (ACTIVITY_MODES as readonly string[]).includes(m);

export function policyOf(active: ActiveMode[]): ModePolicy {
  const p: ModePolicy = { ...NO_POLICY };
  const hold = (h: ModePolicy['holdAlerts']) => {
    if (RANK[h] > RANK[p.holdAlerts]) p.holdAlerts = h;
  };
  for (const a of active) {
    if (a.mode === 'focus') hold('non_urgent');
    if (a.mode === 'work') hold('p2');
    if (a.mode === 'sleep' || a.mode === 'meeting') {
      hold('non_urgent');
      p.tts = false;
    }
    if (a.mode === 'saving') {
      p.ai = false;
      p.background = false;
    }
    if (a.mode === 'privacy') {
      p.tts = false;
      p.maskNotify = true;
      p.maskScreens = true;
    }
  }
  return p;
}

/** 이 정책에서 지금 보류할 알림인지(P0 과 직접 정한 알림은 늘 보낸다) */
export function holds(p: ModePolicy, priority: string, explicit: boolean): boolean {
  if (explicit || priority === 'P0') return false;
  if (p.holdAlerts === 'non_urgent') return true;
  return p.holdAlerts === 'p2' && priority === 'P2';
}

async function readActive(env: Env): Promise<ActiveMode[]> {
  return getSetting<ActiveMode[]>(env.DB, STATE_KEY, []);
}
/** 만료되지 않은 켜진 모드 */
export async function activeModes(env: Env, now: Date): Promise<ActiveMode[]> {
  if (!(await featureOn(env.DB, 'personal').catch(() => false))) return [];
  return (await readActive(env)).filter((a) => !a.until || a.until > now.toISOString());
}
export async function modePolicy(env: Env, now: Date): Promise<ModePolicy> {
  return policyOf(await activeModes(env, now).catch(() => []));
}
export async function modeState(env: Env, now: Date): Promise<ModeStateDto> {
  const on = await featureOn(env.DB, 'personal').catch(() => false);
  const active = on ? await activeModes(env, now) : [];
  return { active, policy: policyOf(active), lastSummary: on ? await getSetting<ModeSummaryDto | null>(env.DB, SUMMARY_KEY, null) : null, on };
}

export class ModeError extends Error {}

export async function startMode(env: Env, deps: AppDeps, mode: Exclude<Mode, 'general'>, until: Date | null): Promise<{ state: ModeStateDto; ended: ModeSummaryDto[] }> {
  const now = deps.now();
  if (until && (until <= now || until.getTime() - now.getTime() > MAX_MS)) throw new ModeError('끝나는 시각은 지금부터 24시간 안이어야 해요.');
  const cur = await activeModes(env, now);
  const ended: ModeSummaryDto[] = [];
  // 활동 모드는 하나: 다른 활동 모드를 켜면 앞의 것을 끝내고 요약
  const replaced = isActivity(mode) ? cur.filter((a) => isActivity(a.mode)) : cur.filter((a) => a.mode === mode);
  for (const r of replaced) if (r.mode !== mode) ended.push(await summarize(env, deps, r));
  const same = replaced.find((r) => r.mode === mode);
  const next = [...cur.filter((a) => !replaced.includes(a)), { mode, since: same?.since ?? now.toISOString(), until: until?.toISOString() ?? null }];
  await putSetting(env.DB, STATE_KEY, next, now);
  const { pokeAgenda } = await import('../agenda/Agenda');
  await pokeAgenda(env).catch(() => undefined);
  return { state: await modeState(env, now), ended };
}

/** mode 를 주면 그 모드만, 없으면 모두 끝낸다 */
export async function endMode(env: Env, deps: AppDeps, mode?: Exclude<Mode, 'general'> | null): Promise<{ state: ModeStateDto; ended: ModeSummaryDto[] }> {
  const now = deps.now();
  const cur = await activeModes(env, now);
  const stop = mode ? cur.filter((a) => a.mode === mode) : cur;
  await putSetting(env.DB, STATE_KEY, cur.filter((a) => !stop.includes(a)), now);
  const ended: ModeSummaryDto[] = [];
  for (const a of stop) ended.push(await summarize(env, deps, a));
  return { state: await modeState(env, now), ended };
}

/** Agenda: 끝 시각이 지난 모드를 닫고, 남은 것이 있으면 요약 한 번 보낸다 */
export async function expireModes(env: Env, deps: AppDeps): Promise<number> {
  if (!(await featureOn(env.DB, 'personal').catch(() => false))) return 0;
  const now = deps.now();
  const all0 = await readActive(env);
  const done = all0.filter((a) => a.until && a.until <= now.toISOString());
  if (!done.length) return 0;
  const rest = all0.filter((a) => !done.includes(a));
  await putSetting(env.DB, STATE_KEY, rest, now);
  const { notifyMe } = await import('../notify/notify');
  for (const a of done) {
    const s = await summarize(env, deps, a);
    if (s.remaining.length) await notifyMe(env, deps, s.text.slice(0, 400), '/today', summaryText(s, (await lifeForKakao(env, s.remaining)).map((r) => ({ ...r, dueAt: null }))));
  }
  return done.length;
}

export async function nextModeEndAt(env: Env, now: Date): Promise<number> {
  const xs = await activeModes(env, now).catch(() => [] as ActiveMode[]);
  return Math.min(Infinity, ...xs.filter((a) => a.until).map((a) => new Date(a.until!).getTime()));
}

interface HeldRow {
  id: string;
  title: string;
  kind: string;
  priority: string;
  due_at: string | null;
  cause_key: string;
  last_at: string;
}
/** list: 보여 줄 목록(카톡은 생활 정보를 가린 목록) */
function summaryText(s: Omit<ModeSummaryDto, 'text'>, list = s.remaining): string {
  const head = `${MODE_LABEL[s.mode]} 모드 끝(${hmKst(new Date(s.since))}~${hmKst(new Date(s.endedAt))})`;
  if (!s.remaining.length) return `${head} — 남은 알림 없음${s.closed ? `(그사이 해결·마감 지남 ${s.closed}개)` : ''}`;
  const rows = list.slice(0, 6).map((r) => `— ${r.title}${r.dueAt ? ` · 마감 ${fmtKst(new Date(r.dueAt))}` : ''}`);
  return `${head} — 아직 유효한 알림 ${s.remaining.length}개${s.closed ? `(그사이 해결·마감 지남 ${s.closed}개는 뺐어요)` : ''}\n${rows.join('\n')}`;
}

/**
 * 모드 동안 보류된 알림을 다시 확인: 해결·마감 지남 → 닫고, 아직 유효한 것만 요약에 남긴다.
 * 요약에 담은 것은 따로 또 보내지 않는다(delivered_at 기록).
 */
async function summarize(env: Env, deps: AppDeps, a: ActiveMode): Promise<ModeSummaryDto> {
  const now = deps.now();
  const { recheck } = await import('../alerts/deliver');
  const { logTransition } = await import('../alerts/store');
  const rows = await all<HeldRow>(env.DB, `SELECT * FROM alert_items WHERE status = 'open' AND delivered_at IS NULL AND first_at >= ? AND ${SENDABLE_SQL} ORDER BY priority, first_at`, a.since).catch(() => [] as HeldRow[]);
  const remaining: ModeSummaryDto['remaining'] = [];
  let closed = 0;
  for (const r of rows) {
    if (APP_ONLY_KINDS.has(r.kind)) continue; // 앱 안 전용(D-67)은 요약으로도 보내지 않는다
    const st = await recheck(env, now, r as never);
    if (st !== 'open') {
      await run(env.DB, `UPDATE alert_items SET status = 'resolved', last_at = ? WHERE id = ?`, now.toISOString(), r.id);
      await logTransition(env, now, r.id, 'open', 'resolved', 'system', '모드 동안 해결되거나 마감이 지남');
      closed++;
    } else {
      remaining.push({ id: r.id, kind: r.kind, title: r.title, priority: r.priority, dueAt: r.due_at });
      await run(env.DB, `UPDATE alert_items SET delivered_at = ? WHERE id = ?`, now.toISOString(), r.id);
    }
  }
  const base = { mode: a.mode, since: a.since, endedAt: now.toISOString(), remaining, closed };
  const s: ModeSummaryDto = { ...base, text: summaryText(base) };
  await putSetting(env.DB, SUMMARY_KEY, s, now);
  return s;
}

// ---------------- 말 해석 ----------------
const NUM: Record<string, number> = { 한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10 };
const WORD: [RegExp, Exclude<Mode, 'general'>][] = [
  [/집중(?!력|\s*(?:이|을)?\s*안)|방해\s*(?:금지|하지)/, 'focus'],
  [/(회의|미팅)/, 'meeting'],
  [/(수면|잘게|자러|잠\s*잘|잘\s*거)/, 'sleep'],
  [/(업무\s*모드|업무\s*시작|일할게|근무)/, 'work'],
  [/(외출|나갈게|나가\s*있)/, 'outing'],
  [/절약\s*모드/, 'saving'],
  [/(프라이버시|사생활\s*모드|가림\s*모드)/, 'privacy'],
];
function parseUntil(text: string, now: Date): Date | null {
  const m = /(\d+(?:\.\d+)?|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*시간(?:\s*(반|\d+\s*분))?/.exec(text);
  if (m) {
    let h = m[1]! in NUM ? NUM[m[1]!]! : Number(m[1]);
    if (m[2] === '반') h += 0.5;
    else if (m[2]) h += Number(/\d+/.exec(m[2])![0]) / 60;
    return new Date(now.getTime() + h * 3600_000);
  }
  if (/반\s*시간/.test(text)) return new Date(now.getTime() + 30 * 60_000);
  const mm = /(\d+)\s*분/.exec(text);
  if (mm) return new Date(now.getTime() + Number(mm[1]) * 60_000);
  const at = /(오전|오후|아침|저녁|밤)?\s*(\d{1,2})\s*시(?:\s*(\d{1,2})\s*분|\s*(반))?\s*까지/.exec(text);
  if (at) {
    let h = Number(at[2]);
    const min = at[4] ? 30 : Number(at[3] ?? 0);
    if ((at[1] === '오후' || at[1] === '저녁' || at[1] === '밤') && h < 12) h += 12;
    const k = kstParts(now);
    let t = fromKst(k.y, k.m, k.d, h, min);
    if (t <= now && !at[1] && h < 12) t = fromKst(k.y, k.m, k.d, h + 12, min);
    if (t <= now) t = fromKst(k.y, k.m, k.d + 1, h, min);
    return t;
  }
  return null;
}

export type ModeCommand = { op: 'start'; mode: Exclude<Mode, 'general'>; until: string | null } | { op: 'end'; mode: Exclude<Mode, 'general'> | null } | { op: 'status' };
export function parseModeKo(text: string, now: Date): ModeCommand | null {
  const t = text.trim();
  if (t.length > 60) return null;
  if (/(일정|잡아|예약|캘린더|알려\s*줘|찾아|추가|요약|기록)/.test(t)) return null;
  if (/(지금|현재)\s*(무슨|어떤)\s*모드|모드\s*(상태|뭐야|뭐\s*켜)|켜진\s*모드|모드.{0,4}켜져/.test(t)) return { op: 'status' };
  if (/^(일반\s*모드|모드\s*(다\s*)?(해제|꺼|끄|끝))/.test(t)) return { op: 'end', mode: null };
  const hit = WORD.find(([re]) => re.test(t));
  if (!hit) return null;
  const mode = hit[1];
  // "회의 언제 끝나?"는 묻는 말이다. 모드를 끝내지 않는다
  if (/(언제|몇\s*시)/.test(t)) return /모드/.test(t) ? { op: 'status' } : null;
  // 모드에 대해 묻거나 지난 일을 말하는 것("회의 모드가 뭐야", "어제 회의 끝나고 뭐 하기로 했지")은 켜고 끄지 않는다
  if (/(뭐야|뭔데|뭐지|왜|어때|어떻게|켜면|끄면|하면|끝나[고면]|하기로|어제|지난)/.test(t)) return null;
  // "집에 나갈게 불 꺼줘"의 "꺼줘"는 모드를 끄는 말이 아니다
  if (/(끝|해제|종료|그만|풀어|나왔|일어났|중단)/.test(t) || /(모드|금지|집중)(?:를|을)?\s*(?:다\s*|좀\s*)?(?:꺼|끄|끌|취소)/.test(t)) return { op: 'end', mode };
  if (!/(할게|할래|할\s*거|시작|켜|들어가|들어갈|모드|중이야|갈게|잘게|나갈게|일할게|있을게)/.test(t)) return null;
  const until = parseUntil(t, now);
  return { op: 'start', mode, until: until ? until.toISOString() : null };
}
