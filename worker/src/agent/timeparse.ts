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

// ---- 날짜를 가리키는 말(D-85). 모르는 말을 다른 날로 바꿔 듣지 않는다 ----
const DAYS_KO: Record<string, number> = { 하루: 1, 이틀: 2, 사흘: 3, 나흘: 4, 닷새: 5, 엿새: 6, 이레: 7, 열흘: 10, 보름: 15 };
/** "사흘 뒤", "3일 후", "일주일 뒤", "2주 뒤" */
const DAYS_LATER = /(하루|이틀|사흘|나흘|닷새|엿새|이레|열흘|보름|일주일|(\d{1,3})\s*일|(\d{1,2}|한|두|세|네)\s*주일?)\s*(뒤|후|있다가)/;
/** "25일", "다음 달 1일". "3일 뒤·동안·전"과 "12월 25일"은 아니다 */
const DAY_OF_MONTH = /(?:(이번|다음)\s*달\s*)?(?<![\d월]\s?)(\d{1,2})\s*일(?!\s*(?:뒤|후|있다가|동안|간|치|째|마다|전|안|이내|차|정도|부터|까지|요일))(?![가-힣]*요일)/;
/** 날짜가 고정된 양력 휴일. 물건 이름("크리스마스 선물")이 아니라 때를 말할 때만 */
const FIXED_DAY = /(크리스마스\s*이브|크리스마스|성탄절|새해\s*첫날|삼일절|어린이날|현충일|광복절|개천절|한글날)(?=\s*(?:에|날|당일|새벽|아침|오전|오후|낮|저녁|밤|\d{1,2}\s*시))/;
const FIXED_MD: Record<string, [number, number]> = { 크리스마스이브: [12, 24], 크리스마스: [12, 25], 성탄절: [12, 25], 새해첫날: [1, 1], 삼일절: [3, 1], 어린이날: [5, 5], 현충일: [6, 6], 광복절: [8, 15], 개천절: [10, 3], 한글날: [10, 9] };
/** 해마다 날짜가 바뀌는 명절은 추측하지 않고 되묻는다 */
const LUNAR_DAY = /(설날|추석|구정|한가위)(?=\s*(?:에|날|당일|새벽|아침|오전|오후|낮|저녁|밤|\d{1,2}\s*시))/;
/** "말일", "다음 달 말일". "주말 일정"의 '말일'은 아니다 */
const MONTH_END = /(?:(이번|다음)\s*달\s*)?(?<![가-힣])(말일|마지막\s*날)(?=\s|에|까지|$)/;
/** 오늘·내일·모레·글피. "보낼 거"의 '낼'은 날짜가 아니다 */
const DAY_WORD = /(?<![가-힣])(오늘|내일|낼|모레|글피)/;
/** 주·달까지만 말하고 무슨 요일·며칠인지 없는 말("주말 2시", "다음 주 3시"). 오늘로 바꿔 듣지 않고 되묻는다 */
const LOOSE_DAY = /(주말|평일|(?:이번|다음|다다음)\s*(?:주|달)|월말|연말|내년)에?\s*(?:새벽|아침|오전|오후|낮|점심|저녁|밤)?\s*(?:\d{1,2}|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|열한|열두)\s*시(?!간)/;
/** "10분 전에 알려줘"처럼 앞당기는 말. "3시 30분 전에"는 3시 30분과 헷갈려 받지 않는다 */
const BEFORE = /(\d{1,3}|한|두|세|네|다섯|열)\s*(분|시간)(\s*반)?\s*전(?=에?\s*(?:알려|알림|알람|깨워|리마인드|$))/;

/** 줄임말과 숫자 표기를 풀어 쓴다: 담주, 내일모레, 15:30, 12/24. 여러 번 거쳐도 결과가 같다. "1/2 컵" 같은 분수는 날짜로 보지 않는다 */
export function normalizeWhen(text: string): string {
  return normalizeDayWords(text)
    .replace(/(?<![\d:/.])([01]?\d|2[0-4]):([0-5]\d)(?![\d:])/g, (_m, h: string, mi: string) => `${Number(h)}시${Number(mi) ? ` ${Number(mi)}분` : ''}`)
    .replace(/(?<![\d/])(1[0-2]|0?[1-9])\/(3[01]|[12]\d|0?[1-9])(?=\s|에|까지|$)(?!(?<=\/[1-5])\s+(?!에|까지|새벽|아침|오전|오후|낮|저녁|밤|\d))/g, (_m, mo: string, d: string) => `${Number(mo)}월 ${Number(d)}일`);
}
/** 낱말만 바꾸는 것(말을 정리할 때 먼저 쓴다. 저장할 글의 숫자는 건드리지 않는다) */
export function normalizeDayWords(text: string): string {
  return text
    .replace(/(?<![가-힣])(?:내일|낼)\s*모레/g, '모레')
    .replace(/(?<![가-힣])담\s*(주|달)(?=[\s에은는이의]|$)/g, '다음 $1')
    .replace(/(?<![가-힣])낼(?=\s|$)/g, '내일');
}
/** "내일 저녁에"처럼 때만 있고 몇 시인지 없는 말. 날짜만 있을 때 쓰는 아침 9시로 바꿔 듣지 않고 되묻는다 */
export const lacksHour = (text: string) => /(새벽|점심|낮|오후|저녁|밤)(때|쯤)?에?(?=\s|$)/.test(text) && !/(시(?!간)|(분|시간)(\s*반)?\s*(뒤|후|전|있다가)|자정|정오)/.test(normalizeWhen(text));
/** 날짜를 콕 집은 말이 있는가(없으면 부르는 쪽이 오늘·이번 주 같은 기본값을 쓴다) */
export const namesDay = (text: string) => [/(\d{1,2}\s*월\s*\d{1,2}\s*일|[일월화수목금토]요일|(?<![가-힣])글피)/, DAYS_LATER, DAY_OF_MONTH, FIXED_DAY, MONTH_END].some((re) => re.test(normalizeWhen(text)));
/** 오늘·내일까지 넣어, 어느 날인지 말했는가 */
export const saysDay = (text: string) => namesDay(text) || DAY_WORD.test(normalizeWhen(text));
/** 시각 표현을 걷어 낼 때 쓰는 말들(알림 내용·일정 제목) */
export const WHEN_WORDS: RegExp[] = [BEFORE, DAYS_LATER, DAY_OF_MONTH, FIXED_DAY, MONTH_END];

// ---- 기간("3시부터 5시까지", "1월 5일부터 7일까지")과 길이("한 시간 회의") ----
const HOUR = String.raw`(?:(?:새벽|아침|오전|오후|낮|점심|저녁|밤)\s*)?(?:\d{1,2}|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|열한|열두)\s*시(?!간)(?:\s*(?:반|\d{1,2}\s*분))?`;
const DAY = String.raw`(?:(?:이번|다음|다다음)\s*[주달]\s*)?(?:\d{1,2}\s*월\s*\d{1,2}\s*일|\d{1,2}\s*일|[일월화수목금토]요일|오늘|내일|모레|글피)`;
const TIME_SPAN = new RegExp(`(${HOUR})\\s*(?:부터|에서|~|-)\\s*(${HOUR})(?:\\s*까지)?`);
const DAY_SPAN = new RegExp(`(?<![가-힣])(${DAY})\\s*(?:부터|에서|~|-)\\s*(${DAY})(?:\\s*까지)?`);
const DURATION = /(?<![\d가-힣])(?:(\d{1,2}|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*시간(\s*반)?|(?<!시\s*)(\d{1,3})\s*분)(?!\s*(?:뒤|후|전|있다가|마다))\s*(?:동안|짜리|정도)?/;
/** "3~5시" → "3시부터 5시" */
const openSpan = (text: string) => normalizeWhen(text).replace(/(?<![\d월/])(\d{1,2})\s*[~-]\s*(?=(?:오전|오후|저녁|밤)?\s*\d{1,2}\s*시)/g, '$1시부터 ');
/** 일정 제목을 뽑을 때: 기간과 길이를 걷어 낸다 */
export const stripSpan = (text: string) => openSpan(text).replace(TIME_SPAN, ' ').replace(DAY_SPAN, ' ').replace(DURATION, ' ');
/** 말한 길이(분). 없거나 일정으로 쓸 수 없는 길이면 null */
export function durationOf(text: string): number | null {
  const m = DURATION.exec(openSpan(text).replace(TIME_SPAN, ' '));
  if (!m) return null;
  const min = m[1] ? num(m[1]) * 60 + (m[2] ? 30 : 0) : Number(m[3]);
  return min >= 10 && min <= 1440 ? min : null;
}
/** 시작과 끝을 함께 말했으면 그 기간. 그런 말이 없으면 undefined, 말했는데 정할 수 없으면 null(짧게 줄여 듣지 않고 되묻는다) */
export function parseSpan(raw: string, now: Date): { start: Date; end: Date; allDay: boolean } | null | undefined {
  const text = openSpan(raw);
  const t = TIME_SPAN.exec(text);
  const days = DAY_SPAN.exec(text);
  if (days) {
    // 며칠에 걸친 일정은 종일만 만든다
    if (new RegExp(HOUR).test(text)) return null;
    const p = kstParts(now);
    const today = fromKst(p.y, p.m, p.d);
    const from = parseWhen(days[1]!, today);
    // "5일부터 7일"의 7일은 시작한 날 뒤의 7일. 오늘·내일은 늘 오늘을 기준으로 한다
    const to = from && parseWhen(days[2]!, DAY_WORD.test(days[2]!) ? today : new Date(from.at.getTime() - 9 * 3_600_000));
    if (!from || !to || to.at < from.at || to.at.getTime() - from.at.getTime() > 60 * 86400_000) return null;
    const [a, b] = [kstParts(from.at), kstParts(to.at)];
    return { start: fromKst(a.y, a.m, a.d), end: fromKst(b.y, b.m, b.d + 1), allDay: true };
  }
  // "1월 5일 3시부터 1월 7일 5시까지": 끝을 말했는데 담을 수 없으면 한 시간짜리로 줄여 듣지 않는다
  if (!t) return /부터.{0,20}(?:일|시|분|반)\s*까지/.test(text) ? null : undefined;
  const from = parseWhen(text.slice(0, t.index) + t[1]! + text.slice(t.index + t[0].length), now);
  if (!from) return null;
  const h = /(새벽|아침|오전|오후|낮|점심|저녁|밤)?\s*(\d{1,2}|[가-힣]+?)\s*시\s*(반|\d{1,2}\s*분)?/.exec(t[2]!)!;
  const hour = num(h[2]!);
  const min = !h[3] ? 0 : h[3] === '반' ? 30 : Number(h[3].replace(/\D/g, ''));
  if (!Number.isFinite(hour) || hour > 24 || min > 59) return null;
  const k = kstParts(from.at);
  const pm = /(오후|저녁|밤|낮|점심)/.test(h[1] ?? '');
  // 오전·오후를 말하지 않은 끝 시각은 시작 뒤에 처음 오는 그 시각이다("오전 10시부터 2시" → 오후 2시)
  const hours = hour > 12 ? [hour] : h[1] ? [(hour % 12) + (pm ? 12 : 0), (hour % 12) + (pm ? 36 : 24)] : [0, 12, 24, 36].map((x) => (hour % 12) + x);
  const end = hours.map((x) => fromKst(k.y, k.m, k.d, x, min)).find((x) => x > from.at);
  return end ? { start: from.at, end, allDay: false } : null;
}

/** 저녁에 하는 일. "예매·준비"는 그 일을 하는 시각이 아니다 */
const EVENING_EVENT = /((?<!조조\s*)영화|뮤지컬|연극|콘서트|오페라|공연(?!장)|회식(?!비)|저녁\s*(?:약속|식사|모임))(?!.{0,6}(?:예매|티켓팅|티케팅|오픈|준비|연습|리허설))/;
const BARE_EVENING_HOUR = /(?<!(?:새벽|아침|오전|오후|낮|점심|저녁|밤)\s*)(?<![\d가-힣])(7|8|9|일곱|여덟|아홉)\s*시(?!간)/;
/** "내일 뮤지컬 7시 30분": 오전·오후를 말하지 않은 저녁 일정은 저녁으로 본다(D-89). 카드에 시각이 보인다 */
export function eveningHour(raw: string): string {
  const text = normalizeWhen(raw);
  return EVENING_EVENT.test(text) ? text.replace(BARE_EVENING_HOUR, '저녁 $&') : raw;
}

const WAKE = /(기상|깨워|일어나|모닝\s*콜)/;
const BARE_WAKE_HOUR = /(?<!(?:새벽|아침|오전|오후|낮|점심|저녁|밤)\s*)(?<![\d가-힣])(4|5|6|7|8|9|10|11|네|다섯|여섯|일곱|여덟|아홉|열|열한)\s*시(?!간)/;
/** "내일 6시 반 기상 알람": 오전·오후를 말하지 않은 깨우는 시각은 아침이다(D-91). 날을 말하지 않았으면 다음에 오는 그 시각 */
export function wakeHour(raw: string, now: Date): string {
  const text = normalizeWhen(raw);
  const m = WAKE.test(text) ? BARE_WAKE_HOUR.exec(text) : null;
  if (!m) return raw;
  const h = Number(m[1]) || ({ 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10, 열한: 11 } as Record<string, number>)[m[1]!]!;
  const at = kstParts(now).h;
  const evening = /오늘/.test(text) || !saysDay(text) ? at >= h && at < h + 12 : false;
  return text.replace(BARE_WAKE_HOUR, `${evening ? '오후' : '오전'} $&`);
}

export interface ParsedTime {
  at: Date;
  /** 사용자가 말한 시각 표현(근거 칩·확인 문구용) */
  phrase: string;
}

export function parseWhen(raw: string, now: Date): ParsedTime | null {
  const text = normalizeWhen(raw);
  // 앞당기는 말은 떼어 두고 기준 시각을 먼저 구한다
  const early = BEFORE.exec(text);
  if (early) {
    const mins = num(early[1]!) * (early[2] === '분' ? 1 : 60) + (early[3] && early[2] === '시간' ? 30 : 0);
    // "3시 30분 전에": 2시 30분인지 3시 30분인지 알 수 없다
    if (/\d\s*시\s*$/.test(text.slice(0, early.index)) && early[2] === '분' && mins > 20) return null;
    const base = parseWhen(text.slice(0, early.index) + text.slice(early.index + early[0].length).replace(/^에?/, ''), now);
    const at = base && new Date(base.at.getTime() - mins * 60_000);
    // 기준 시각 없이 "10분 전에"만 말했거나 이미 지난 시각이면 되묻는다
    if (!base || !at || at <= now) return null;
    return { at, phrase: `${base.phrase} ${early[0].trim()}` };
  }
  // 상대 시간: "한 시간 반 뒤", "1시간 30분 뒤"를 먼저 본다(뒤쪽 "30분 뒤"만 듣지 않게)
  const long = /(\d+|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*시간\s*(?:(반)|(\d{1,2})\s*분)\s*(뒤|후|있다가)/.exec(text);
  if (long) return { at: new Date(now.getTime() + (num(long[1]!) * 60 + (long[2] ? 30 : Number(long[3]))) * 60_000), phrase: long[0] };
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
  const dayWord = DAY_WORD.exec(text);
  if (dayWord) {
    const add = { 오늘: 0, 내일: 1, 낼: 1, 모레: 2, 글피: 3 }[dayWord[1] as '오늘'] ?? 0;
    const base = fromKst(y, m, d + add);
    ({ y, m, d } = kstParts(base));
    dayGiven = true;
  }
  // "12월 25일까지 … 12월 24일에 알려줘": 기한이 아닌 날을 먼저 본다
  const md = /(\d{1,2})\s*월\s*(\d{1,2})\s*일(?!\s*까지)/.exec(text) ?? /(\d{1,2})\s*월\s*(\d{1,2})\s*일/.exec(text);
  if (md) {
    m = Number(md[1]);
    d = Number(md[2]);
    // 해를 말했으면 그 해로 듣는다("내년 12월 31일"을 올해로 듣지 않는다)
    const year = /(20\d{2})\s*년|(?<![가-힣])(내년|올해)/.exec(text);
    if (year) y = year[1] ? Number(year[1]) : year[2] === '내년' ? y + 1 : y;
    else if (fromKst(y, m, d, 23, 59) < now) y += 1;
    dayGiven = true;
  }
  const dw = /((?:다다음|다음|이번)\s*주\s*)?([일월화수목금토])요일/.exec(text);
  // 다른 날짜 말이 없을 때만: 사흘 뒤 · 25일 · 크리스마스
  let other: RegExpExecArray | null = null;
  if (!dayWord && !md && !dw) {
    if (LUNAR_DAY.test(text)) return null;
    const later = DAYS_LATER.exec(text);
    const dom = later ? null : DAY_OF_MONTH.exec(text);
    const fixed = later || dom ? null : FIXED_DAY.exec(text);
    const monthEnd = later || dom || fixed ? null : MONTH_END.exec(text);
    other = later ?? dom ?? fixed ?? monthEnd;
    if (later) {
      const n = DAYS_KO[later[1]!] ?? (later[1] === '일주일' ? 7 : later[2] ? Number(later[2]) : num(later[3]!) * 7);
      ({ y, m, d } = kstParts(fromKst(y, m, d + n)));
    } else if (dom) {
      d = Number(dom[2]);
      if (d < 1 || d > 31) return null;
      // "다음 달 1일"은 다음 달, 그냥 "15일"인데 이미 지났으면 다음 달 15일
      if (dom[1] === '다음' || (!dom[1] && d < p.d)) m += 1;
      if (m > 12) {
        m = 1;
        y += 1;
      }
    } else if (fixed) {
      [m, d] = FIXED_MD[fixed[1]!.replace(/\s/g, '')]!;
      if (fromKst(y, m, d, 23, 59) < now) y += 1;
    } else if (monthEnd) {
      if (monthEnd[1] === '다음') ({ y, m } = kstParts(fromKst(y, m + 1, 1)));
      d = daysIn(y, m);
    }
    if (other) dayGiven = true;
    else if (LOOSE_DAY.test(text)) return null;
  }
  const dayPhrase = dayWord?.[0] ?? md?.[0] ?? dw?.[0] ?? other?.[0].trim();
  // "지난주 금요일"을 다가오는 금요일로 듣지 않는다
  if (dw && !md && /(지난|저번)\s*(주\s*)?$/.test(text.slice(0, dw.index))) return null;
  if (dw && !md) {
    const target = DOW[dw[2]!]!;
    let diff = (target - p.dow + 7) % 7;
    // "다음 주 X요일" = 다음 주(월~일) 안의 X요일. 금요일에 "다음 주 월요일" 은 3일 뒤(10일 뒤 아님)
    const inWeek = ((target + 6) % 7) - ((p.dow + 6) % 7);
    if (/^다음/.test(dw[1] ?? '')) diff = inWeek + 7;
    if (/^다다음/.test(dw[1] ?? '')) diff = inWeek + 14;
    // "이번 주 월요일"이 이미 지났으면 다음 주로 넘기지 않는다(아래에서 지난 시각으로 되묻는다)
    if (/^이번/.test(dw[1] ?? '')) diff = inWeek;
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
    return { at: fixed, phrase: [dayPhrase, noonMid[1]].filter(Boolean).join(' ') };
  }

  const hm = /(새벽|아침|오전|오후|낮|점심|저녁|밤)?\s*(\d{1,2}|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|열한|열두)\s*시(?!간)(?:\s*(반|\d{1,2}\s*분))?/.exec(text);
  if (!hm) {
    if (!dayGiven) return null;
    // 날짜만 말하면 아침 9시. 이미 지났으면(오늘 10시에 "오늘") 지어내지 않고 되묻는다
    const at9 = fromKst(y, m, d, 9, 0);
    if (at9 <= now) return null;
    return { at: at9, phrase: `${(dayPhrase ?? '').trim()} 9시` };
  }
  let h = num(hm[2]!);
  if (!Number.isFinite(h) || h > 24) return null;
  const minPart = hm[3];
  const min = !minPart ? 0 : minPart === '반' ? 30 : Number(minPart.replace(/\D/g, ''));
  if (min > 59) return null;
  const mer = hm[1];
  if (mer === '저녁' || mer === '밤') {
    // "밤 12시" 는 그날이 끝나는 자정, "밤 1시"는 그 뒤(다음 날 새벽 1시)다
    h = h === 12 ? 24 : mer === '밤' && h <= 4 ? h + 24 : h < 12 ? h + 12 : h;
  } else if (mer === '오후' || ((mer === '낮' || mer === '점심') && h <= 6)) {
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
    const pm = h > 0 && h < 12 && !mer ? fromKst(y, m, d, h + 12, min) : null;
    at = pm && pm > now ? pm : fromKst(y, m, d + 1, h, min);
  } else if (at <= now && !mer && h > 0 && h < 12 && dayWord?.[1] === '오늘' && d === p.d) {
    // 낮에 말한 "오늘 7시 30분"은 지나간 오전이 아니라 저녁이다(D-89). 오전이라고 했으면 바꾸지 않는다
    at = fromKst(y, m, d, h + 12, min);
  }
  if (at <= now) return null;
  return { at, phrase: [dayPhrase, hm[0].trim()].filter(Boolean).join(' ') };
}
