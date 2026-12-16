// IANA 시간대 벽시계 계산(루틴 스케줄용). 기본은 Asia/Seoul(서머타임 없음)이지만 서머타임이 있는 시간대도 맞게 계산한다.
// - 없는 시각(봄에 시계를 당길 때 생기는 빈칸)은 앞으로 민다. 겹치는 시각(가을)은 앞의 것을 쓴다.
// - Worker 는 UTC 로 돈다. 날짜 판단은 반드시 여기나 time.ts 를 거친다.
export const DEFAULT_TZ = 'Asia/Seoul';

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short' });
    fmtCache.set(tz, f);
  }
  return f;
}

export function isValidTz(tz: string): boolean {
  try {
    fmt(tz);
    return true;
  } catch {
    return false;
  }
}

const WD: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export interface ZonedParts {
  y: number;
  m: number;
  d: number;
  h: number;
  min: number;
  dow: number;
}

export function zonedParts(date: Date, tz = DEFAULT_TZ): ZonedParts {
  const out: Record<string, string> = {};
  for (const p of fmt(tz).formatToParts(date)) out[p.type] = p.value;
  return { y: Number(out.year), m: Number(out.month), d: Number(out.day), h: Number(out.hour) % 24, min: Number(out.minute), dow: WD[out.weekday ?? 'Sun'] ?? 0 };
}

/** tz 의 UTC 오프셋(ms) */
function offsetAt(ms: number, tz: string): number {
  const p = zonedParts(new Date(ms), tz);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min);
  return asUtc - Math.floor(ms / 60_000) * 60_000;
}

/** tz 벽시계 → UTC Date. 월·일 넘침(32일 등)은 Date.UTC 처럼 다음 달로 넘어간다. */
export function zonedToUtc(y: number, m: number, d: number, h: number, min: number, tz = DEFAULT_TZ): Date {
  const guess = Date.UTC(y, m - 1, d, h, min);
  const o1 = offsetAt(guess - 0, tz);
  let t = guess - o1;
  const o2 = offsetAt(t, tz);
  if (o2 !== o1) t = guess - o2;
  return new Date(t);
}

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** 그 달의 n번째(1~5, -1=마지막) 요일 날짜. 없으면 null(예: 다섯째 월요일이 없는 달) */
export function nthWeekdayOfMonth(y: number, m: number, nth: number, weekday: number): number | null {
  const dim = daysInMonth(y, m);
  if (nth === -1) {
    const lastDow = new Date(Date.UTC(y, m - 1, dim)).getUTCDay();
    return dim - ((lastDow - weekday + 7) % 7);
  }
  const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const day = 1 + ((weekday - firstDow + 7) % 7) + (nth - 1) * 7;
  return day <= dim ? day : null;
}
