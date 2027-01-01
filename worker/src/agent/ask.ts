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
  const live = dest !== 'gemini' && needsLive(question) ? [LIVE_NOTE] : [];
  return [`지금 시각: ${fmtKst(now)} (한국)`, ...live, ...(open.length ? ['앞 대화(참고만):', ...open.map((t) => `${t.role === 'user' ? '사용자' : '랭'}: ${t.text}`)] : []), `질문: ${question}`].join('\n');
}

// ---------------- 밖에 물어볼 질문인가 ----------------
const SMALL_TALK = /^(랭아?[\s,]*)?(안녕(하세요|히)?(\s*랭(아)?)?|하이|헬로|고마워(요)?|고맙(습니다|다)?|감사(합니다|해요?)?|땡큐|잘\s*자|굿\s*(모닝|나잇)|좋은\s*(아침|밤|하루)|수고(했어|해)?|응|네|넵|예|아니(야|요)?|됐어|괜찮아|알겠어|알았어|오케이|ok|그래|취소|몰라|[ㅋㅎㅠㅜ]+)[\s!.~?ㅋㅎㅠㅜ]*$/i;
const QUESTION =
  /[?？]|뭐|뭘|무엇|무슨|언제|어디|누가|누구|왜|어떻게|어떡|어케|어때|얼마|몇|어느|어떤|며칠|알려|설명|추천|비교|정리해|요약|번역|계산|골라|써\s*줘|만들어\s*줘|가르쳐|말해\s*줘|찾아|궁금|차이|방법|(까|나요|가요|은가|는지|인지|냐|지요|이야|거야)\s*[.!~]*$/;
/** 랭이 가진 자료·도구로 답하는 주제. 밖에 묻지 않고 도구가 있는 쪽으로 보낸다 */
const RANG_DATA = /(고정비|카드\s*값|계좌|평단|보유|수익률|손익|기억|일정|알림|HQ|브리핑|청약|자동화|워크플로|workflow|루틴|작업함|할\s*일|승인|변화\s*(감지|기록)|SOX|포트폴리오|블로그|깃허브|github|저장소|레포|repo|보관함|내\s*(목표|프로젝트))/i;

/** "등촌역 주변 문 연 가게 체크해 봐", "환율 확인해줘": 찾아보라는 부탁도 밖에 물을 말이다(D-96). 무엇을 볼지 말했을 때만 */
const LOOK_UP = /\S{2,}.*(?:체크|확인|조회|검색|조사|알아|살펴|훑어|찾아)\s*(?:좀\s*)?(?:해|하고)?\s*(?:봐|보고|줘|주세요|줄래|보자|볼래)/;
const PLACES = '(?:가게|식당|음식점|맛집|카페|커피숍|빵집|술집|병원|의원|약국|마트|편의점|백화점|시장|미용실|헬스장|은행|우체국|주유소|주차장|도서관|영화관|매장|상점|곳|데)';
/** 답이 그때그때 달라져서 지금 찾아봐야 하는 말. 못 찾으면 작은 모델이 지어내게 하지 않는다(D-96) */
const LIVE = new RegExp(
  [
    `(?:문\\s*(?:을\\s*)?(?:연|여는|열린|열었|여나|열어|닫)|영업|휴무|(?:오늘|지금|현재|이\\s*시간|주말|새벽|공휴일).{0,12}(?:하는|여는|열린)).{0,20}${PLACES}`,
    `${PLACES}.{0,20}(?:문\\s*(?:을\\s*)?(?:연|여는|열|닫)|영업|휴무)`,
    '(?:오늘|지금|현재)\\s*.{0,20}(?:문\\s*(?:을\\s*)?열(?:었|어)|영업\\s*(?:해|하|중))',
    '실시간|환율|(?:기름|휘발유|금|비트코인|코인)\\s*(?:값|시세|가격)|경기\\s*(?:결과|일정|스코어)|(?:오늘|어제|지금|방금).{0,15}(?:이겼|졌|몇\\s*대\\s*몇|뉴스|속보)|(?:\\d호선|지하철|버스|도로|기차|비행기|항공편).{0,12}(?:지연|막혀|막히|운행|사고|결항)|(?:재고|예매|상영).{0,12}(?:있|시간|남|가능)',
  ].join('|'),
);
const LIVE_NOTE = '이 질문은 지금 정보가 필요하다. 아는 것으로 답하지 말고 웹에서 찾아 확인한다. 장소라면 이름·위치·오늘 영업 시간을 적는다. 여러 페이지를 보고, 공휴일·임시 휴무로 다를 수 있는 것과 확인하지 못한 것은 그렇다고 적는다.';
export const needsLive = (text: string) => LIVE.test(text) && !RANG_DATA.test(text);
export const isQuestion = (text: string) => QUESTION.test(text);
export const isSmallTalk = (text: string) => SMALL_TALK.test(text.trim());

/** Claude 에게 물어볼 말인가. 방금 Claude 와 이어지던 대화("아니 도착이 2시 20분이야")면 질문 꼴이 아니어도 된다 */
export function askable(text: string, recent: Turn[]): boolean {
  if (text.trim().length < 3 || isSmallTalk(text) || RANG_DATA.test(text)) return false;
  return QUESTION.test(text) || LOOK_UP.test(text) || needsLive(text) || inOpenTalk(recent);
}

/** 바로 앞 답이 밖에서 온 답(또는 길 찾기 되묻기)이었나 */
export function inOpenTalk(recent: Turn[]): boolean {
  const last = recent.filter((t) => t.role === 'rang').at(-1);
  return !!last && ['claude', 'general', 'route_ask'].includes(last.intent ?? '');
}

// ---------------- 기억으로 먼저 답하기 ----------------
// 낱말이 겹친다고 기억이 답은 아니다(D-91). 물어본 대상이 기억에 모두 있고, 물은 것(언제·얼마·어디 …)에 맞는 내용이 기억에 있어야 한다.
// 하나라도 아니면 밖(Claude → Gemini)에 묻는다.
/** 하는 법·이유·평가·바깥 사실을 묻는 말은 기억에 낱말이 있어도 기억이 답이 아니다 */
const NOT_MEMORY =
  /(어떻게|어케|어떡|방법|왜|이유|추천|비교|차이|뜻|의미|검색|최신|뉴스|가격|요금|리뷰|얼마(야|예요|에)|나왔|출시|파는|사는\s*게|살까|클로드|claude|맛있|좋을까|괜찮을까|유명|인기|효과|효능|성분|칼로리|원인|증상|종류|역사|유래|원리|최초|처음|세계|발명|발견|만들었|만들어|생겼|(?:뭐가|어떤\s*게|뭘|어느\s*게)\s*(?:제일\s*|더\s*)?(?:좋|나[아은]))/i;
const FACT_ASK = /(누가|누구|언제|며칠|몇|얼마나\s*자주|얼마|어디|뭐|무엇|무슨|어느|주기|담당|차례|였지|더라|하기로|\?)/;
const FILLER = /^(누가|누구|언제|며칠|몇|얼마|얼마나|자주|어디|뭐|뭐야|뭐지|뭐였|무엇|무슨|어느|어떤|우리|주기|담당|차례|오늘|내일|이번|다음|마다|매번|원래|보통|이름|우리집|집에서|하기|하기로|했더|했지|이지|인지|있어|있지)/;
/** 하는 말("해야 해", "버려", "좋아하지")은 기억에 그대로 없어도 된다. 여기 없는 말("입학했어", "나빠")은 기억에도 있어야 한다 */
const LIGHT =
  /^(?:안|못)?(?:(?:해|하|했|할)(?:$|[야요지는니나더도기]|려)[가-힣]*|버려[가-힣]*|버리[가-힣]*|돌[려리][가-힣]*|바[꿔꾸][가-힣]*|갈아[가-힣]*|있[가-힣]*|없[가-힣]*|뒀[가-힣]*|둬|놨[가-힣]*|넣[가-힣]*|됐[가-힣]*|돼[가-힣]*|되[가-힣]*|좋아[가-힣]*|싫어[가-힣]*|먹[가-힣]*|마[셔시][가-힣]*|만나[가-힣]*|시작[가-힣]*|끝나[가-힣]*|였[가-힣]*|이였[가-힣]*|이었[가-힣]*|이더라|더라)$/;
/** 이런 낱말만 겹치는 것은 우연이다 */
const TOO_COMMON = /^([월화수목금토일]요일|아침|점심|저녁|주말|평일|월간|주간|매일|남편|아내|정도|필요|사람|시간|이름|생각)$/;
/** 나에 대해 물은 말 */
const ABOUT_ME = /(?<![가-힣])(?:나|난|내|내가|나는|나한테|저|제|제가|저는|우리)(?=\s|집|팀|회사)/;
const NUMBER = /\d|하나|둘|셋|넷|한\s|두\s|세\s|네\s|다섯|여섯|일곱|여덟|아홉|열\s/;
/** 물은 것이 기억에 들어 있나 */
const ANSWERS: { asks: RegExp; has: RegExp }[] = [
  { asks: /(언제|며칠|주기|얼마나\s*자주|무슨\s*요일|몇\s*(?:시|월|일|번|주))/, has: /\d|[월화수목금토일]요일|(?:^|\s)[월화수목금토일](?=[\s,·]|$)|매일|매주|매월|매달|매년|격주|주말|평일|새벽|아침|오전|오후|점심|저녁|밤|오늘|내일|초|말일|마다/ },
  { asks: /(얼마|몇(?!\s*(?:시|월|일|번|주)))/, has: NUMBER },
  { asks: /어디/, has: /에|역|동|층|호|집|방|서랍|장|옆|앞|뒤|안|위|아래|구|로|길|점|칸/ },
];

/** "내가 좋아하는 음식 뭐야", "내가 뭐 싫어한다고 했지": 음식이라고 적어 두지 않았어도 좋아한다·못 먹는다고 적은 기억이 답이다 */
const TASTES: [RegExp, RegExp][] = [
  [/좋아하(?:는|지|더라)|좋아한다고/, /(좋아|즐겨|최애|단골)/],
  [/싫어하(?:는|지|더라)|싫어한다고|못\s*먹는|안\s*먹는/, /(싫어|(?:안|못)\s*(?:먹|마[셔시])|알레르기)/],
];

/** 물은 말에서 답을 가리는 낱말. "몇 호선이야"의 "호선"처럼 물은 것도 넣는다 */
function subjectOf(text: string): { must: string[]; what: boolean } {
  const terms = queryTerms(text);
  const must = terms
    .map((t, i) => (i === terms.length - 1 ? t.replace(/(?<=[가-힣]{2})(?:이야|이에요|예요|이지|인가|인데|이더라|이었지|였지|였더라|이었더라|야)$/, '').replace(/(?<=[가-힣]{2})(?:했|하|한|할|해)[가-힣]*$/, '') : t))
    .filter((t) => t && !FILLER.test(t) && !LIGHT.test(t) && !/^(?:내|제|우리|나한테|저한테|누굴|뭘)$/.test(t));
  // "몇 호선", "무슨 역", "몇 살": 물은 것이 한 글자면 따로 본다. 단위로만 쓰는 말은 숫자가 있는지로 본다(ANSWERS)
  const one = /(?:몇|무슨|어느)\s*([가-힣])(?:이야|야|이에요|예요|이지|이더라|이었지|였지|인지)?[\s?.!~]*$/.exec(text)?.[1];
  if (one && !/[시일월번날개회주거것게명]/.test(one)) must.push(one);
  // "우리 집 …"에 회사 이야기로 답하지 않는다
  if (/(?<![가-힣])집(?=\s|[은이에])/.test(text)) must.push('집');
  return { must, what: /(?:뭐|무엇|뭔가)(?:야|지|예요|에요|인가요|죠|요)?[\s?.!~]*$/.test(text.trim()) };
}

/** "우리 팀장은 김철수야" → "우리 팀장". "나 땅콩 알레르기 있어"처럼 무엇이라고 말한 것이 아니면 null */
function topicOf(memory: string): string | null {
  // "집안일 분담(남편): 화장실 청소 주 1회, …"처럼 제목 뒤에 여럿을 적은 것은 적힌 것 모두가 대상이다
  if (/[:：].{12,}$/.test(memory)) return normalizeMemory(memory);
  const m = /^(.{1,30}?)(?:은|는|이|가|:|：|=)\s+(.+)$/.exec(memory.trim());
  return m && !/^(?:있|없|심|좋|싫|많|적)/.test(m[2]!) ? normalizeMemory(m[1]!) : null;
}

/** 기억만으로 답할 수 있으면 그 기억들, 아니면 빈 배열 */
export async function memoryAnswer(db: Db, now: Date, text: string): Promise<string[]> {
  if (NOT_MEMORY.test(text) || !FACT_ASK.test(text)) return [];
  const taste = TASTES.find(([asks]) => asks.test(text));
  if (taste && ABOUT_ME.test(text)) {
    const own = (await searchMemories(db, now, { limit: 500 })).filter((m) => taste[1].test(m.text) && !/^(?:우리\s*)?(?:엄마|아빠|아내|남편|아이|딸|아들|친구|동생|형|누나|언니|오빠|팀장|[가-힣]{2,4}(?:씨|님))(?:은|는|이|가|도|랑|의|한테)?(?:\s|$)/.test(m.text)).slice(0, 3);
    if (own.length) {
      await touchMemories(db, now, own.map((m) => m.id));
      return own.map((m) => m.text);
    }
  }
  const { must, what } = subjectOf(text);
  if (!must.some((t) => !TOO_COMMON.test(t))) return [];
  const mine = ABOUT_ME.test(text);
  const need = ANSWERS.filter((a) => a.asks.test(text));
  const has = (words: string[], t: string) => words.some((w) => t.length === 1 ? new RegExp(`${t}(?:은|는|이|가|을|를|에|도|에서)?$`).test(w) : w.startsWith(t) || (t.length >= 3 && w.includes(t)));
  const hits = (await searchMemories(db, now, { q: must.join(' '), limit: 8 })).filter((m) => {
    if (!must.every((t) => has(normalizeMemory(m.text).split(' '), t))) return false;
    // "등촌역 어디야?"에 "우리 집은 등촌역이야"는 답이 아니다: 나에 대해 물은 것이 아니면 기억이 말하는 대상이어야 한다
    const topic = topicOf(m.text);
    if (!mine && (what || topic) && !must.some((t) => has((topic ?? '').split(' '), t))) return false;
    // 물은 낱말을 뺀 나머지에 답이 있어야 한다
    const rest = must.reduce((r, t) => r.replace(t, ' '), m.text);
    return need.every((a) => a.has.test(rest));
  });
  if (!hits.length) return [];
  const top = hits.slice(0, 3);
  await touchMemories(db, now, top.map((m) => m.id));
  return top.map((m) => m.text);
}

const MY_FACT = '(?:생일|혈액형|몸무게|신발\\s*사이즈|옷\\s*사이즈|사이즈|와이파이|비번|비밀번호|주소|전화번호|차\\s*번호|나이|취향|알레르기|기념일)';
const ONLY_ME = new RegExp(`(?<![가-힣])(?:내가|제가|나|내|제|우리\\s*집?)\\s.{0,30}(?:였지|였더라|이더라|더라|했지|했더라|다고\\s*했(?:지|어|더라)|뒀지|뒀더라|놨지|놨더라)[\\s?.!~]*$|(?<![가-힣])내가\\s*(?:좋아하는|싫어하는|못\\s*먹는|자주\\s*(?:가는|먹는))\\s.{0,12}(?:뭐|누구|어디)|(?<![가-힣])(?:(?:내|제|우리\\s*집?)\\s*|^(?:회사|집)\\s*)${MY_FACT}(?:\\s*${MY_FACT})?(?:이|가|은|는)?\\s*(?:뭐|언제|몇|얼마|어디|며칠)`);
/** "내 혈액형 뭐야", "내가 뭐 싫어한다고 했지": 나만 아는 것이라 기억에 없으면 밖의 AI 도 모른다. 물어 봐야 지어낸다 */
export const onlyIKnow = (text: string) => ONLY_ME.test(text) && !NOT_MEMORY.test(text);
