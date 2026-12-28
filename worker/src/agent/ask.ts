// 질문에 답하는 순서(DECISIONS D-76): ① 랭이 기억한 것 → ② Claude(PC, 꺼져 있으면 클라우드) → ③ 예비 AI.
// 여기에는 순서를 정하는 규칙과 "앞 대화"를 모으는 일만 둔다. 규칙만 쓰고 AI 는 부르지 않는다.
import { all, type Db } from '../lib/db';
import { fmtKst } from '../lib/time';
import { normalizeMemory, queryTerms } from '../memory/memory2';
import { egress, type Destination } from '../privacy/policy';
import { searchMemories, touchMemories } from './repo';

// ---------------- 앞 대화 ----------------
export interface Turn {
  role: 'user' | 'rang';
  text: string;
  intent: string | null;
}
/** 이보다 오래된 말은 이어지는 대화로 보지 않는다 */
export const CONTEXT_MS = 10 * 60_000;
const CONTEXT_TURNS = 6;
const TURN_MAX = 400;
/** 밖에 보여도 되는 랭의 답: 밖에서 온 답뿐이다. 도구 답(보유·고정비·기억 등)은 넣지 않는다 */
const OPEN_ANSWERS = new Set(['claude', 'general', 'llm', 'route', 'route_ask', 'clarify']);
const OPEN_QUESTIONS = new Set(['claude', 'route']);

/** 최근 10분 안의 말(오래된 것부터) */
export async function recentTurns(db: Db, now: Date): Promise<Turn[]> {
  const rows = await all<Turn>(db, `SELECT role, text, intent FROM conversation_turns WHERE created_at >= ? AND created_at <= ? ORDER BY id DESC LIMIT ?`, new Date(now.getTime() - CONTEXT_MS).toISOString(), now.toISOString(), CONTEXT_TURNS + 2);
  return rows.reverse();
}

/** 목적지에 보내도 되는 앞 대화만. 한 줄씩 개인정보 정책을 통과해야 한다 */
export function openTurns(turns: Turn[], dest: Destination): Turn[] {
  return turns
    .filter((t) => (t.role === 'rang' ? OPEN_ANSWERS.has(t.intent ?? '') : t.intent === null || OPEN_QUESTIONS.has(t.intent)))
    .flatMap((t) => {
      const e = egress(dest, t.text.slice(0, TURN_MAX));
      return e.allowed ? [{ ...t, text: e.text.replace(/\s+/g, ' ').trim() }] : [];
    })
    .slice(-CONTEXT_TURNS);
}

/** 지금 묻는 말은 이미 기록돼 있다 → 마지막 사용자 말 앞까지가 앞 대화 */
export function before(turns: Turn[]): Turn[] {
  const i = turns.map((t) => t.role).lastIndexOf('user');
  return i < 0 ? turns : turns.slice(0, i);
}

/** Claude 에게 보낼 글: 지금 시각 + 앞 대화 + 질문. 질문은 늘 맨 끝 */
export function withContext(now: Date, turns: Turn[], dest: Destination, question: string): string {
  const open = openTurns(before(turns), dest);
  return [`지금 시각: ${fmtKst(now)} (한국)`, ...(open.length ? ['앞 대화(참고만):', ...open.map((t) => `${t.role === 'user' ? '사용자' : '랭'}: ${t.text}`)] : []), `질문: ${question}`].join('\n');
}

// ---------------- 밖에 물어볼 질문인가 ----------------
const SMALL_TALK = /^(랭아?[\s,]*)?(안녕(하세요|히)?|하이|헬로|고마워(요)?|고맙(습니다|다)?|감사(합니다|해요?)?|땡큐|잘\s*자|굿\s*(모닝|나잇)|좋은\s*(아침|밤|하루)|수고(했어|해)?|응|네|넵|예|아니(야|요)?|됐어|괜찮아|알겠어|알았어|오케이|ok|그래|취소|몰라|[ㅋㅎㅠㅜ]+)[\s!.~?ㅋㅎㅠㅜ]*$/i;
const QUESTION =
  /[?？]|뭐|뭘|무엇|무슨|언제|어디|누가|누구|왜|어떻게|어떡|어케|어때|얼마|몇|어느|어떤|며칠|알려|설명|추천|비교|정리해|요약|번역|계산|골라|써\s*줘|만들어\s*줘|가르쳐|말해\s*줘|찾아|궁금|차이|방법|(까|나요|가요|은가|는지|인지|냐|지요|이야|거야)\s*[.!~]*$/;
/** 랭이 가진 자료·도구로 답하는 주제. 밖에 묻지 않고 도구가 있는 쪽으로 보낸다 */
const RANG_DATA = /(고정비|카드\s*값|계좌|평단|보유|수익률|손익|기억|일정|알림|HQ|브리핑|청약|자동화|워크플로|workflow|루틴|작업함|할\s*일|승인|변화\s*(감지|기록)|SOX|포트폴리오|블로그|깃허브|github|저장소|레포|repo|보관함|내\s*(목표|프로젝트))/i;

export const isQuestion = (text: string) => QUESTION.test(text);
export const isSmallTalk = (text: string) => SMALL_TALK.test(text.trim());

/** Claude 에게 물어볼 말인가. 방금 Claude 와 이어지던 대화("아니 도착이 2시 20분이야")면 질문 꼴이 아니어도 된다 */
export function askable(text: string, recent: Turn[]): boolean {
  if (text.trim().length < 3 || isSmallTalk(text) || RANG_DATA.test(text)) return false;
  return QUESTION.test(text) || inOpenTalk(recent);
}

/** 바로 앞 답이 밖에서 온 답(또는 길 찾기 되묻기)이었나 */
export function inOpenTalk(recent: Turn[]): boolean {
  const last = recent.filter((t) => t.role === 'rang').at(-1);
  return !!last && ['claude', 'general', 'route_ask'].includes(last.intent ?? '');
}

// ---------------- 기억으로 먼저 답하기 ----------------
/** 하는 법·이유·바깥 사실을 묻는 말은 기억에 낱말이 있어도 기억이 답이 아니다 */
const NOT_MEMORY = /(어떻게|어케|어떡|방법|왜|이유|추천|비교|차이|뜻|의미|검색|최신|뉴스|가격|리뷰|얼마(야|예요|에)|나왔|출시|파는|사는\s*게|살까|클로드|claude)/i;
const FACT_ASK = /(누가|누구|언제|며칠|몇|얼마나\s*자주|어디|뭐|무엇|무슨|어느|주기|담당|차례|였지|더라|하기로|\?)/;
const FILLER = /^(누가|누구|언제|며칠|몇|얼마|얼마나|자주|어디|뭐|뭐야|뭐지|뭐였|무엇|무슨|어느|어떤|우리|주기|담당|차례|오늘|내일|이번|다음|마다|매번|원래|보통|우리집|집에서|하기|하기로|했더|했지|이지|인지|있어|있지)/;
/** 마지막 낱말이 하는 말("해야 해", "버려", "좋아하지")이면 기억에 그대로 없어도 된다 */
const PREDICATE = /(해|해야|하지|하는|하나|했지|했더|버려|버리지|돌려|돌리지|바꿔|바꾸지|갈아|좋아|좋아하지|싫어|싫어하지|먹어|먹지|였|이야|야|지|더라|어|여)$/;

/** 이런 낱말만 겹치는 것은 우연이다 */
const TOO_COMMON = /^([월화수목금토일]요일|아침|점심|저녁|주말|평일|월간|주간|매일|남편|아내|정도|필요)$/;

/** 기억만으로 답할 수 있으면 그 기억들, 아니면 빈 배열. 물어본 대상이 기억에 모두 나와야 한다 */
export async function memoryAnswer(db: Db, now: Date, text: string): Promise<string[]> {
  if (NOT_MEMORY.test(text) || !FACT_ASK.test(text)) return [];
  const terms = queryTerms(text);
  const must = terms.filter((t, i) => !FILLER.test(t) && !(i === terms.length - 1 && terms.length > 1 && PREDICATE.test(t)));
  if (!must.some((t) => !TOO_COMMON.test(t))) return [];
  const hits = (await searchMemories(db, now, { q: must.join(' '), limit: 8 })).filter((m) => {
    const words = normalizeMemory(m.text).split(' ');
    return must.every((t) => words.some((w) => w.startsWith(t) || (t.length >= 3 && w.includes(t))));
  });
  if (!hits.length) return [];
  const top = hits.slice(0, 3);
  await touchMemories(db, now, top.map((m) => m.id));
  return top.map((m) => m.text);
}
