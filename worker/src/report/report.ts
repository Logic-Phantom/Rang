// R60-01 월간·연간 보고서. 달별 자료(rollup.ts)를 기간으로 모으고 이전 기간과 나란히 놓는다.
// 구매·구독은 장부 원문이 지워지지 않으므로 집계 없이 장부에서 바로 센다(지우면 바로 빠진다).
import { NO_DATA, REPORT_SECTIONS, REPORT_SECTION_LABEL, type ReportCoverage, type ReportDto, type ReportEvidence, type ReportRow, type ReportSectionDto, type ReportSectionId } from '../../../shared/report';
import { RECORD_STATE_LABEL, type LifeRecordDto, type RecordState } from '../../../shared/life';
import { KIND_LABEL } from '../alerts/policy';
import type { AppDeps, Env } from '../env';
import { all } from '../lib/db';
import { fmtKst, kstDay } from '../lib/time';
import { addDays, addMonths } from '../life/dates';
import { formatMoney } from '../life/money';
import { listLife, listPrice } from '../life/store';
import { addMonth, Collector, monthEnd, monthOf, monthStart, taskItems, type AlertData, type AutoData, type FixedData, type MonthCell, type MonthlyData, type MonthlyId, type PriceData, type ScheduleData, type TaskData } from './rollup';

export class ReportError extends Error {}

const CAT: Record<string, string> = { SUBSCRIPTION: '구독', TELECOM: '통신', HOUSING: '주거', CARD: '카드', INSURANCE: '보험', LOAN: '대출' };
const DOW = ['일', '월', '화', '수', '목', '금', '토'];
const krw = (n: number) => formatMoney(Math.round(n), 'KRW');
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%(${a}/${b})` : NO_DATA);
const hm = (min: number) => `${Math.floor(min / 60)}시간${Math.round(min % 60) ? ` ${Math.round(min % 60)}분` : ''}`;
const signed = (n: number, f: (x: number) => string) => (n === 0 ? '변화 없음' : `${n > 0 ? '+' : '−'}${f(Math.abs(n))}`);

interface Period {
  kind: 'month' | 'year';
  id: string;
  label: string;
  months: string[];
  from: string;
  to: string;
}
export function periodOf(kind: 'month' | 'year', id: string): Period {
  if (kind === 'month') return { kind, id, label: `${id.slice(0, 4)}년 ${Number(id.slice(5, 7))}월`, months: [id], from: `${id}-01`, to: kstDay(new Date(monthEnd(id).getTime() - 1)) };
  return { kind, id, label: `${id}년`, months: Array.from({ length: 12 }, (_, i) => `${id}-${String(i + 1).padStart(2, '0')}`), from: `${id}-01-01`, to: `${id}-12-31` };
}

/** 여러 달을 합친 수집 범위. 빠진 달은 0 이 아니라 빠진 달로 적는다 */
export function coverageOf(cells: MonthCell[], nowMonth: string): ReportCoverage {
  const past = cells.filter((c) => c.month <= nowMonth);
  const got = past.filter((c) => c.data);
  if (!got.length) return { state: 'none', from: null, to: null, note: past[0]?.note ?? NO_DATA, missing: past.length > 1 ? past.map((c) => c.month) : [] };
  const missing = past.filter((c) => !c.data).map((c) => c.month);
  const partial = got.some((c) => c.state === 'partial') || missing.length > 0;
  const notes = [...new Set(got.filter((c) => c.note).map((c) => c.note!))];
  return { state: partial ? 'partial' : 'full', from: got[0]!.from, to: got[got.length - 1]!.to, note: cells.length === 1 ? (notes[0] ?? null) : got.some((c) => c.source === 'rollup') ? '일부 달은 월별 집계로' : null, missing };
}

// ---------------- 여러 달 합치기 ----------------
function mergeSchedule(xs: ScheduleData[]): ScheduleData {
  const o: ScheduleData = { n: 0, allDay: 0, min: 0, dow: [0, 0, 0, 0, 0, 0, 0], part: [0, 0, 0] };
  for (const x of xs) {
    o.n += x.n;
    o.allDay += x.allDay;
    o.min += x.min;
    x.dow.forEach((v, i) => (o.dow[i]! += v));
    x.part.forEach((v, i) => (o.part[i]! += v));
  }
  return o;
}
/** 연간은 기준일이 12월 31일: 달을 넘겼어도 같은 해 안에 끝낸 것은 완료로 다시 센다 */
function mergeTasks(xs: TaskData[], months: string[]): TaskData {
  const o: TaskData = { planned: 0, done: 0, carry: 0, cancelled: 0, overdue: 0, lateBy: {} };
  for (const x of xs) {
    const within = Object.entries(x.lateBy).filter(([m]) => months.includes(m)).reduce((a, [, n]) => a + n, 0);
    o.planned += x.planned;
    o.done += x.done + within;
    o.carry += x.carry - within;
    o.cancelled += x.cancelled;
    o.overdue += x.overdue;
  }
  return o;
}
function mergeAuto(xs: AutoData[]): AutoData {
  const o: AutoData = { svc: {}, rules: {} };
  for (const x of xs) {
    for (const [k, s] of Object.entries(x.svc)) {
      const t = (o.svc[k] ??= { name: s.name, ok: 0, fail: 0, unknown: 0, cancelled: 0, rec: 0, recMs: 0 });
      for (const f of ['ok', 'fail', 'unknown', 'cancelled', 'rec', 'recMs'] as const) t[f] += s[f];
    }
    for (const [k, r] of Object.entries(x.rules)) {
      const t = (o.rules[k] ??= { fired: 0, failed: 0, approval: 0 });
      for (const f of ['fired', 'failed', 'approval'] as const) t[f] += r[f];
    }
  }
  return o;
}
function mergePrices(xs: PriceData[]): PriceData {
  const o: PriceData = { items: {} };
  for (const x of xs)
    for (const [k, p] of Object.entries(x.items)) {
      const t = o.items[k];
      if (!t) o.items[k] = { ...p };
      else Object.assign(t, { last: p.last, lastAt: p.lastAt, min: Math.min(t.min, p.min), max: Math.max(t.max, p.max), n: t.n + p.n });
    }
  return o;
}
function mergeAlerts(xs: AlertData[]): AlertData {
  const o: AlertData = { n: 0, handled: 0, dismissed: 0, resolved: 0, open: 0, ignored: 0, kinds: {} };
  for (const x of xs) {
    for (const f of ['n', 'handled', 'dismissed', 'resolved', 'open', 'ignored'] as const) o[f] += x[f];
    for (const [k, v] of Object.entries(x.kinds)) {
      const t = (o.kinds[k] ??= { n: 0, handled: 0, dismissed: 0, ignored: 0 });
      for (const f of ['n', 'handled', 'dismissed', 'ignored'] as const) t[f] += v[f];
    }
  }
  return o;
}

// ---------------- 줄 만들기 ----------------
interface Pair<T> {
  cur: T | null;
  prev: T | null;
  /** 두 기간을 같은 범위로 모았고 둘 다 끝난 기간 */
  same: boolean;
}
function rowOf<T>(p: Pair<T>, label: string, get: (d: T) => number | null, fmt: (n: number) => string, opts: { always?: boolean } = {}): ReportRow {
  const a = p.cur ? get(p.cur) : null;
  const b = p.prev ? get(p.prev) : null;
  return { label, value: a === null ? NO_DATA : fmt(a), prev: b === null ? NO_DATA : fmt(b), delta: a !== null && b !== null && (p.same || opts.always) ? signed(a - b, fmt) : null };
}
const textRow = <T>(p: Pair<T>, label: string, f: (d: T) => string): ReportRow => ({ label, value: p.cur ? f(p.cur) : NO_DATA, prev: p.prev ? f(p.prev) : NO_DATA, delta: null });
const count = (n: number) => `${n}건`;

type Built = Pick<ReportSectionDto, 'rows' | 'notes' | 'evidence' | 'timeline'>;

function fixedRows(p: Pair<FixedData[]>, period: Period): Built {
  const avg = (xs: FixedData[]) => xs.reduce((a, x) => a + x.total, 0) / xs.length;
  const rows: ReportRow[] = [];
  const notes: string[] = [];
  if (period.kind === 'month') {
    const c = p.cur?.[0];
    rows.push(rowOf(p, c?.basis === 'confirmed' ? '합계(확정)' : '합계(예상)', (d) => d[0]!.total, krw, { always: true }));
    if (c?.actual != null && c.basis !== 'confirmed') rows.push(rowOf(p, '지금까지 나간 돈', (d) => d[0]!.actual, krw));
  } else rows.push(rowOf(p, '합계(모은 달만)', (d) => d.reduce((a, x) => a + x.total, 0), krw), rowOf(p, '모은 달의 월평균', avg, krw, { always: true }));
  // 증감 원인: 두 기간 모두 분류별 자료가 있을 때만
  const sum = (xs: FixedData[] | null) => {
    const withCats = (xs ?? []).filter((x) => Object.keys(x.cats).length);
    const o: Record<string, number> = {};
    for (const x of withCats) for (const [k, v] of Object.entries(x.cats)) o[k] = (o[k] ?? 0) + v / withCats.length;
    return withCats.length ? o : null;
  };
  const a = sum(p.cur);
  const b = sum(p.prev);
  const keys = [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])];
  const diff = (k: string) => (a?.[k] ?? 0) - (b?.[k] ?? 0);
  for (const k of keys.sort((x, y) => (b ? Math.abs(diff(y)) - Math.abs(diff(x)) : (a?.[y] ?? 0) - (a?.[x] ?? 0))).slice(0, 6))
    rows.push({ label: `· ${CAT[k] ?? k}${period.kind === 'year' ? '(월평균)' : ''}`, value: a ? krw(a[k] ?? 0) : NO_DATA, prev: b ? krw(b[k] ?? 0) : NO_DATA, delta: a && b ? signed(diff(k), krw) : null });
  if (a && b) {
    const top = keys.filter((k) => Math.round(diff(k)) !== 0)[0];
    notes.push(top ? `가장 크게 바뀐 분류는 ${CAT[top] ?? top}(${signed(diff(top), krw)})예요.` : '분류별 변화가 없어요.');
  } else if (p.cur && p.prev) notes.push('한쪽 기간에 분류별 자료가 없어 무엇 때문에 바뀌었는지는 확인할 수 없어요.');
  return { rows, notes, evidence: p.cur ? [{ label: '고정비 탭(아침 브리핑)에서 만든 값', at: null, href: '/today' }] : [], timeline: null };
}

function scheduleRows(p: Pair<ScheduleData>): Built {
  const rows = [
    rowOf(p, '일정 수', (d) => d.n, count),
    rowOf(p, '시간이 정해진 일정 합계', (d) => d.min, hm),
    textRow(p, '요일 분포', (d) => (d.n ? d.dow.map((v, i) => `${DOW[i]} ${v}`).join(' · ') : '일정 없음')),
    textRow(p, '시간대 분포', (d) => (d.n - d.allDay ? `오전 ${d.part[0]} · 오후 ${d.part[1]} · 저녁 ${d.part[2]}` : '시간이 정해진 일정 없음')),
  ];
  return { rows, notes: [], evidence: [], timeline: 'schedule' };
}

async function taskRows(env: Env, p: Pair<TaskData>, period: Period, from: string | null): Promise<Built> {
  const rows: ReportRow[] = [
    { label: '완료율(기준일 안에 끝냄/계획, 취소 제외)', value: p.cur ? pct(p.cur.done, p.cur.planned) : NO_DATA, prev: p.prev ? pct(p.prev.done, p.prev.planned) : NO_DATA, delta: null },
    rowOf(p, '이월(기준일까지 못 끝냄)', (d) => d.carry, count),
    rowOf(p, '기한을 넘김', (d) => d.overdue, count),
    rowOf(p, '취소(분모에서 뺌)', (d) => d.cancelled, count),
  ];
  const evidence: ReportEvidence[] = [];
  if (from) {
    const end = monthEnd(period.months[period.months.length - 1]!).toISOString();
    const items = (await taskItems(env, new Date(`${from}T00:00:00+09:00`).toISOString(), end)).filter((t) => !t.cancelled && !(t.doneAt && t.doneAt < end));
    for (const t of items.slice(0, 20)) evidence.push({ label: `${t.title} — ${t.doneAt ? `${fmtKst(new Date(t.doneAt))}에 끝남(기준일 뒤)` : '아직 안 끝남'}`, at: kstDay(new Date(t.planAt)), href: '/tasks' });
  }
  return { rows, notes: ['예약 알림은 보내는 것과 일을 끝내는 것이 달라 세지 않아요.'], evidence, timeline: 'task' };
}

async function autoRows(env: Env, p: Pair<AutoData>, period: Period): Promise<Built> {
  const t = (d: AutoData) => Object.values(d.svc).reduce((a, s) => ({ ok: a.ok + s.ok, fail: a.fail + s.fail, unknown: a.unknown + s.unknown, cancelled: a.cancelled + s.cancelled, rec: a.rec + s.rec, recMs: a.recMs + s.recMs }), { ok: 0, fail: 0, unknown: 0, cancelled: 0, rec: 0, recMs: 0 });
  const r = (d: AutoData) => Object.values(d.rules).reduce((a, s) => ({ fired: a.fired + s.fired, failed: a.failed + s.failed, approval: a.approval + s.approval }), { fired: 0, failed: 0, approval: 0 });
  const rows: ReportRow[] = [
    textRow(p, '실행 성공률(결과를 확인한 것만)', (d) => pct(t(d).ok, t(d).ok + t(d).fail)),
    rowOf(p, '확인 불가(성공률에서 뺌)', (d) => t(d).unknown, count),
    textRow(p, '실패 뒤 복구', (d) => (t(d).rec ? `${t(d).rec}번 · 평균 ${hm(t(d).recMs / t(d).rec / 60_000)}` : t(d).fail ? '복구 기록 없음' : '실패 없음')),
    textRow(p, '조건부 자동화', (d) => `동작 ${r(d).fired} · 실패 ${r(d).failed} · 승인 요청 ${r(d).approval}`),
  ];
  for (const s of Object.values(p.cur?.svc ?? {}).sort((a, b) => b.fail - a.fail).slice(0, 5)) rows.push({ label: `· ${s.name}`, value: `성공 ${s.ok} · 실패 ${s.fail} · 확인 불가 ${s.unknown}`, prev: null, delta: null });
  const xs = await all<{ workflow_name: string; status: string; at: string; github_run_url: string | null }>(env.DB, `SELECT workflow_name, status, COALESCE(completed_at, requested_at) AS at, github_run_url FROM workflow_executions WHERE status IN ('failed','timed_out','unknown') AND COALESCE(completed_at, requested_at) >= ? AND COALESCE(completed_at, requested_at) < ? ORDER BY at DESC LIMIT 20`, monthStart(period.months[0]!).toISOString(), monthEnd(period.months[period.months.length - 1]!).toISOString());
  return { rows, notes: ['조건부 자동화의 동작은 실행만 확인한 것이라 성공률에 넣지 않아요.'], evidence: xs.map((x) => ({ label: `${x.workflow_name} ${x.status === 'unknown' ? '확인 불가' : '실패'}`, at: kstDay(new Date(x.at)), href: x.github_run_url ?? '/tasks' })), timeline: 'run' };
}

async function priceRows(env: Env, deps: AppDeps, p: Pair<PriceData>): Promise<Built> {
  const names = new Map((await listPrice(env, deps.now())).map((i) => [i.id, i.name]));
  const rows: ReportRow[] = [];
  const ids = Object.keys(p.cur?.items ?? {}).filter((i) => names.has(i));
  for (const id of ids.slice(0, 20)) {
    const x = p.cur!.items[id]!;
    const y = p.prev?.items[id];
    const f = (n: number) => formatMoney(n, x.cur);
    rows.push({ label: names.get(id)!, value: x.n > 1 ? `${f(x.first)} → ${f(x.last)} (최저 ${f(x.min)} · 최고 ${f(x.max)})` : `${f(x.last)} (확인 1번)`, prev: y ? f(y.last) : NO_DATA, delta: x.n > 1 ? signed(x.last - x.first, f) : null });
  }
  return { rows, notes: rows.length ? ['변화는 이 기간 첫 확인값과 마지막 확인값의 차이예요(배송비 제외).'] : p.cur ? ['이 기간에 확인한 가격이 없어요.'] : [], evidence: ids.length ? [{ label: '생활 › 가격 감시', at: null, href: '/life' }] : [], timeline: null };
}

function alertRows(p: Pair<AlertData>): Built {
  const rows: ReportRow[] = [
    rowOf(p, '알림(기록용 제외)', (d) => d.n, count),
    textRow(p, '처리', (d) => (d.n ? `처리함 ${d.handled} · 닫음 ${d.dismissed} · 저절로 해결 ${d.resolved} · 남음 ${d.open}` : '알림 없음')),
    rowOf(p, '보낸 뒤 반응 없이 다시 생김', (d) => d.ignored, (n) => `${n}번`),
  ];
  for (const [k, v] of Object.entries(p.cur?.kinds ?? {}).sort((a, b) => b[1].n - a[1].n).slice(0, 5)) rows.push({ label: `· ${KIND_LABEL[k] ?? k}`, value: `${v.n}건 중 처리 ${v.handled} · 닫음 ${v.dismissed} · 반응 없음 ${v.ignored}번`, prev: null, delta: null });
  return { rows, notes: [], evidence: p.cur?.n ? [{ label: '작업함 › 알림', at: null, href: '/tasks' }] : [], timeline: 'change' };
}

// ---------------- 장부(구매·구독) ----------------
const inside = (d: string | undefined, p: Period) => !!d && d >= p.from && d <= p.to;
const sums = (rs: LifeRecordDto[]) => {
  const o = new Map<string, { n: number; minor: number; unknown: number }>();
  for (const r of rs) {
    const t = o.get(r.currency) ?? { n: 0, minor: 0, unknown: 0 };
    t.n++;
    if (r.amountMinor == null) t.unknown++;
    else t.minor += r.amountMinor;
    o.set(r.currency, t);
  }
  return o;
};
const moneyText = (rs: LifeRecordDto[]) => (rs.length ? [...sums(rs)].map(([c, t]) => `${t.n - t.unknown ? formatMoney(t.minor, c) : '금액 없음'}(${t.n}건${t.unknown && t.n - t.unknown ? `, 금액 없음 ${t.unknown}` : ''})`).join(' · ') : '0건');

function purchaseRows(all0: LifeRecordDto[], p: Period, q: Period, has: [boolean, boolean], same: boolean): Built {
  const recs = all0.filter((r) => r.kind === 'purchase');
  const get = (x: Period) => recs.filter((r) => inside(r.dates.date, x));
  const cur = get(p);
  const prev = get(q);
  const st = (rs: LifeRecordDto[], s: RecordState) => rs.filter((r) => r.recordState === s);
  const rows: ReportRow[] = [];
  const curs = [...new Set([...cur, ...prev].filter((r) => r.recordState === 'normal').map((r) => r.currency))].sort();
  const pairOf = (c: string): Pair<LifeRecordDto[]> => ({ cur: has[0] ? st(cur, 'normal').filter((r) => r.currency === c) : null, prev: has[1] ? st(prev, 'normal').filter((r) => r.currency === c) : null, same });
  for (const c of curs) rows.push(rowOf(pairOf(c), `구매 합계(${c})`, (rs) => rs.reduce((a, r) => a + (r.amountMinor ?? 0), 0), (n) => formatMoney(n, c)));
  const t = (label: string, f: (rs: LifeRecordDto[]) => string): ReportRow => ({ label, value: has[0] ? f(cur) : NO_DATA, prev: has[1] ? f(prev) : NO_DATA, delta: null });
  rows.push(t('구매 건수', (rs) => count(st(rs, 'normal').length)));
  for (const s of ['returned', 'refunded', 'cancelled', 'duplicate'] as const) if (st(cur, s).length || st(prev, s).length) rows.push(t(`${RECORD_STATE_LABEL[s]}(합계에서 뺌)`, (rs) => moneyText(st(rs, s))));
  const due = (k: string, x: Period) => recs.filter((r) => inside(r.dates[k], x) && r.status !== 'archived');
  rows.push({ label: '반품 기한이 든 물건', value: count(due('returnDeadline', p).length), prev: has[1] ? count(due('returnDeadline', q).length) : NO_DATA, delta: null });
  rows.push({ label: '보증이 끝나는 물건', value: count(due('warrantyEndDate', p).length), prev: has[1] ? count(due('warrantyEndDate', q).length) : NO_DATA, delta: null });
  const notes = ['장부에 적은 것만 세요. 통화가 다르면 합치지 않아요.'];
  // 같은 날·같은 이름·같은 금액은 중복 의심만 알린다(자동으로 빼지 않음)
  const seen = new Map<string, number>();
  for (const r of st(cur, 'normal')) {
    const k = `${r.name}|${r.dates.date}|${r.amountMinor}|${r.currency}`;
    seen.set(k, (seen.get(k) ?? 0) + 1);
  }
  const dup = [...seen.values()].filter((n) => n > 1).reduce((a, n) => a + n - 1, 0);
  if (dup) notes.push(`같은 날 같은 이름·금액인 기록이 ${dup}건 더 있어요. 중복이면 생활 장부에서 “중복 기록”으로 바꿔 주세요(지금은 합계에 들어 있어요).`);
  const noDate = recs.filter((r) => !r.dates.date).length;
  if (noDate) notes.push(`구매일이 없어 어느 기간에도 넣지 못한 기록 ${noDate}건.`);
  const noAmount = st(cur, 'normal').filter((r) => r.amountMinor == null).length;
  if (noAmount) notes.push(`금액이 없어 합계에 빠진 기록 ${noAmount}건.`);
  const evidence = [...cur].sort((a, b) => a.dates.date!.localeCompare(b.dates.date!)).slice(0, 30).map((r) => ({ label: `${r.name}${r.vendor ? ` · ${r.vendor}` : ''} ${r.amountMinor == null ? '금액 없음' : formatMoney(r.amountMinor, r.currency)}${r.recordState === 'normal' ? '' : ` · ${RECORD_STATE_LABEL[r.recordState]}`}`, at: r.dates.date!, href: '/life' }));
  return { rows, notes, evidence, timeline: 'purchase' };
}

/** 기준일부터 주기마다 이 기간에 든 결제 예정일. 기준일 전은 추측하지 않는다 */
export function paymentsIn(r: Pick<LifeRecordDto, 'dates' | 'cycle'>, from: string, to: string): string[] {
  const base = r.dates.nextPaymentDate ?? r.dates.renewalDate;
  if (!base) return [];
  const end = r.dates.endDate && r.dates.endDate < to ? r.dates.endDate : to;
  const out: string[] = [];
  for (let i = 0; i < 600; i++) {
    const d = r.cycle === 'weekly' ? addDays(base, 7 * i) : r.cycle === 'monthly' ? addMonths(base, i) : r.cycle === 'yearly' ? addMonths(base, 12 * i) : base;
    if (d > end) break;
    if (d >= from) out.push(d);
    if (!r.cycle || r.cycle === 'once') break;
  }
  return out;
}
function subscriptionRows(all0: LifeRecordDto[], p: Period, q: Period, has: [boolean, boolean], same: boolean): Built {
  const recs = all0.filter((r) => (r.kind === 'subscription' || r.kind === 'insurance' || r.kind === 'contract') && r.recordState !== 'duplicate' && r.recordState !== 'cancelled');
  const live = recs.filter((r) => r.status === 'active');
  const pay = (x: Period) => live.flatMap((r) => paymentsIn(r, x.from, x.to).map((d) => ({ r, d })));
  const a = pay(p);
  const b = pay(q);
  const rows: ReportRow[] = [];
  const sum = (xs: typeof a, c: string) => xs.filter((x) => x.r.currency === c).reduce((t, x) => t + (x.r.amountMinor ?? 0), 0);
  for (const c of [...new Set([...a, ...b].filter((x) => x.r.amountMinor != null).map((x) => x.r.currency))].sort()) rows.push(rowOf<typeof a>({ cur: a, prev: b.length ? b : null, same }, `결제 예정 합계(${c})`, (xs) => sum(xs, c), (n) => formatMoney(n, c)));
  rows.push({ label: '결제·갱신 예정', value: count(a.length), prev: b.length ? count(b.length) : NO_DATA, delta: null });
  const at = (k: string, x: Period) => recs.filter((r) => inside(r.dates[k], x)).length;
  rows.push({ label: '새로 시작한 것', value: count(at('startDate', p)), prev: has[1] ? count(at('startDate', q)) : NO_DATA, delta: null });
  rows.push({ label: '끝나는 것', value: count(at('endDate', p)), prev: has[1] ? count(at('endDate', q)) : NO_DATA, delta: null });
  const notes = ['장부에 적은 날짜와 주기로 계산한 예정이에요(실제 결제 확인 아님). 적어 둔 기준일 전의 결제는 추측하지 않아요.', '사용 기록을 모으지 않아 쓰지 않는 구독인지는 판단하지 않아요.'];
  const trials = live.filter((r) => inside(r.dates.trialEndDate, p));
  if (trials.length) notes.push(`무료 체험이 끝나는 것 ${trials.length}건: ${trials.map((r) => r.name).join(', ')}`);
  return { rows, notes, evidence: a.sort((x, y) => x.d.localeCompare(y.d)).slice(0, 30).map((x) => ({ label: `${x.r.name} ${x.r.amountMinor == null ? '금액 없음' : formatMoney(x.r.amountMinor, x.r.currency)}`, at: x.d, href: '/life' })), timeline: null };
}

// ---------------- 조립 ----------------
export async function buildReport(env: Env, deps: AppDeps, kind: 'month' | 'year', id: string): Promise<ReportDto> {
  const now = deps.now();
  const nowMonth = monthOf(now);
  if (id > (kind === 'month' ? nowMonth : nowMonth.slice(0, 4))) throw new ReportError('아직 오지 않은 기간이에요.');
  const p = periodOf(kind, id);
  const q = periodOf(kind, kind === 'month' ? addMonth(id, -1) : String(Number(id) - 1));
  const inProgress = p.to >= kstDay(now);
  const c = new Collector(env, deps);
  const start = kstDay(new Date((await c.state()).start!));
  const sections: ReportSectionDto[] = [];

  const monthly = async <K extends MonthlyId>(s: K) => {
    const [a, b] = await Promise.all([p, q].map((x) => Promise.all(x.months.map((m) => c.cell(m, s)))));
    const [ca, cb] = [coverageOf(a!, nowMonth), coverageOf(b!, nowMonth)];
    const pick = (cells: MonthCell<K>[]) => cells.filter((x) => x.data).map((x) => x.data as MonthlyData[K]);
    return { a: pick(a as MonthCell<K>[]), b: pick(b as MonthCell<K>[]), ca, cb, same: !inProgress && ca.state === 'full' && cb.state === 'full', raw: (a as MonthCell[]).some((x) => x.source === 'raw') };
  };
  const pair = <T, R>(x: { a: T[]; b: T[]; same: boolean }, f: (xs: T[], months: string[]) => R): Pair<R> => ({ cur: x.a.length ? f(x.a, p.months) : null, prev: x.b.length ? f(x.b, q.months) : null, same: x.same });
  const add = (idS: ReportSectionId, ca: ReportCoverage, cb: ReportCoverage, built: Built) => sections.push({ id: idS, title: REPORT_SECTION_LABEL[idS], coverage: ca, prevCoverage: cb, ...(ca.state === 'none' ? { ...built, rows: [], evidence: [] } : built) });

  let ledger: LifeRecordDto[] | null = null;
  try {
    ledger = await listLife(env, { includeEnded: true });
  } catch {
    ledger = null;
  }
  const ledgerCov = (x: Period, kinds: string[]): ReportCoverage => {
    if (!ledger) return { state: 'none', from: null, to: null, note: '생활 장부를 읽지 못해 자료 없음', missing: [] };
    const any = ledger.some((r) => kinds.includes(r.kind) && (Object.values(r.dates).some((d) => d >= x.from && d <= x.to) || (kinds.includes('subscription') && paymentsIn(r, x.from, x.to).length > 0)));
    const to = x.to < kstDay(now) ? x.to : kstDay(now);
    if (x.to < start && !any) return { state: 'none', from: null, to: null, note: '장부를 쓰기 전이라 자료 없음', missing: [] };
    if (x.from < start) return { state: 'partial', from: x.from, to, note: `${start} 전은 나중에 적은 것만`, missing: [] };
    return { state: 'full', from: x.from, to, note: null, missing: [] };
  };

  for (const s of REPORT_SECTIONS) {
    if (s === 'purchases' || s === 'subscriptions') {
      const kinds = s === 'purchases' ? ['purchase'] : ['subscription', 'insurance', 'contract'];
      const [ca, cb] = [ledgerCov(p, kinds), ledgerCov(q, kinds)];
      const has: [boolean, boolean] = [ca.state !== 'none', cb.state !== 'none'];
      add(s, ca, cb, (s === 'purchases' ? purchaseRows : subscriptionRows)(ledger ?? [], p, q, has, !inProgress && ca.state === 'full' && cb.state === 'full'));
      continue;
    }
    if (s === 'fixedcost') {
      const m = await monthly('fixedcost');
      add(s, m.ca, m.cb, fixedRows(pair(m, (xs) => xs), p));
    } else if (s === 'schedule') {
      const m = await monthly('schedule');
      add(s, m.ca, m.cb, scheduleRows(pair(m, mergeSchedule)));
    } else if (s === 'tasks') {
      const m = await monthly('tasks');
      add(s, m.ca, m.cb, await taskRows(env, pair(m, (xs, months) => (kind === 'year' ? mergeTasks(xs, months) : xs[0]!)), p, m.raw ? m.ca.from : null));
    } else if (s === 'automation') {
      const m = await monthly('automation');
      add(s, m.ca, m.cb, await autoRows(env, pair(m, mergeAuto), p));
    } else if (s === 'prices') {
      const m = await monthly('prices');
      add(s, m.ca, m.cb, await priceRows(env, deps, pair(m, mergePrices)));
    } else {
      const m = await monthly('alerts');
      add(s, m.ca, m.cb, alertRows(pair(m, mergeAlerts)));
    }
  }
  const notes: string[] = [];
  if (inProgress) notes.push(`아직 끝나지 않은 기간이에요. ${kstDay(now)}까지의 자료이고, 끝난 이전 기간과는 길이가 달라 변화를 계산하지 않은 줄이 있어요.`);
  if (start > p.from && start <= p.to) notes.push(`${start}부터 기록을 모으기 시작했어요. 그 전은 0 이 아니라 자료 없음이에요.`);
  return { kind, period: id, label: p.label, from: p.from, to: p.to, inProgress, prevPeriod: q.id, prevLabel: q.label, asOf: now.toISOString(), sections, notes };
}

/** 대화용 짧은 글 */
export function reportText(r: ReportDto): string {
  const lines = [`${r.label} 보고서${r.inProgress ? '(진행 중)' : ''} · ${r.prevLabel}과 비교`];
  for (const s of r.sections) {
    if (s.coverage.state === 'none') {
      lines.push(`${s.title}: ${s.coverage.note ?? NO_DATA}`);
      continue;
    }
    const rows = s.rows.filter((x) => !x.label.startsWith('·')).slice(0, 2);
    lines.push(`${s.title}${s.coverage.state === 'partial' ? '(일부 기간)' : ''}: ${rows.length ? rows.map((x) => `${x.label} ${x.value}${x.delta ? `(${x.delta})` : ''}`).join(', ') : NO_DATA}`);
  }
  return lines.join('\n');
}
