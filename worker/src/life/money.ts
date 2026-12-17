// 금액 파싱(랭 4.0). 정수 최소 단위로만 다룬다: KRW = 원(소수 0자리), USD·EUR·JPY 등은 ISO 4217 소수 자리.
const MINOR_DIGITS: Record<string, number> = { KRW: 0, JPY: 0, USD: 2, EUR: 2, GBP: 2, CNY: 2 };

export interface ParsedAmount {
  minor: number;
  currency: string;
  phrase: string;
}

export function minorDigits(currency: string): number {
  return MINOR_DIGITS[currency] ?? 2;
}

/** "3만 9천", "12,900", "1.5만" → 원 단위 정수 */
function koreanNumber(s: string): number | null {
  const t = s.replace(/[,\s]/g, '');
  if (/^\d+(\.\d+)?$/.test(t)) return Math.round(Number(t));
  const m = /^(?:(\d+(?:\.\d+)?)억)?(?:(\d+(?:\.\d+)?)만)?(?:(\d+)천)?(?:(\d+)백)?(\d+)?$/.exec(t);
  if (!m || !t) return null;
  const v = (Number(m[1] ?? 0) * 1e8) + Number(m[2] ?? 0) * 1e4 + Number(m[3] ?? 0) * 1e3 + Number(m[4] ?? 0) * 100 + Number(m[5] ?? 0);
  return v > 0 ? Math.round(v) : null;
}

/** 글 속 금액을 모두 찾는다 */
export function findAmounts(text: string): ParsedAmount[] {
  const out: ParsedAmount[] = [];
  const used: [number, number][] = [];
  const take = (m: RegExpMatchArray, minor: number | null, currency: string) => {
    const i = m.index!;
    if (minor === null || minor <= 0 || used.some(([a, b]) => i < b && i + m[0].length > a)) return;
    used.push([i, i + m[0].length]);
    out.push({ minor, currency, phrase: m[0].trim() });
  };
  for (const m of text.matchAll(/(?:US\$|\$|USD\s?)(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/gi)) take(m, Math.round(Number(m[1]!.replace(/,/g, '')) * 100), 'USD');
  for (const m of text.matchAll(/(?:€|EUR\s?)(\d+(?:[.,]\d{1,2})?)/gi)) take(m, Math.round(Number(m[1]!.replace(',', '.')) * 100), 'EUR');
  for (const m of text.matchAll(/(?:₩|KRW\s?)\s?(\d{1,3}(?:,\d{3})+|\d+)/gi)) take(m, koreanNumber(m[1]!), 'KRW');
  for (const m of text.matchAll(/((?:\d+(?:\.\d+)?\s*억\s*)?(?:\d+(?:\.\d+)?\s*만\s*)?(?:\d+\s*천\s*)?(?:\d{1,3}(?:,\d{3})+|\d+)?)\s*원(?!래|인|본|하|룸|격|칙|숭이)/g)) {
    const raw = m[1]!.trim();
    if (!raw || !/\d/.test(raw)) continue;
    take(m, koreanNumber(raw), 'KRW');
  }
  return out;
}

export function formatMoney(minor: number | null, currency = 'KRW'): string {
  if (minor == null) return '확인 필요';
  if (currency === 'KRW') return `${minor.toLocaleString('ko-KR')}원`;
  const d = minorDigits(currency);
  return `${(minor / 10 ** d).toFixed(d)} ${currency}`;
}
