// R45-03 이어 말하기 해석(순수 함수). 앞 목록·초안을 가리키는 말만 잡는다 — 새 요청("내일 일정 알려줘")은 건드리지 않는다.
//  "두 번째 거 한 시간 뒤로" → 선택 2 + 60분 늦춤
//  "아니 목요일로"          → 날짜만 목요일로(앞서 바꾼 시각 유지)
//  "아니 5시로"            → 시각만 5시로(날짜 유지, D-85)
//  "한 시간 전에 알려줘"    → 최종 시각 기준 60분 전 알림
//  "아니, 하지 마"          → 미실행 초안 취소
const KO: Record<string, number> = { 한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10 };
const ORD: Record<string, number> = { 첫: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10 };

/** 시각에 쓰는 우리말 숫자(긴 것 먼저) */
export const HOUR: Record<string, number> = { 열한: 11, 열두: 12, ...KO };

export type Pick = number | 'last' | 'that';

export interface FollowUp {
  pick: Pick | null;
  cancel: boolean;
  /** 앞 초안을 고치는 말("아니 …") */
  correction: boolean;
  shiftMin: number | null;
  /** 날짜(+선택적으로 시각)를 바꾸는 표현: "목요일", "목요일 3시", "12월 24일" */
  dayText: string | null;
  /** dayText 에 시각이 들어 있는지 */
  dayHasTime: boolean;
  /** 날짜 없이 시각만 바꾸는 표현: "5시", "오후 3시 반" */
  timeText: string | null;
  remindBeforeMin: number | null;
  /** 끝만 바꾸는 표현: "8일까지로", "6시까지로" */
  untilText: string | null;
  /** 고른 일정을 캘린더에서 지우기("그 일정 취소해 줘"). 초안만 버리는 cancel 과 다르다 */
  remove: boolean;
}

function amount(n: string, unit: string): number | null {
  if (n === '반') return unit === '시간' ? 30 : null;
  const v = /^\d+$/.test(n) ? Number(n) : KO[n];
  if (!v) return null;
  return unit === '시간' ? v * 60 : v;
}

/** "더 뒤로"처럼 얼마나인지 말하지 않은 옮기기. 짐작하지 않고 되묻는다 */
export function vagueShift(raw: string): 'later' | 'earlier' | null {
  const m = /^(?:(?:그|이|저)\s*(?:거|것|일정|약속)\s*)?(?:(?:조금|좀)\s*)?(?:더\s*)?(?:조금\s*)?(뒤로|늦게|늦춰|앞으로|앞당겨|일찍)\s*(?:미뤄|옮겨|당겨|해)?\s*(?:줘|주세요|줄래)?(?:요)?[.!?~\s]*$/.exec(raw.trim());
  return m ? (/(뒤로|늦)/.test(m[1]!) ? 'later' : 'earlier') : null;
}

const N = '(\\d+|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|반)';

/** "한 시간 미뤄", "30분 앞당겨": 얼마나 옮기나(늦추면 +) */
export function shiftOf(t: string): { min: number; text: string; index: number } | null {
  const m = new RegExp(`(?:더\\s*)?${N}\\s*(시간|분)(\\s*반)?\\s*(?:정도|쯤|만)?\\s*(?:더\\s*)?(뒤로|후로|늦게|늦춰|미뤄|앞으로|앞당겨|당겨|일찍|빨리|전으로)`).exec(t);
  const v = m && amount(m[1]!, m[2]!);
  if (!m || !v) return null;
  const min = v + (m[3] && m[2] === '시간' ? 30 : 0);
  return { min: /(앞으로|앞당겨|당겨|일찍|빨리|전으로)/.test(m[4]!) ? -min : min, text: m[0], index: m.index };
}

export function parseFollowUp(raw: string): FollowUp | null {
  const t = raw.trim().replace(/[.!?~]+$/, '');
  if (!t || t.length > 40) return null;
  const f: FollowUp = { pick: null, cancel: false, correction: /^(아니|아냐|아니야|아니요|아뇨)[,\s]/.test(t + ' '), shiftMin: null, dayText: null, dayHasTime: false, timeText: null, remindBeforeMin: null, untilText: null, remove: false };

  const ord = /(첫|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*번\s*째|(\d{1,2})\s*번(?!\s*째)(\s*(거|것|일정|꺼))?/.exec(t);
  if (ord) f.pick = ord[1] ? ORD[ord[1]]! : Number(ord[2]);
  else if (/마지막\s*(거|것|일정|꺼)?/.test(t)) f.pick = 'last';
  else if (/(그|이|저)\s*(거|것|일정|약속|꺼)(?=\s|$|을|를|은|는|도)/.test(t)) f.pick = 'that';

  if (/^(아니[,\s]*)?(하지\s*마|취소(해|해\s*줘|할게)?|그만(해|둬)?|됐어|안\s*해도\s*돼|바꾸지\s*마|없던\s*걸로)(요|세요)?$/.test(t)) f.cancel = true;

  // "그 일정 취소해 줘"·"두 번째 거 지워줘". "그거 지워줘"는 무엇인지 넓어서 받지 않는다
  const del = /(?:(?:그|이|저)\s*(?:일정|약속)|번\s*째\s*(?:거|것|꺼|일정|약속))(?:을|를)?\s*(?:취소|삭제|지워|지우)(?:해|하고)?\s*(?:줘|주세요|줄래)?(?:요)?$/.exec(t);
  if (del) f.remove = true;

  const rem = new RegExp(`${N}\\s*(시간|분)\\s*전에\\s*(알려|알림|깨워)`).exec(t);
  if (rem) f.remindBeforeMin = amount(rem[1]!, rem[2]!);

  const sh = shiftOf(t);
  if (sh) f.shiftMin = sh.min;

  // 날짜 바꾸기: "…로/으로" 로 끝나는 날짜 표현(뒤에 옮겨·바꿔·해 줘가 붙을 수 있다)
  // "아니 4시에", "아니 목요일이야"처럼 고쳐 말할 때는 "로"가 아니어도 받는다
  const to = f.correction ? '\\s*(?:으로|로|에|이야|야|요)?(?=\\s*$|\\s+\\S+\\s*(?:줘|주세요)$)' : '\\s*(?:으로|로)(?=\\s|$)';
  const DATE = '(?:(?:다음\\s*주\\s*)?[일월화수목금토]요일|오늘|내일|모레|(?:\\d{1,2}\\s*월\\s*)?\\d{1,2}\\s*일)';
  const until = new RegExp(`(${DATE}|(?:(?:오전|오후|저녁|밤)\\s*)?\\d{1,2}\\s*시(?:\\s*(?:반|\\d{1,2}\\s*분))?)\\s*까지(?:로|야|만)?(?=\\s|$)`).exec(t);
  if (until) f.untilText = until[1]!.trim();
  const day = until ? null : new RegExp(`(${DATE})(\\s*(?:(?:오전|오후|저녁|아침|밤)\\s*)?\\d{1,2}\\s*시(?:\\s*(?:반|\\d{1,2}\\s*분))?)?${to}`).exec(t);
  if (day) {
    f.dayText = (day[1]! + (day[2] ?? '')).trim();
    f.dayHasTime = Boolean(day[2]);
  }
  const tm = day || until ? null : new RegExp(`(?:(?:새벽|아침|오전|오후|낮|저녁|밤)\\s*)?(?:\\d{1,2}|${Object.keys(HOUR).join('|')})\\s*시(?:\\s*(?:반|\\d{1,2}\\s*분))?(?=${to})`).exec(t);
  if (tm) f.timeText = tm[0].trim();

  // 이어 말하기에 쓰는 말을 걷어 내고도 다른 내용어(“치과 일정”)가 남으면 새 요청이다
  const rest = t
    .replace(ord?.[0] ?? '\u0000', ' ')
    .replace(del ? /(취소|삭제|지워|지우)[^]*$/ : '\u0000', ' ')
    .replace(rem?.[0] ?? '\u0000', ' ')
    .replace(sh?.text ?? '\u0000', ' ')
    .replace(until?.[0] ?? day?.[0] ?? tm?.[0] ?? '\u0000', ' ')
    .replace(/^(아니|아냐|아니야|아니요|아뇨)[,\s]*/, ' ')
    .replace(/(마지막|그|이|저)?\s*(거|것|꺼|일정|약속)(을|를|은|는|도)?(?=\s|$)/g, ' ')
    .replace(/(옮겨|바꿔|변경해|미뤄|당겨|해|줘|주세요|줄래|요|좀|으로|로|그럼|그냥|다시|하지\s*마|취소|그만|됐어)/g, ' ')
    .replace(/[\s,.]+/g, '')
    .replace(/^(?:에|이야|야|요)$/, '');
  if (rest.length >= 2 && !f.cancel) return null;

  const acts = f.cancel || f.remove || f.shiftMin !== null || f.dayText !== null || f.timeText !== null || f.untilText !== null || f.remindBeforeMin !== null;
  // 아무것도 바꾸지 않는 "두 번째 거"도 선택으로 받는다(다음 말을 기다림)
  if (!acts && f.pick === null) return null;
  // 대상만 있고 동작이 다른 요청("그거 지워줘")이면 여기서 다루지 않는다
  if (!acts && f.pick !== null && !/^\s*(첫|두|세|네|다섯|\d|마지막|그|이|저)[^]*?(거|것|일정|꺼|째)\s*(요)?$/.test(t)) return null;
  return f;
}
