// 한국 시간 도우미. Worker는 UTC로 돌기 때문에 날짜 판단은 모두 여기서 한다.
export const KST_OFFSET_MS = 9 * 3600_000;

/** KST 기준 YYYY-MM-DD */
export function kstDay(d: Date): string {
  return new Date(d.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10);
}

/** KST 벽시계 성분 */
export function kstParts(d: Date) {
  const k = new Date(d.getTime() + KST_OFFSET_MS);
  return { y: k.getUTCFullYear(), m: k.getUTCMonth() + 1, d: k.getUTCDate(), h: k.getUTCHours(), min: k.getUTCMinutes(), dow: k.getUTCDay() };
}

/** KST 벽시계 → UTC Date */
export function fromKst(y: number, m: number, d: number, h = 0, min = 0): Date {
  return new Date(Date.UTC(y, m - 1, d, h, min) - KST_OFFSET_MS);
}

export function fmtKst(d: Date): string {
  const p = kstParts(d);
  const wd = '일월화수목금토'[p.dow];
  const ampm = p.h < 12 ? '오전' : '오후';
  const h12 = p.h % 12 === 0 ? 12 : p.h % 12;
  return `${p.m}월 ${p.d}일(${wd}) ${ampm} ${h12}시${p.min ? ` ${p.min}분` : ''}`;
}

/** 시각만(오전/오후 N시 M분) — 같은 날 범위의 끝 표시용 */
export function hmKst(d: Date): string {
  const p = kstParts(d);
  const h12 = p.h % 12 === 0 ? 12 : p.h % 12;
  return `${p.h < 12 ? '오전' : '오후'} ${h12}시${p.min ? ` ${p.min}분` : ''}`;
}

export function newId(prefix: string): string {
  const b = new Uint8Array(9);
  crypto.getRandomValues(b);
  return prefix + '_' + Array.from(b, (x) => x.toString(36).padStart(2, '0')).join('').slice(0, 14);
}
