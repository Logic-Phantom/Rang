// 말이 끝났는지 정하기(D-89). 조용한 시간만 재면 생각하느라 잠깐 쉰 것도 끝으로 본다 → 들은 말의 끝을 보고 기다릴 시간을 바꾼다.
// 위젯 앱(android/…/Pause.kt)과 같은 규칙이고 tests/fixtures/pause.ko.json 을 양쪽 시험이 함께 쓴다.

/** done: 부탁·물음이 끝남, open: 이어질 말이 남음("오늘 7시에"), maybe: 알 수 없음("뮤지컬") */
export type SaidState = 'done' | 'maybe' | 'open';

export const QUIET_MS: Record<SaidState, number> = { done: 1200, maybe: 2200, open: 3500 };
/** 아직 확정되지 않은 말은 받아쓰기가 늦게 따라오므로 적어도 이만큼 */
const UNSETTLED_MS = 1800;

const DONE =
  /(?:[?？!]|줘요?|주세요|줄래요?|줄까요?|해봐요?|봐요?|추가해|등록해|취소해|삭제해|예약해|정리해|검색해|실행해|설명해|시작해|열어|켜|꺼|틀어|멈춰|그만|됐어|할래|하자|승인|거절|취소|뭐야|뭐지|뭐해|언제야|어디야|누구야|얼마야|어때요?|있어요?|없어요?|있나요?|없나요?|인가요|할까요?|될까요?|돼요?|습니까|합니다|입니다|이에요|예요|고마워요?|안녕|(?:대화|얘기|이야기)\s*끝|여기까지)[\s.!~?？]*$/;
/** 조사·잇는 말·때·군말로 멈춤 */
const OPEN =
  /(?:(?:^|\s)(?:그|저|어|음|아|이|그게|저기|그러니까|그리고|그래서|근데|그런데|또|하고|이번|다음|지난|오늘|내일|모레|글피|어제|오전|오후|새벽|아침|점심|저녁|밤|[일월화수목금토]요일|이번\s*주|다음\s*주|이번\s*달|다음\s*달)|(?:\d{1,2}|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|열한|열두)\s*(?:월|일|시|분)(?:\s*반)?|[가-힣\d](?:에|에서|에게|한테|까지|부터|으로|을|를|은|는|이랑|랑|하고|이고|인데|는데|은데|니까|해서|아서|어서|되어|려고|려면|으면|하면|되면|면서|거든|라고|다고)),?[\s.~]*$/;
/** "몇 시에 깨워 드릴까요?"에 "7시 반"처럼 시각만 답한 것일 수 있다 */
const ONLY_TIME = /^(?:(?:새벽|아침|오전|오후|낮|저녁|밤)\s*)?(?:\d{1,2}|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|열한|열두)\s*시(?:\s*(?:반|\d{1,2}\s*분))?(?:에)?[\s.~]*$/;

export function saidState(text: string): SaidState {
  const t = text.trim();
  if (DONE.test(t)) return 'done';
  return OPEN.test(t) && !ONLY_TIME.test(t) ? 'open' : 'maybe';
}

/** 이 말을 들은 뒤 얼마나 조용하면 끝난 것으로 볼까 */
export const quietAfter = (text: string, settled: boolean) => Math.max(QUIET_MS[saidState(text)], settled ? 0 : UNSETTLED_MS);

/** 앞에 들은 말에 뒤에 들은 말을 잇는다. 안드로이드는 앞말을 통째로 다시 담아 보내기도 한다 */
export function continueSaid(before: string, more: string): string {
  const [a, b] = [before.trim(), more.trim()];
  if (!a || !b) return a || b;
  return b.startsWith(a) ? b : `${a} ${b}`;
}
