// 달력 날짜 도우미(랭 4.0). 만료일·생일·결제일처럼 시간이 없는 날짜는 'YYYY-MM-DD'(Asia/Seoul 기준)로만 다룬다.
// UTC 시각으로 바꾸지 않는다(자정 근처에서 하루 밀리는 오류 방지). 계산은 모두 UTC 자정 기준 정수 일수로 한다.
import { kstDay, kstParts } from '../lib/time';

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function ymd(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
export function isValidDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}
const dayNum = (s: string) => {
  const [y, m, d] = s.split('-').map(Number) as [number, number, number];
  return Math.round(Date.UTC(y, m - 1, d) / 86400_000);
};
/** b - a (일) */
export function diffDays(a: string, b: string): number {
  return dayNum(b) - dayNum(a);
}
export function addDays(s: string, n: number): string {
  const t = new Date((dayNum(s) + n) * 86400_000);
  return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}
export function todayKst(now: Date): string {
  return kstDay(now);
}
function daysIn(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}
/** 월을 더한다. 말일 넘침은 그 달 말일로(1/31 + 1개월 = 2/28·29) */
export function addMonths(s: string, n: number): string {
  const [y, m, d] = s.split('-').map(Number) as [number, number, number];
  const idx = y * 12 + (m - 1) + n;
  const ny = Math.floor(idx / 12);
  const nm = (idx % 12) + 1;
  return ymd(ny, nm, Math.min(d, daysIn(ny, nm)));
}

/**
 * 매년 반복 날짜의 다음 날짜(오늘 포함). 2월 29일은 평년에 2월 28일로 본다(D-44).
 * 음력은 계산하지 않는다(호출하는 쪽이 solar_override 를 쓴다).
 */
export function nextAnnual(month: number, day: number, today: string): string {
  const [ty] = today.split('-').map(Number) as [number];
  for (const y of [ty, ty + 1]) {
    const d = month === 2 && day === 29 && daysIn(y, 2) === 28 ? 28 : Math.min(day, daysIn(y, month));
    const cand = ymd(y, month, d);
    if (diffDays(today, cand) >= 0) return cand;
  }
  return ymd(ty + 1, month, day);
}

/** 주기 결제의 다음 날짜(오늘 포함). 기준일에서 주기만큼 앞으로 민다 */
export function nextCycleDate(base: string, cycle: 'monthly' | 'yearly' | 'weekly' | 'once' | null, today: string): string | null {
  if (!isValidDate(base)) return null;
  if (!cycle || cycle === 'once') return diffDays(today, base) >= 0 ? base : null;
  let d = base;
  for (let i = 0; i < 1200 && diffDays(today, d) < 0; i++) d = cycle === 'weekly' ? addDays(d, 7) : addMonths(d, cycle === 'yearly' ? 12 : 1);
  return d;
}

export interface ParsedDate {
  date: string;
  /** 원문에서 찾은 글자 그대로 */
  phrase: string;
  /** 연도가 원문에 없어 추정했거나 상대 표현이면 needs_confirmation */
  exact: boolean;
}

/**
 * 글 속의 날짜를 모두 찾는다(달력 날짜만, 시간 무시).
 * 지원: 2027-01-15 / 2027.1.15 / 2027/01/15 / 2027년 1월 15일 / 1월 15일 / 1/15 / 오늘·내일·모레 / 다음 달 15일 / 이번 달 말
 */
export function findDates(text: string, now: Date): ParsedDate[] {
  const out: ParsedDate[] = [];
  const today = todayKst(now);
  const p = kstParts(now);
  const seen = new Set<string>();
  const push = (date: string, phrase: string, exact: boolean) => {
    if (!isValidDate(date)) return;
    const k = `${date}|${phrase}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ date, phrase, exact });
  };
  const used: [number, number][] = [];
  const overlaps = (i: number, len: number) => used.some(([a, b]) => i < b && i + len > a);
  const scan = (re: RegExp, fn: (m: RegExpExecArray) => [string, boolean] | null) => {
    for (const m of text.matchAll(re)) {
      if (overlaps(m.index!, m[0].length)) continue;
      const r = fn(m as RegExpExecArray);
      if (!r) continue;
      used.push([m.index!, m.index! + m[0].length]);
      push(r[0], m[0].trim(), r[1]);
    }
  };
  scan(/(20\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})\s*일?/g, (m) => [ymd(+m[1]!, +m[2]!, +m[3]!), true]);
  scan(/다음\s*달\s*(\d{1,2})\s*일/g, (m) => {
    const d = addMonths(ymd(p.y, p.m, 1), 1);
    return [ymd(+d.slice(0, 4), +d.slice(5, 7), +m[1]!), false];
  });
  scan(/이번\s*달\s*(\d{1,2})\s*일/g, (m) => [ymd(p.y, p.m, +m[1]!), false]);
  scan(/이번\s*달\s*(말|안)/g, () => [ymd(p.y, p.m, daysIn(p.y, p.m)), false]);
  scan(/(?<!\d)(\d{1,2})\s*월\s*(\d{1,2})\s*일/g, (m) => {
    const mo = +m[1]!;
    const d = +m[2]!;
    if (mo < 1 || mo > 12) return null;
    // 연도가 없으면 오늘 이후 가장 가까운 날짜로 본다(지난 날짜면 내년)
    let cand = ymd(p.y, mo, d);
    if (isValidDate(cand) && diffDays(today, cand) < -31) cand = ymd(p.y + 1, mo, d);
    return [cand, false];
  });
  scan(/(?<![\d.])(\d{1,2})\/(\d{1,2})(?![\d/])/g, (m) => {
    const mo = +m[1]!;
    const d = +m[2]!;
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    let cand = ymd(p.y, mo, d);
    if (isValidDate(cand) && diffDays(today, cand) < -31) cand = ymd(p.y + 1, mo, d);
    return [cand, false];
  });
  scan(/(오늘|내일|모레|글피)/g, (m) => [addDays(today, { 오늘: 0, 내일: 1, 모레: 2, 글피: 3 }[m[1] as '오늘']), false]);
  return out;
}

/** 날짜 앞뒤 문맥으로 의미를 붙인다(갱신·만료·결제·반품 등) */
export function dateRole(context: string): string | null {
  const c = context;
  if (/(반품|환불)\s*(가능)?\s*(기한|기간|마감|까지)?/.test(c)) return 'returnDeadline';
  if (/(무료\s*체험|체험\s*기간|트라이얼|trial)/i.test(c)) return 'trialEndDate';
  if (/(갱신|재계약|renew)/i.test(c)) return 'renewalDate';
  if (/(보증|워런티|warranty|A\/?S\s*기간)/i.test(c)) return 'warrantyEndDate';
  if (/(만료|유효\s*기간|사용\s*기한|유효기간|expire|expiry)/i.test(c)) return 'expiryDate';
  if (/(다음\s*결제|결제\s*(예정|일)|청구|자동\s*결제|billing)/i.test(c)) return 'nextPaymentDate';
  if (/(도착|배송\s*(예정|일)|출고)/.test(c)) return 'deliveryDate';
  if (/(정기\s*검사|점검|정비|검사\s*(기간|일))/.test(c)) return 'inspectionDate';
  if (/(종료|끝나|만기)/.test(c)) return 'endDate';
  if (/(시작|개시|가입일|계약일)/.test(c)) return 'startDate';
  if (/(구매|주문|결제\s*완료|결제일)/.test(c)) return 'date';
  return null;
}
