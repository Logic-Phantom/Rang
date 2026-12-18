// R60-01 월별 최소 집계.
// - 원문이 남아 있는 달은 항상 원문에서 다시 계산한다(다시 돌려도 같은 줄을 고침 → 중복 0, 정정 자동 반영).
// - 원문이 지워진 달(실행·알림 90일, 작업 180일)은 미리 만들어 둔 집계만 쓴다. 집계도 없으면 "자료 없음"이지 0 이 아니다.
// - 물건·자동화는 id 로만 세고, 원본이 지워지면 그 기여분을 집계에서도 지운다. 분리할 수 없는 자료(작업)를 지우면 집계를 버린다.
import { DEFAULT_REPORT_PREFS, type ReportPrefs } from '../../../shared/report';
import { loadBrief } from '../connectors/morningbrief';
import { calendarStatus, listEvents } from '../connectors/gcal';
import type { AppDeps, Env } from '../env';
import { all, first, run } from '../lib/db';
import { getSetting, putSetting } from '../lib/kv';
import { kstDay, kstParts } from '../lib/time';
import { decryptSecret, encryptSecret } from '../security/crypto';

export const MONTHLY = ['fixedcost', 'schedule', 'tasks', 'automation', 'prices', 'alerts'] as const;
export type MonthlyId = (typeof MONTHLY)[number];
const DAY = 86400_000;
/** 원문 보관 일수(정리 작업과 같은 값). null 은 원문을 지우지 않거나(캘린더) 원문이 없음(고정비) */
export const RAW_DAYS: Record<MonthlyId, number | null> = { fixedcost: null, schedule: null, tasks: 180, automation: 90, prices: 90, alerts: 90 };

export interface FixedData {
  total: number;
  basis: 'projected' | 'confirmed';
  actual: number | null;
  cats: Record<string, number>;
  prevTotal: number | null;
}
export interface ScheduleData {
  n: number;
  allDay: number;
  min: number;
  dow: number[];
  part: [number, number, number];
}
export interface TaskData {
  planned: number;
  done: number;
  carry: number;
  cancelled: number;
  /** 정한 기한을 넘겨 끝냈거나 아직 못 끝낸 수 */
  overdue: number;
  /** 기준일 뒤에 끝난 달별 수(연간 집계에서 같은 해 안에 끝난 것을 다시 센다) */
  lateBy: Record<string, number>;
}
export interface AutoData {
  svc: Record<string, { name: string; ok: number; fail: number; unknown: number; cancelled: number; rec: number; recMs: number }>;
  rules: Record<string, { fired: number; failed: number; approval: number }>;
}
export interface PriceData {
  items: Record<string, { cur: string; first: number; last: number; min: number; max: number; n: number; firstAt: string; lastAt: string }>;
}
export interface AlertData {
  n: number;
  handled: number;
  dismissed: number;
  resolved: number;
  open: number;
  ignored: number;
  kinds: Record<string, { n: number; handled: number; dismissed: number; ignored: number }>;
}
export interface MonthlyData {
  fixedcost: FixedData;
  schedule: ScheduleData;
  tasks: TaskData;
  automation: AutoData;
  prices: PriceData;
  alerts: AlertData;
}
export interface MonthCell<K extends MonthlyId = MonthlyId> {
  month: string;
  data: MonthlyData[K] | null;
  state: 'full' | 'partial' | 'none';
  from: string | null;
  to: string | null;
  note: string | null;
  source: 'raw' | 'rollup' | 'none';
}

// ---------------- 달 계산 ----------------
export const monthStart = (m: string) => new Date(`${m}-01T00:00:00+09:00`);
export const addMonth = (m: string, n: number) => {
  const i = Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1 + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
};
export const monthEnd = (m: string) => monthStart(addMonth(m, 1));
export const monthOf = (d: Date) => kstDay(d).slice(0, 7);

// ---------------- 설정·시작일·삭제 시점 ----------------
const PREFS_KEY = 'reports.prefs';
/** 내부 상태: 이름에 state 가 있어 백업·전체 삭제 대상이 아니다(지운 시점을 잃으면 안 됨) */
const STATE_KEY = 'reports.state';
interface ReportState {
  start: string | null;
  /** 항목별 "이 시각 전 자료는 사용자가 지웠음" */
  cut: Partial<Record<MonthlyId, string>>;
}
export async function getReportPrefs(env: Env): Promise<ReportPrefs> {
  return { ...DEFAULT_REPORT_PREFS, ...(await getSetting<Partial<ReportPrefs>>(env.DB, PREFS_KEY, {})) };
}
export async function putReportPrefs(env: Env, now: Date, p: Partial<ReportPrefs>): Promise<ReportPrefs> {
  const next = { ...(await getReportPrefs(env)), ...p };
  await putSetting(env.DB, PREFS_KEY, next, now);
  if (p.keepMonths) await pruneRollups(env, now);
  return next;
}
export async function reportState(env: Env, now: Date): Promise<ReportState> {
  const st = await getSetting<ReportState>(env.DB, STATE_KEY, { start: null, cut: {} });
  // D1 은 UNION 항을 5개까지만 받는다 → 하위 질의로 나란히
  const r = await first<Record<string, string | null>>(
    env.DB,
    `SELECT (SELECT MIN(at) FROM audit_log) AS a, (SELECT MIN(created_at) FROM tasks) AS b, (SELECT MIN(created_at) FROM sessions) AS c, (SELECT MIN(created_at) FROM agent_tasks) AS d, (SELECT MIN(first_at) FROM alert_items) AS e, (SELECT MIN(requested_at) FROM workflow_executions) AS f, (SELECT MIN(observed_at) FROM price_observations) AS g`,
  );
  const t = [st.start, ...Object.values(r ?? {})].filter((x): x is string => !!x).sort()[0] ?? null;
  if (t && t !== st.start) await putSetting(env.DB, STATE_KEY, { ...st, start: t }, now);
  return { start: t ?? now.toISOString(), cut: st.cut };
}

// ---------------- 저장 ----------------
interface Row {
  id: string;
  month: string;
  section: MonthlyId;
  payload_enc: string;
  coverage_from: string;
  coverage_to: string;
  updated_at: string;
}
const ring = (env: Env) => ({ current: env.RANG_ENCRYPTION_KEY, previous: env.RANG_ENCRYPTION_KEY_PREVIOUS });
async function save(env: Env, now: Date, month: string, section: MonthlyId, data: unknown, from: string, to: string): Promise<void> {
  if (!env.RANG_ENCRYPTION_KEY) return; // 키가 없으면 수치를 평문으로 남기지 않는다
  await run(
    env.DB,
    `INSERT INTO monthly_rollups (id, month, section, payload_enc, coverage_from, coverage_to, updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET payload_enc=excluded.payload_enc, coverage_from=excluded.coverage_from, coverage_to=excluded.coverage_to, updated_at=excluded.updated_at`,
    `${month}:${section}`,
    month,
    section,
    await encryptSecret(ring(env), JSON.stringify(data), 'rang-rollup'),
    from,
    to,
    now.toISOString(),
  );
}
async function load<K extends MonthlyId>(env: Env, now: Date, month: string, section: K): Promise<{ data: MonthlyData[K]; from: string; to: string } | null> {
  const r = await first<Row>(env.DB, `SELECT * FROM monthly_rollups WHERE id = ?`, `${month}:${section}`);
  if (!r) return null;
  let data: MonthlyData[K];
  try {
    data = JSON.parse(await decryptSecret(ring(env), r.payload_enc, 'rang-rollup')) as MonthlyData[K];
  } catch {
    return null;
  }
  // 원본이 지워진 물건·자동화의 기여분은 집계에서도 지운다(읽을 때마다 확인)
  const dropped = await dropDeleted(env, section, data);
  if (dropped) await save(env, now, month, section, data, r.coverage_from, r.coverage_to);
  return { data, from: r.coverage_from, to: r.coverage_to };
}
async function dropDeleted(env: Env, section: MonthlyId, data: unknown): Promise<boolean> {
  const bag = section === 'prices' ? (data as PriceData).items : section === 'automation' ? (data as AutoData).rules : null;
  if (!bag || !Object.keys(bag).length) return false;
  const alive = new Set((await all<{ id: string }>(env.DB, `SELECT id FROM ${section === 'prices' ? 'price_watch_items' : 'automations'}`)).map((x) => x.id));
  let hit = false;
  for (const id of Object.keys(bag))
    if (!alive.has(id)) {
      delete bag[id];
      hit = true;
    }
  return hit;
}
/** 저장된 집계 전부에서 지워진 원본의 기여분을 없앤다(삭제 직후·하루 한 번) */
export async function purgeDeleted(env: Env, now: Date): Promise<void> {
  for (const r of await all<{ month: string; section: MonthlyId }>(env.DB, `SELECT month, section FROM monthly_rollups WHERE section IN ('prices','automation')`)) await load(env, now, r.month, r.section);
}

/** 범위 삭제 뒤: 기여분을 나눌 수 없는 집계는 버리고, 지운 시점 전은 "자료 없음"으로 남긴다 */
export async function onScopeDeleted(env: Env, now: Date, scope: string): Promise<void> {
  const hit: MonthlyId[] = scope === 'all' ? [...MONTHLY] : scope === 'tasks' ? ['tasks'] : scope === 'life' ? ['prices'] : [];
  if (scope === 'all' || scope === 'reports') await run(env.DB, `DELETE FROM monthly_rollups`);
  else for (const s of hit) await run(env.DB, `DELETE FROM monthly_rollups WHERE section = ?`, s);
  if (!hit.length) return;
  const st = await reportState(env, now);
  for (const s of hit) if (s !== 'schedule') st.cut[s] = now.toISOString();
  await putSetting(env.DB, STATE_KEY, st, now);
}
export async function deleteRollups(env: Env, month?: string): Promise<number> {
  return (month ? await run(env.DB, `DELETE FROM monthly_rollups WHERE month = ?`, month) : await run(env.DB, `DELETE FROM monthly_rollups`)).meta.changes;
}
export async function pruneRollups(env: Env, now: Date): Promise<void> {
  await run(env.DB, `DELETE FROM monthly_rollups WHERE month < ?`, addMonth(monthOf(now), -(await getReportPrefs(env)).keepMonths));
}

// ---------------- 원문에서 계산 ----------------
async function scheduleOf(env: Env, deps: AppDeps, a: Date, b: Date): Promise<ScheduleData> {
  const d: ScheduleData = { n: 0, allDay: 0, min: 0, dow: [0, 0, 0, 0, 0, 0, 0], part: [0, 0, 0] };
  for (const e of await listEvents(env, deps, a, b)) {
    const s = new Date(e.start);
    if (s < a || s >= b) continue; // 달을 걸친 일정은 시작한 달에만
    d.n++;
    const k = kstParts(s);
    d.dow[k.dow]!++;
    if (e.allDay) d.allDay++;
    else {
      d.min += Math.max(0, (new Date(e.end).getTime() - s.getTime()) / 60_000);
      d.part[k.h < 12 ? 0 : k.h < 18 ? 1 : 2]++;
    }
  }
  return d;
}

export interface TaskItem {
  id: string;
  title: string;
  planAt: string;
  due: string | null;
  doneAt: string | null;
  cancelled: boolean;
}
/** 계획 대상: 기한이 이 기간이면 기한, 기한이 없으면 만든 날 기준. 예약 알림(발송은 작업 완료가 아님)과 작업 단계의 승인 카드(작업으로 이미 셈)는 뺀다 */
export async function taskItems(env: Env, a: string, b: string): Promise<TaskItem[]> {
  const agents = await all<{ id: string; title: string; status: string; deadline: string | null; created_at: string; completed_at: string | null; updated_at: string }>(env.DB, `SELECT id, title, status, deadline, created_at, completed_at, updated_at FROM agent_tasks WHERE COALESCE(deadline, created_at) >= ? AND COALESCE(deadline, created_at) < ?`, a, b);
  const cards = await all<{ id: string; title: string; status: string; created_at: string; done_at: string | null; updated_at: string }>(
    env.DB,
    `SELECT t.id, t.title, t.status, t.created_at, t.updated_at, (SELECT MIN(at) FROM task_events e WHERE e.task_id = t.id AND e.kind = 'done') AS done_at FROM tasks t WHERE t.created_at >= ? AND t.created_at < ? AND t.tool != 'reminder' AND NOT EXISTS (SELECT 1 FROM agent_task_steps s WHERE s.approval_task_id = t.id)`,
    a,
    b,
  );
  return [
    ...agents.map((t) => ({ id: t.id, title: t.title, planAt: t.deadline ?? t.created_at, due: t.deadline, doneAt: t.status === 'completed' ? (t.completed_at ?? t.updated_at) : null, cancelled: t.status === 'cancelled' })),
    ...cards.map((t) => ({ id: t.id, title: t.title, planAt: t.created_at, due: null, doneAt: t.status === 'done' ? (t.done_at ?? t.updated_at) : null, cancelled: t.status === 'cancelled' })),
  ];
}
export function countTasks(items: TaskItem[], cutoff: string, now: string): TaskData {
  const d: TaskData = { planned: 0, done: 0, carry: 0, cancelled: 0, overdue: 0, lateBy: {} };
  for (const t of items) {
    if (t.cancelled) {
      d.cancelled++;
      continue;
    }
    d.planned++;
    if (t.doneAt && t.doneAt < cutoff) d.done++;
    else {
      d.carry++;
      if (t.doneAt) {
        const m = monthOf(new Date(t.doneAt));
        d.lateBy[m] = (d.lateBy[m] ?? 0) + 1;
      }
    }
    if (t.due && (t.doneAt ? t.doneAt > t.due : now > t.due)) d.overdue++;
  }
  return d;
}

async function automationOf(env: Env, a: string, b: string): Promise<AutoData> {
  const d: AutoData = { svc: {}, rules: {} };
  // 복구는 다음 달에 될 수 있어 기간 뒤 실행까지 읽되, 실패가 시작된 달에만 센다
  const xs = await all<{ workflow_id: string; workflow_name: string; status: string; at: string }>(env.DB, `SELECT workflow_id, workflow_name, status, COALESCE(completed_at, requested_at) AS at FROM workflow_executions WHERE COALESCE(completed_at, requested_at) >= ? ORDER BY at`, a);
  const broken = new Map<string, string>();
  for (const x of xs) {
    const inMonth = x.at < b;
    const s = (d.svc[x.workflow_id] ??= { name: x.workflow_name, ok: 0, fail: 0, unknown: 0, cancelled: 0, rec: 0, recMs: 0 });
    if (x.status === 'completed') {
      if (inMonth) s.ok++;
      const f = broken.get(x.workflow_id);
      if (f) {
        s.rec++;
        s.recMs += new Date(x.at).getTime() - new Date(f).getTime();
        broken.delete(x.workflow_id);
      }
    } else if (inMonth && (x.status === 'failed' || x.status === 'timed_out')) {
      s.fail++;
      if (!broken.has(x.workflow_id)) broken.set(x.workflow_id, x.at);
    } else if (inMonth && x.status === 'unknown') s.unknown++;
    else if (inMonth && x.status === 'cancelled') s.cancelled++;
  }
  for (const [k, s] of Object.entries(d.svc)) if (!s.ok && !s.fail && !s.unknown && !s.cancelled) delete d.svc[k];
  for (const r of await all<{ automation_id: string; outcome: string; n: number }>(env.DB, `SELECT automation_id, outcome, COUNT(*) AS n FROM automation_runs WHERE mode = 'live' AND outcome IN ('fired','failed','approval') AND at >= ? AND at < ? GROUP BY automation_id, outcome`, a, b).catch(() => [])) {
    const t = (d.rules[r.automation_id] ??= { fired: 0, failed: 0, approval: 0 });
    t[r.outcome as 'fired'] += r.n;
  }
  return d;
}

async function pricesOf(env: Env, a: string, b: string): Promise<PriceData> {
  const d: PriceData = { items: {} };
  for (const o of await all<{ item_id: string; observed_at: string; price_minor: number; currency: string }>(env.DB, `SELECT o.item_id, o.observed_at, o.price_minor, i.currency FROM price_observations o JOIN price_watch_items i ON i.id = o.item_id WHERE o.observed_at >= ? AND o.observed_at < ? ORDER BY o.observed_at`, a, b)) {
    const x = d.items[o.item_id];
    if (!x) d.items[o.item_id] = { cur: o.currency, first: o.price_minor, last: o.price_minor, min: o.price_minor, max: o.price_minor, n: 1, firstAt: o.observed_at, lastAt: o.observed_at };
    else Object.assign(x, { last: o.price_minor, min: Math.min(x.min, o.price_minor), max: Math.max(x.max, o.price_minor), n: x.n + 1, lastAt: o.observed_at });
  }
  return d;
}

async function alertsOf(env: Env, a: string, b: string): Promise<AlertData> {
  const d: AlertData = { n: 0, handled: 0, dismissed: 0, resolved: 0, open: 0, ignored: 0, kinds: {} };
  for (const x of await all<{ kind: string; status: string; ignored_count: number }>(env.DB, `SELECT kind, status, ignored_count FROM alert_items WHERE priority != 'P4' AND first_at >= ? AND first_at < ?`, a, b).catch(() => [])) {
    const k = (d.kinds[x.kind] ??= { n: 0, handled: 0, dismissed: 0, ignored: 0 });
    d.n++;
    k.n++;
    if (x.status === 'handled' || x.status === 'dismissed') {
      d[x.status]++;
      k[x.status]++;
    } else if (x.status === 'resolved') d.resolved++;
    else d.open++;
    d.ignored += x.ignored_count;
    k.ignored += x.ignored_count;
  }
  return d;
}

/** 고정비: 원문은 오늘 브리핑뿐이라, 이번 달 값을 볼 때마다 집계로 남긴다 */
async function fixedNow(env: Env, deps: AppDeps): Promise<{ month: string; data: FixedData } | null> {
  const s = (await loadBrief(env, deps)).services.fixedcost;
  const r = (s?.report as { summary?: Record<string, unknown> } | null | undefined)?.summary;
  const m = String(r?.this_month ?? '');
  const num = (v: unknown) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  const total = num(r?.projected_month);
  if (!r || !/^\d{4}-\d{2}$/.test(m) || total === null) return null;
  const cats: Record<string, number> = {};
  for (const [k, v] of Object.entries((r.projected_by_category ?? {}) as Record<string, unknown>)) if (num(v) !== null) cats[k] = num(v)!;
  return { month: m, data: { total, basis: 'projected', actual: num(r.actual_this_month), cats, prevTotal: num(r.previous_month_total) } };
}

// ---------------- 한 달 한 항목 ----------------
const none = (month: string, note: string): MonthCell => ({ month, data: null, state: 'none', from: null, to: null, note, source: 'none' });

export class Collector {
  private st: Promise<ReportState> | null = null;
  private fx: Promise<{ month: string; data: FixedData } | null> | null = null;
  private cal: Promise<boolean> | null = null;
  constructor(
    readonly env: Env,
    readonly deps: AppDeps,
  ) {}
  state() {
    return (this.st ??= reportState(this.env, this.deps.now()));
  }
  private fixed() {
    return (this.fx ??= fixedNow(this.env, this.deps).catch(() => null));
  }

  /** 원문에서 이 달을 온전히 다시 계산할 수 있으면 그 범위, 아니면 null */
  private async rawRange(month: string, section: MonthlyId): Promise<{ from: Date; to: Date; whole: boolean } | null> {
    const now = this.deps.now();
    const s = await this.state();
    const ms = monthStart(month);
    const to = new Date(Math.min(monthEnd(month).getTime(), now.getTime()));
    const begin = Math.max(new Date(s.start!).getTime(), s.cut[section] ? new Date(s.cut[section]!).getTime() : 0);
    const from = section === 'schedule' ? ms : new Date(Math.max(ms.getTime(), begin));
    if (from > to) return null;
    const keep = RAW_DAYS[section];
    const rawFrom = keep === null ? 0 : now.getTime() - keep * DAY;
    if (rawFrom >= to.getTime()) return null;
    return { from: new Date(Math.max(from.getTime(), rawFrom)), to, whole: rawFrom <= from.getTime() };
  }
  private async compute(section: MonthlyId, from: Date, to: Date, month: string): Promise<unknown> {
    const a = from.toISOString();
    const b = to.toISOString();
    if (section === 'schedule') return scheduleOf(this.env, this.deps, from, monthEnd(month));
    if (section === 'tasks') {
      const end = monthEnd(month).toISOString();
      return countTasks(await taskItems(this.env, a, end), end, this.deps.now().toISOString());
    }
    if (section === 'automation') return automationOf(this.env, a, b);
    if (section === 'prices') return pricesOf(this.env, a, b);
    return alertsOf(this.env, a, b);
  }

  async cell<K extends MonthlyId>(month: string, section: K): Promise<MonthCell<K>> {
    const now = this.deps.now();
    const full = (c: MonthCell) => c as MonthCell<K>;
    if (monthStart(month) > now) return full(none(month, '아직 오지 않은 달'));
    const ms = kstDay(monthStart(month));
    const last = kstDay(new Date(Math.min(monthEnd(month).getTime() - 1, now.getTime())));
    if (section === 'fixedcost') return full(await this.fixedCell(month, ms, last));
    if (section === 'schedule') {
      const connected = await (this.cal ??= calendarStatus(this.env).then((s) => s.connected));
      if (!connected) return full(none(month, '캘린더가 연결돼 있지 않아 자료 없음'));
    }
    const r = await this.rawRange(month, section);
    if (r?.whole) {
      try {
        const from = kstDay(r.from);
        return full({ month, data: (await this.compute(section, r.from, r.to, month)) as MonthlyData[K], state: from > ms ? 'partial' : 'full', from, to: last, note: from > ms ? `${from}부터 모음` : null, source: 'raw' });
      } catch {
        return full(none(month, section === 'schedule' ? '캘린더를 읽지 못해 자료 없음' : '읽지 못해 자료 없음'));
      }
    }
    const saved = await load(this.env, now, month, section);
    if (saved) {
      const part = saved.from > ms || saved.to < last;
      return full({ month, data: saved.data, state: part ? 'partial' : 'full', from: saved.from, to: saved.to, note: part ? `${saved.from}~${saved.to}만 모음` : '원문은 보관 기간이 지나 월별 집계만', source: 'rollup' });
    }
    if (r) return full({ month, data: (await this.compute(section, r.from, r.to, month)) as MonthlyData[K], state: 'partial', from: kstDay(r.from), to: last, note: `${kstDay(r.from)} 전 원문은 지워졌고 집계가 없음`, source: 'raw' });
    const s = await this.state();
    const begin = [s.start!, s.cut[section] ?? ''].sort().pop()!;
    return full(none(month, begin >= monthEnd(month).toISOString() ? (s.cut[section] ? '지운 자료라 남아 있지 않음' : '수집을 시작하기 전이라 자료 없음') : '원문이 지워졌고 집계가 없어 자료 없음'));
  }

  private async fixedCell(month: string, ms: string, last: string): Promise<MonthCell<'fixedcost'>> {
    const now = this.deps.now();
    const cur = await this.fixed();
    if (cur?.month === month) return { month, data: cur.data, state: 'full', from: ms, to: last, note: null, source: 'raw' };
    const saved = await load(this.env, now, month, 'fixedcost');
    // 다음 달 보고에 적힌 "지난달 합계"가 확정값이다
    const next = addMonth(month, 1);
    const confirmed = cur?.month === next ? cur.data.prevTotal : ((await load(this.env, now, next, 'fixedcost'))?.data.prevTotal ?? null);
    if (saved) return { month, data: confirmed === null ? saved.data : { ...saved.data, total: confirmed, basis: 'confirmed' }, state: 'full', from: saved.from, to: saved.to, note: confirmed === null ? '마지막으로 본 예상액(확정 전)' : null, source: 'rollup' };
    if (confirmed !== null) return { month, data: { total: confirmed, basis: 'confirmed', actual: confirmed, cats: {}, prevTotal: null }, state: 'partial', from: ms, to: last, note: '합계만 있고 분류별 자료는 없음', source: 'raw' };
    return none(month, '이 달 고정비를 모은 적이 없어 자료 없음') as MonthCell<'fixedcost'>;
  }

  /** 원문이 온전한 달만 다시 계산해 저장한다. 원문이 일부 지워진 달의 집계는 건드리지 않는다 */
  async rebuild(month: string, opts: { schedule?: boolean } = {}): Promise<MonthlyId[]> {
    const now = this.deps.now();
    const done: MonthlyId[] = [];
    for (const s of MONTHLY) {
      if (s === 'fixedcost') {
        const cur = await this.fixed();
        if (cur?.month !== month) continue;
        await save(this.env, now, month, s, cur.data, kstDay(monthStart(month)), kstDay(now));
        done.push(s);
        continue;
      }
      if (s === 'schedule' && opts.schedule === false) continue;
      const c = await this.cell(month, s);
      if (c.source !== 'raw' || !c.data || !(await this.rawRange(month, s))?.whole) continue;
      await save(this.env, now, month, s, c.data, c.from!, c.to!);
      done.push(s);
    }
    return done;
  }
}

const TICK_KEY = 'reports.last_tick';
/** 하루 한 번: 이번 달과 원문이 남은 지난 달들을 다시 계산한다(원문 정리보다 먼저) */
export async function reportTick(env: Env, deps: AppDeps, force = false): Promise<{ months: string[] } | 'off' | 'skip'> {
  const now = deps.now();
  if (!(await getReportPrefs(env)).on) return 'off';
  const today = kstDay(now);
  if (!force && (await getSetting<string | null>(env.DB, TICK_KEY, null)) === today) return 'skip';
  const c = new Collector(env, deps);
  const cur = monthOf(now);
  const have = new Set((await all<{ month: string }>(env.DB, `SELECT month FROM monthly_rollups WHERE section = 'schedule'`)).map((r) => r.month));
  const months: string[] = [];
  for (let i = 0; i <= 6; i++) {
    const m = addMonth(cur, -i);
    // 캘린더는 이번 달·지난달만 다시 읽고, 그 전은 아직 없을 때만
    if ((await c.rebuild(m, { schedule: i <= 1 || !have.has(m) })).length) months.push(m);
  }
  await purgeDeleted(env, now);
  await pruneRollups(env, now);
  await putSetting(env.DB, TICK_KEY, today, now);
  return { months };
}
