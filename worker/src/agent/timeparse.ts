// 한국어 예약 시각 해석. "내일 7시", "모레 오후 3시 30분", "30분 뒤", "2시간 후", "금요일 9시", "12월 20일 8시".
// 해석하지 못하면 null — 지어내지 않고 되묻는다.
import { fromKst, kstParts } from '../lib/time';

const DOW: Record<string, number> = { 일: 0, 월: 1, 화: 2, 수: 3, 목: 4, 금: 5, 토: 6 };
const KO_NUM: Record<string, number> = { 한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10, 열한: 11, 열두: 12 };

function num(s: string): number {
  return /^\d+$/.test(s) ? Number(s) : (KO_NUM[s] ?? NaN);
}

function daysIn(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export interface ParsedTime {
  at: Date;
  /** 사용자가 말한 시각 표현(근거 칩·확인 문구용) */
  phrase: string;
}

export function parseWhen(text: string, now: Date): ParsedTime | null {
  // 상대 시간
  const rel = /(\d+|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*(분|시간)\s*(뒤|후|있다가)/.exec(text);
  if (rel) {
    const n = num(rel[1]!);
    if (Number.isFinite(n)) return { at: new Date(now.getTime() + n * (rel[2] === '분' ? 60_000 : 3_600_000)), phrase: rel[0] };
  }

  const p = kstParts(now);
  let y = p.y;
  let m = p.m;
  let d = p.d;
  let dayGiven = false;
  const dayWord = /(오늘|내일|낼|모레|글피)/.exec(text);
  if (dayWord) {
    const add = { 오늘: 0, 내일: 1, 낼: 1, 모레: 2, 글피: 3 }[dayWord[1] as '오늘'] ?? 0;
    const base = fromKst(y, m, d + add);
    ({ y, m, d } = kstParts(base));
    dayGiven = true;
  }
  const md = /(\d{1,2})\s*월\s*(\d{1,2})\s*일/.exec(text);
  if (md) {
    m = Number(md[1]);
    d = Number(md[2]);
    if (fromKst(y, m, d, 23, 59) < now) y += 1;
    dayGiven = true;
  }
  const dw = /(다음\s*주\s*)?([일월화수목금토])요일/.exec(text);
  if (dw && !md) {
    const target = DOW[dw[2]!]!;
    let diff = (target - p.dow + 7) % 7;
    // "다음 주 X요일" = 다음 주(월~일) 안의 X요일. 금요일에 "다음 주 월요일" 은 3일 뒤(10일 뒤 아님)
    if (dw[1]) diff = 7 - ((p.dow + 6) % 7) + ((target + 6) % 7);
    const base = fromKst(p.y, p.m, p.d + diff);
    ({ y, m, d } = kstParts(base));
    dayGiven = true;
  }

  // 랭 4.1: 없는 날짜(평년 2월 29일, 4월 31일 등)는 다음 날로 넘기지 않고 되묻는다
  if (m < 1 || m > 12 || d < 1 || d > daysIn(y, m)) return null;

  // 자정(그날이 끝나는 24시 = 다음 날 0시)·정오(12시)
  const noonMid = /(자정|정오)/.exec(text);
  if (noonMid && !/\d{1,2}\s*시/.test(text)) {
    const at = noonMid[1] === '정오' ? fromKst(y, m, d, 12, 0) : fromKst(y, m, d + 1, 0, 0);
    const fixed = !dayGiven && at <= now ? fromKst(y, m, d + 1, noonMid[1] === '정오' ? 12 : 24, 0) : at;
    if (fixed <= now) return null;
    return { at: fixed, phrase: [dayWord?.[0] ?? md?.[0] ?? dw?.[0], noonMid[1]].filter(Boolean).join(' ') };
  }

  const hm = /(새벽|아침|오전|오후|저녁|밤)?\s*(\d{1,2}|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|열한|열두)\s*시(?:\s*(반|\d{1,2}\s*분))?/.exec(text);
  if (!hm) {
    if (!dayGiven) return null;
    // 날짜만 말하면 아침 9시. 이미 지났으면(오늘 10시에 "오늘") 지어내지 않고 되묻는다
    const at9 = fromKst(y, m, d, 9, 0);
    if (at9 <= now) return null;
    return { at: at9, phrase: (dayWord?.[0] ?? md?.[0] ?? dw?.[0] ?? '').trim() + ' 9시' };
  }
  let h = num(hm[2]!);
  if (!Number.isFinite(h) || h > 24) return null;
  const minPart = hm[3];
  const min = !minPart ? 0 : minPart === '반' ? 30 : Number(minPart.replace(/\D/g, ''));
  if (min > 59) return null;
  const mer = hm[1];
  if (mer === '저녁' || mer === '밤') {
    // "밤 12시" 는 그날이 끝나는 자정
    h = h === 12 ? 24 : h < 12 ? h + 12 : h;
  } else if (mer === '오후') {
    if (h < 12) h += 12;
  } else if (mer === '오전' || mer === '아침' || mer === '새벽') {
    if (h === 12) h = 0;
  } else if (h >= 1 && h <= 6) {
    // 오전/오후 없이 1~6시는 오후로 본다(새벽 알림은 드물다)
    h += 12;
  }
  let at = fromKst(y, m, d, h, min);
  if (!dayGiven && at <= now) {
    // "7시"인데 이미 지났으면: 오전 시각이고 오후가 남았으면 오후, 아니면 내일
    const pm = h < 12 && !mer ? fromKst(y, m, d, h + 12, min) : null;
    at = pm && pm > now ? pm : fromKst(y, m, d + 1, h, min);
  }
  if (at <= now) return null;
  return { at, phrase: [dayWord?.[0] ?? md?.[0] ?? dw?.[0], hm[0].trim()].filter(Boolean).join(' ') };
}
