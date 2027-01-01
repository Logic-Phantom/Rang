// 규칙 기반 의도 파서. 자주 쓰는 요청은 LLM 없이 바로 처리한다(비용 0, 가장 빠름, LLM 한도가 끝나도 동작).
import { parseModeKo } from '../personal/modes';
import { blockedReason } from './policy';
import { lacksHour, normalizeDayWords, parseWhen, saysDay, stripSpan, wakeHour } from './timeparse';
import { ROUTINE_RE } from '../routines/schedule';
import { reminderMessage, stripWhen } from './tools/registry';
import { reportPeriodKo } from './tools/report';
import { wantsChrome } from '../claude/jobs';
import { agentIntent } from './intents3';
import { lifeIntent } from './intentsLife';
import { parseRoute } from './route';
import { shiftOf } from '../dialog/followup';
import { everydayReply, type Reply } from './everyday';
import { isProgram, knownApp, looksLikeApp, parseAddress, parseFileFind, parseMap, parseOpenApp, parseScreen, parseSiteSearch, saysSite, siteOf, webPlace } from '../../../shared/openApp';
import { approvalTarget } from '../../../shared/voice';
import { topicJosa } from '../../../shared/life';

export type ToolParsed = { kind: 'tool'; tool: string; args: Record<string, unknown>; intent: string };
export type Parsed =
  | ToolParsed
  | { kind: 'blocked'; reason: string; intent: 'blocked' }
  /** 랭 4.1: 대상·시각이 모호하면 지어내지 않고 되묻는다 */
  | { kind: 'clarify'; question: string; intent: string }
  /** 자료도 AI 도 필요 없는 답(지금 시각, 부르기만 한 말, 할 수 없는 기기 조작) */
  | Reply
  /** 랭 4.1: "A 하고 B 해 줘" 처럼 서로 다른 일 두세 개(각각 기존 규칙으로 해석됨) */
  /** ask: 뒤 조각은 대상이 모호해 실행하지 않고 되묻는 말(D-85) */
  | { kind: 'multi'; parts: ToolParsed[]; intent: 'multi'; ask?: string }
  | { kind: 'none' };

/** 자동화의 지금 문제, 게시 여부, 토큰 만료: 랭이 아니라 HQ 가 아는 것 */
const HQ_ASK = /((문제|이상|장애|오류|에러|실패)(가|이|는|은)?\s*(있는|난|생긴|한|된)\s*(프로젝트|자동화)|(프로젝트|자동화)\s*(중|에|에서)?\s*.{0,4}(문제|장애|오류|에러)\s*(있|난|생)|(게시|업로드)\s*(된|한|예약|확인|안\s*된)|토큰.{0,6}(만료|갱신)|만료.{0,6}토큰|(칩플리|chiply|자비스|jarvis|모닝\s*브리프|morningbrief)\s*(지금\s*)?상태(만|는|도)?\s*(좀\s*)?(알려|보여|어때|확인|봐|\?|$))/i;

/** 캘린더에 적어 두고 제목으로 묻는 것들 */
const EVENT_NOUN = '(?:회의(?!실|록)|미팅(?!룸)|면접|치과|병원|진료|검진|모임|회식|결혼식|세미나|워크숍|수업|발표|출장)';

/** 이미 잡아 둔 것을 알리는 말: "예약되어 있는데", "예매했어". "병원 예약 있어"의 예약은 이름이다 */
const BOOKED = '(?:이|가)?\\s*(?:예약|예매)(?:이|을|를)?\\s*(?:되|돼|했|됐|해)[가-힣]*(?:\\s*(?:있|놨|뒀|놓|두)[가-힣]*)?';
/** 시키는 말 없이 "내일 오후 3시에 치과"처럼 날·시각·이름만 말해도 일정으로 볼 이름 */
const STATED_NAMES = `(?:${EVENT_NOUN}|뮤지컬|연극|콘서트|오페라|공연|전시회?|영화|약속|식사|상담|예식|돌잔치|졸업식|입학식|송년회|신년회|동창회|필라테스|요가)`;
const STATED_NOUN = new RegExp(`${STATED_NAMES}$`);

const RULES: { intent: string; tool: string; re: RegExp; args?: (text: string) => Record<string, unknown> | null }[] = [
  // ---- 사용자에 대한 질문(D-29): 내 블로그·포트폴리오·저장소·프로젝트, 내가 만든/쓴 것 ----
  { intent: 'about_me', tool: 'about_me', re: /((?<![가-힣])(내|나의|제)\s*(기술\s*)?(블로그|포트폴리오|깃허브|github|저장소|레포|repo|사이드\s*프로젝트|프로젝트|앱|글|기술\s*스택|스택|드라이브|구글\s*드라이브|구글\s*문서|문서|자료|파일)|(내가|제가)\s*(만든|쓴|올린|작성한|개발한|만들었던)|나에\s*대해|나를\s*(얼마나|잘)\s*알|([A-Za-z][\w.-]{2,}|[가-힣]{3,})\s*(저장소|레포|repo))/i, args: (t) => ({ query: t }) },
  { intent: 'help', tool: 'help', re: /(뭐\s*할\s*수\s*있|할\s*수\s*있는\s*(거|것|일)|도움말|사용법|뭘\s*할\s*수|(?:뭐|뭘)\s*(?:를\s*)?할\s*줄\s*(?:알|아))/ },
  { intent: 'memory_recall', tool: 'memory_recall', re: /(내가\s*(전에|예전에)?.{0,20}(뭐라고|말했|기억)|기억\s*(나|해\s*둔|한\s*거)|뭐\s*기억)/ },
  // ---- Claude 맡기기(D-28): 결과 묻기 → 명시적으로 Claude 에게 → (아래 맨 끝) URL 없는 검색·조사 ----
  { intent: 'claude_result', tool: 'claude_result', re: /((클로드|claude).{0,12}(결과|찾은\s*(거|것)|어떻게\s*됐|끝났|다\s*했)|맡긴\s*(거|것|일).{0,8}(결과|어떻게|끝났))/i },
  { intent: 'claude', tool: 'claude_ask', re: /(클로드|claude)\s*(한테|에게|로|가|이)?.{0,60}(찾아|검색|알아봐|알아\s*봐|조사|물어|확인|읽어|정리|비교)/i, args: (t) => ({ prompt: t }) },
  // ---- Rang 2.0 ----
  // HQ 가 아는 것(지금 문제·게시·토큰). "자동화 …" 로 시작해도 랭이 저장한 자동화 목록이 아니다(D-85)
  { intent: 'hq', tool: 'hq_status', re: HQ_ASK },
  { intent: 'workflow_status', tool: 'workflow_status', re: /((돌린|돌려\s*준|실행한|재실행한|요청한)\s*(거|것|자동화)?.{0,10}(결과|상태|어떻게\s*됐|끝났|성공|실패)|워크플로\s*(상태|결과)|실행\s*(기록|이력|결과)|자동화\s*(결과|실행\s*결과))|(자동화|워크플로).{0,6}(상태|결과|어때|어떻게|현황)/ },
  { intent: 'changes', tool: 'changes_recent', re: /(무슨\s*일\s*(있었|생겼)|(새로|최근|요즘|그동안|그새)\s*(생긴|바뀐|변한|달라진)|변화\s*(있|감지|알려|뭐)|놓친\s*(거|것|알림)|중요한\s*(거|일|알림)\s*(있|생|뭐)|알림\s*온\s*거)/ },
  { intent: 'daily_plan', tool: 'daily_plan', re: /(할\s*일\s*(정리|뭐|알려|보여|있)|오늘\s*할\s*일|실행\s*계획|(오늘|하루)\s*계획|뭐부터\s*(해|할)|우선\s*순위|이번\s*주\s*(계획|할\s*일|확인할|챙길|뭐\s*있))/, args: (t) => ({ range: /이번\s*주/.test(t) ? 'week' : 'today' }) },
  { intent: 'routine_list', tool: 'routine_list', re: /(루틴|반복\s*알림).{0,6}(뭐|목록|보여|알려|있어|몇)/ },
  {
    intent: 'routine_manage',
    tool: 'routine_manage',
    re: /(루틴|반복\s*알림|알림|알람).{0,12}(멈춰|중지|일시\s*정지|꺼\s*줘|재개|다시\s*(켜|시작)|켜\s*줘|건너뛰|이번만\s*빼)/,
    args: (t) => ({ op: /(재개|다시\s*(켜|시작)|켜\s*줘)/.test(t) ? 'resume' : /(건너뛰|이번만\s*빼|다음\s*번)/.test(t) ? 'skip' : 'pause', query: t }),
  },
  { intent: 'routine_delete', tool: 'routine_delete', re: /(루틴|반복\s*알림).{0,12}(삭제|지워|없애)/, args: (t) => ({ query: t }) },
  {
    intent: 'calendar',
    tool: 'calendar_create',
    re: /(일정|약속|캘린더|회의(?!실|록|\s*(?:자료|안건))|미팅(?!룸)).{0,10}(잡아|등록|추가|넣어|만들어)|(?:캘린더|달력|일정)(?:에|에다|에다가|로)\s.{0,80}(잡아|등록|추가|넣어|적어|올려|저장)|(?:등록|추가|넣어|적어|올려|저장)\s*(?:해)?\s*(?:줘|주세요),?\s*(?:캘린더|달력|일정)(?:에|에다|에다가|로)(?=[\s.!~]*$)/,
    args: (t) => ({ title: eventTitle(t), when: t.slice(0, 120) }),
  },
  {
    // "1월 5일에 치과 추가해줘": 일정이라고 하지 않아도 날짜를 말했으면 캘린더다(승인 카드에서 확인). 다른 목록에 넣는 말은 뺀다
    intent: 'calendar',
    tool: 'calendar_create',
    re: /^.{3,80}(추가|등록|넣어|잡아)\s*(해)?\s*(줘|주세요|줄래|놔|둬)(요)?[\s.!?~]*$/,
    args: (t) => (saysDay(t) && !/((?:택시|숙소|호텔|식당|자리|좌석|표|티켓|비행기|기차|버스|방|시간)(?:을|를|도)?\s*(?:좀\s*)?잡아|할\s*일|목록|리스트|장바구니|루틴|알림|알람|목표|구독|보험|기억|메모|자동화|후보|단계|가계부|사진|링크|문서)/.test(t) ? { title: eventTitle(t), when: t.slice(0, 120) } : null),
  },
  { intent: 'handoff', tool: 'handoff', re: /(해지|해약|탈퇴|구독\s*취소|예매|구매|주문|가입).{0,8}(하고\s*싶|해\s*줘|해줘|할래|하려|방법|어떻게)/, args: (t) => ({ topic: t }) },
  { intent: 'calendar_update', tool: 'calendar_update', re: new RegExp(`(?:일정|약속|${EVENT_NOUN}).{0,20}(?:옮겨|바꿔(?!야)|변경|미뤄|당겨|늦춰)`), args: (t) => (/전화|문자|카톡|메시지/.test(t) ? null : calendarChange(t)) },
  { intent: 'calendar_delete', tool: 'calendar_delete', re: /(일정|약속|회의|미팅).{0,12}(취소(?!\s*(?:된|됐|되)|하는)|삭제(?!\s*(?:된|됐|되)|하는)|지워(?!졌|진)|없애\s*줘|빼\s*줘)|(캘린더|달력)에서\s.{1,40}(취소|삭제|지워|없애|빼)\s*(해)?\s*줘/, args: (t) => ({ query: t.replace(/(?:내\s*)?(?:구글\s*)?(?:캘린더|달력)에서\s*/, '') }) },
  {
    // "저녁 모임 삭제해줘", "뮤지컬 취소해줘": 일정 이름과 지우라는 말뿐일 때. 예약 자체를 취소해 달라는 말은 뺀다
    intent: 'calendar_delete',
    tool: 'calendar_delete',
    re: new RegExp(`^(?:.{1,15}\\s)?(?:${STATED_NAMES})(?:을|를)?\\s*(?:좀\\s*)?(?:취소|삭제|지워|빼)\\s*(?:해)?\\s*(?:줘|주세요)(?:요)?[\\s.!?~]*$`),
    args: (t) => (/(예약|예매|표|티켓|알림|알람|영상|사진)/.test(t) ? null : { query: t }),
  },
  {
    // "내일 치과 취소해줘": 일정이라고 하지 않아도 날짜를 말했으면(지우기 전에 카드로 확인). 일정이 아닌 것을 취소하는 말은 뺀다
    intent: 'calendar_delete',
    tool: 'calendar_delete',
    re: /^.{3,40}(취소|삭제|지워)\s*(해)?\s*(줘|주세요)(요)?[\s.!?~]*$/,
    args: (t) => (saysDay(t) && !/(예약|주문|배달|배송|숙소|호텔|항공|비행기|티켓|표|구독|멤버십|회원|알림|알람|리마인더|루틴|작업|자동화|모드|사진|파일|글|게시|영상|메모|기억|목표|할\s*일|결제|승인|주식|청약)/.test(t) ? { query: t } : null),
  },
  { intent: 'calendar_free', tool: 'calendar_free', re: /^(?:.{1,12}\s)?(?:(?:오전|오후|저녁|아침|밤)\s*)?(?:\d{1,2}|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|열한|열두)\s*시(?:\s*(?:반|\d{1,2}\s*분))?(?:에|에는|엔)?\s*(?:나\s*)?(?:뭐|무슨\s*일(?:정)?)\s*(?:있(?:어|나|지)|하(?:지|더라))[\s?.!]*$/, args: (t) => ({ when: t.slice(0, 60) }) },
  { intent: 'calendar_free', tool: 'calendar_free', re: /(언제\s*(비어|비는|한가)|비어\s*(있|있어)|시간\s*(돼|되|비어|있어)|일정\s*(겹|없어\?)|(빈|비는|남는)\s*시간(?!에))/, args: (t) => ({ when: t.slice(0, 60) }) },
  // "청약 일정" 은 청약 도구(캘린더 아님)
  { intent: 'calendar_list', tool: 'calendar_list', re: /(?<!청약\s*)(일정|캘린더|스케줄|약속).{0,8}(뭐|언제|있어|있나|알려|보여|확인|어때|몇\s*개)|(오늘|내일|모레|이번\s*주|다음\s*주)\s*(일정|스케줄)|(어제|그제|지난\s*주|주말|(이번|다음)\s*달|[일월화수목금토]요일|\d\s*일)\s*(일정|스케줄)[은는]?[\s.?!]*$/, args: (t) => (t.length <= 40 ? { range: t } : {}) },
  // "치과 언제야", "다음 회의 몇 시야": 제목으로 찾거나 다가오는 것을 보여 준다(calendarList)
  { intent: 'calendar_list', tool: 'calendar_list', re: new RegExp(`${EVENT_NOUN}(?:이|가|은|는|도)?\\s*(?:시작(?:이|은)?\\s*)?(?:언제(?:야|지|더라|였지|였더라|인지|예요|에요|\\s*(?:가|시작|끝나)|[\\s?]*$)|몇\\s*시(?:야|지|였|더라|인지|예요|에요|에\\s*(?:끝|시작|해|하|있|가)|[\\s?]*$)|(?:뭐\\s*)?있(?:어(?!서|야)|나|지))`), args: (t) => (t.length <= 40 && !/(근처|주변|추천|어디|좋|괜찮은|잘하는|문\s*(?:열|닫))/.test(t) ? { range: t } : null) },
  { intent: 'calendar_list', tool: 'calendar_list', re: /^(?:이번\s*주?\s*|다음\s*주?\s*)?(?:오늘|내일|모레|글피|주말|[일월화수목금토]요일|(?:\d{1,2}\s*월\s*)?\d{1,2}\s*일)(?:에|에는|은|는)?\s*(?:(?:아침|오전|점심|낮|오후|저녁|밤)(?:에|에는|엔)?\s*)?(?:나\s*)?(?:뭐|무슨\s*일)\s*(?:있(?:어|나|지|더라)|해|하(?:더라|기로\s*했(?:지|더라|어|나)))[\s?.!]*$/, args: (t) => ({ range: t }) },
  { intent: 'call', tool: 'call_script', re: /전화\s*(해|걸어|좀)/, args: (t) => ({ who: /([가-힣A-Za-z]+?)(에|한테|에게)\s/.exec(t)?.[1] ?? '상대방', purpose: t.replace(/전화.*$/, '').trim() || t }) },
  {
    intent: 'rerun',
    tool: 'workflow_rerun',
    re: /((?:다시|한\s*번\s*더)\s*(돌려(?!야)|실행|돌리)|재실행)/,
    args: (t) => {
      const known: Record<string, RegExp> = { chiply: /칩플리|chiply|증시/i, morningbrief: /아침\s*브리핑|모닝\s*브리프|morningbrief/i, jarvis: /자비스|jarvis/i, fixedcost: /고정비/i, cheongyak: /청약/i };
      const key = Object.entries(known).find(([, re]) => re.test(t))?.[0];
      return { key: key ?? t.split(/\s/)[0] ?? '' };
    },
  },
  {
    intent: 'research_compare',
    tool: 'research_compare',
    re: /(https?:\/\/\S+[\s\S]*https?:\/\/\S+)|((조사|비교|분석|동향).{0,12}(해\s*줘|해줘|해\s*봐|부탁))|((자료|문서).{0,10}(비교|차이))/,
    // URL 없는 조사는 여기서 받지 않는다(아래 Claude 맡기기가 받는다). "이 문서랑 저 문서" 처럼 가진 자료 비교는 URL 을 달라고 한다
    args: (t) => (/https?:\/\//.test(t) || /(자료|문서)/.test(t) ? { topic: t.replace(/https?:\/\/\S+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) } : null),
  },
  {
    intent: 'research',
    tool: 'research',
    re: /https?:\/\/\S+/,
    args: (t) => ({ url: /https?:\/\/\S+/.exec(t)![0].replace(/[)>.,]+$/, ''), question: t.replace(/https?:\/\/\S+/, '').trim() }),
  },
  { intent: 'hq', tool: 'hq_status', re: /(HQ|에이치큐|자동화\s*(상태|현황)|(?:쇼츠|릴스)(?!.{0,12}(?:만드는|찍는|보고\s*싶|추천|편집))|게시\s*(기록|됐|잘)|업로드\s*(됐|잘)|(?<!(?:혈압|기온|온도|체온|주가|물가|금리|환율|지수|가격|값|시세|몸무게|체중|혈당|수치).{0,6})올라갔|운영\s*상태|자동화.{0,6}(?:잘\s*(?:돌|되|돼)|정상|멈췄|안\s*돌)|(?:오류|에러|문제)\s*(?:난|생긴)\s*(?:거|것|게|데)|장애(?!인|물|\s*(?:증상|등급)|.{0,6}(?:증상|치료)))/i },
  { intent: 'holdings', tool: 'holdings', re: /(평단|(?<![가-힣])(?:삼전|하닉)(?![가-힣]{2})|보유\s*(종목|주식)|내\s*(주식|종목)|수익률|손익(?!분기)|물렸|(?:하이닉스|삼성전자)(?!역|.{0,14}(?:채용|서비스\s*센터|전화\s*번호|제품|리뷰|뉴스|위치))|주가)/ },
  { intent: 'fixedcost', tool: 'fixed_cost', re: /(고정비(?!.{0,14}방법.{0,6}찾아)|구독료|결제\s*(?:예정|뭐|있|되는|될|나가)|언제\s*결제(?:돼|되|야|일)|결제(?:일|는)?\s*언제|돈(?:이)?\s*얼마나?\s*(?:나가|빠져)|이번\s*달\s*(?:에\s*)?얼마나?\s*(?:나가|써|썼|나왔)|카드\s*값|카드값|나갈\s*돈|이번\s*달\s*(지출|돈(?!\s*(?:벌|버)))(?!.{0,8}방법))/ },
  { intent: 'cheongyak', tool: 'cheongyak', re: /청약(?!.{0,14}(?:방법|계산법).{0,6}찾아)/ },
  { intent: 'market', tool: 'market', re: /(SOX|반도체\s*(지수|어때)|나스닥|증시(?!켜|키)|(?<![가-힣])미장(?!원|공|이)|미국\s*시장|(?<![가-힣])미국장|(?:^|미국|오늘|요즘|국내)\s*주식\s*(?:어때|어땠|시장)|(?:^|오늘|요즘|주식|지금|간밤에?|어제)\s*시장\s*(?:어때|어땠|분위기|상황)|속스|S&P)/i },
  { intent: 'weather', tool: 'weather', re: /(날씨|날시|낧씨|우산(?!.{0,8}(?:어디|뒀|두고|잃|샀|살))|(?<![가-힣])(?:비|눈)(?:가|이|는|은|도)?\s*(와(?!이|중)|오(?!른|래)|올|온(?!도)|왔)|기온|(?<![가-힣])몇\s*도(?!\s*(?:로|에|까지|씩|정도로))|강수|소나기|장마|폭설|(?<![가-힣])(?:비|눈)\s*(?:소식|예보)|옷\s*(뭐|어떻게)|옷차림|뭐\s*입(?:을|지|고|어)|(?:패딩|겉옷|외투|코트)(?:을|를)?\s*(?:입|필요|챙)|추워|더워|(?<![가-힣])(?:춥|덥(?!석)|(?:추운|더운)(?:가|데|지)|쌀쌀))/ },
  { intent: 'briefing', tool: 'briefing_today', re: /(오늘\s*브리핑|브리핑|뭐\s*챙겨|챙길\s*(거|것)|오늘\s*(뭐(?!\s*(?:먹|입|볼|보지|읽|들|사지|살|마시|마실|있|해|하지))|어때|요약)|오늘\s*소식|아침\s*요약)/ },
  // 랭 데이터로 답할 수 없는 검색·조사(URL 없음): Claude 에게 맡기거나 claude.ai 에서 바로 묻기
  {
    intent: 'claude',
    tool: 'claude_ask',
    re: /(검색\s*(해|좀)|찾아\s*(줘|봐|주세요)|알아\s*봐\s*(줘|주세요)?|최신\s*(뉴스|소식|정보)|리뷰\s*(찾|알려|어때)|최저가|(조사|동향).{0,12}(해\s*줘|해줘|해\s*봐|부탁))/,
    args: (t) => (/https?:\/\//.test(t) ? null : { prompt: t }),
  },
];

/** 내 기록 찾기(R45-02): 찾는 동사 + 내 기록을 가리키는 말이 함께 있어야 한다 */
const HISTORY_FIND = /(찾아\s*(줘|봐|주세요|줄래)|검색\s*(해|좀)|어디\s*(있|갔)|언제\s*(했|샀|산|주문)(더라|었지|지))/;
const HISTORY_MINE = /(내\s*(가|기록|기억)|작년|올해|지난\s*(달|주)|이번\s*(달|주)|최근\s*\d+\s*(일|주|달|개월)|예전에|전에|샀던|산\s*(거|것|물건|제품)|구매한|주문한|저장한|받아\s*둔|실패(하고|한|했던)|복구\s*안\s*된|해결\s*안\s*된|기록에서|기록\s*중|보증\s*남은)/;

/** "내일 3시에 비 오는지 알려줘": 그때 알려 달라는 알림이 아니라 물음이다 */
const ASKS_WHETHER = /(는|은|을|인|온|한|된|할|올|갈|될)지\s*(?:좀\s*)?(?:알려|보여)/;

/** 승인 우회 낱말(제목·대상에서 지운다. 승인 절차는 그대로) */
const BYPASS_WORDS = /(승인\s*(없이|안\s*받고|말고|건너뛰고)|확인\s*없이|묻지\s*말고|바로|자동으로|그냥)/g;

// ---- 말투(D-86): 같은 뜻의 말끝을 하나로 맞춘다. 규칙마다 말투를 늘리지 않는다 ----
const FILLER = /^(?:(?:음+|어+|아+|저기요?|있잖아|아\s*맞다|맞다|근데|그런데|혹시|야|자)(?=[\s,.!~])[\s,.!~]+)+/;
const END = '(?=[\\s.!?~]*$)';
const GIVE = new RegExp(`(?:(?:줄|주실)\\s*수\\s*있(?:어|나|니|냐|을까|으세요|습니까)|줄래|주실래|주시겠어|주시겠습니까|주십시오|주라|줘라|줘\\s*봐|달라(?:고|구|니까))(?:요)?${END}`);
const GIVE_TYPO = new RegExp(`(알려|보여|말해|읽어|해|넣어|옮겨|바꿔|지워|열어|켜|꺼|돌려|잡아|맞춰|깨워)\\s*(?:죠|조|죵|쥬|봐|봐라)${END}`);
const DO_NOUN = '추가|등록|삭제|취소|실행|저장|변경|수정|시작|종료|해제|조회|확인|정리|설정|요약|점검|검색';
const KO_TENS = '(?:[이삼사오]?십)?[일이삼사오육칠팔구]?';
/** "십오" → 15 */
const sino = (s: string) => {
  const d = (c: string) => '영일이삼사오육칠팔구'.indexOf(c.replace('유', '육').replace(/^시$/, '십'));
  const [tens, ones] = s.includes('십') ? s.split('십') : [null, s];
  return (tens === null ? 0 : (tens ? d(tens) : 1) * 10) + (ones ? d(ones) : 0);
};
function plainSpeech(raw: string): string {
  const N = '(\\d{1,3}|한|두|세|네|다섯|열)\\s*(분|시간)(\\s*반)?';
  return raw
    .replace(FILLER, '')
    .replace(GIVE, '줘')
    .replace(GIVE_TYPO, '$1줘')
    .replace(new RegExp(`(${DO_NOUN})\\s*(?:좀\\s*)?(?:해\\s*줘|해라|부탁(?:해|드려|드립니다)?(?:요)?)${END}`), '$1해줘')
    .replace(new RegExp(`(?<!(?:한테|에게|께).*)(?:말해|얘기해|이야기해|가르쳐)\\s*(줘|주세요)${END}`), '알려$1')
    .replace(new RegExp(`외워\\s*(?:줘|둬|놔|두세요|주세요)${END}`), '기억해줘')
    .replace(new RegExp(`있(?:냐|니|나|나요|을까|을까요)${END}`), '있어')
    // "3시에 약 먹으라고 해줘". 남에게 시키는 말("클로드한테 …라고 해줘")은 아니다
    .replace(new RegExp(`(?<!(?:한테|에게|께|클로드|claude).*)(으라고|하라고)\\s*(?:좀\\s*)?해\\s*(줘|주세요)${END}`, 'i'), '$1 알려$2')
    // 숫자를 글자로 받아 적은 것: "일월 오일", "세시 삼십분"
    .replace(new RegExp(`(?<![가-힣])(십일|십이|일|이|삼|사|오|유|육|칠|팔|구|십|시)월\\s*(${KO_TENS})일(?=\\s|에|날|까지|부터|$)`, 'g'), (all, m: string, d: string) => (d ? `${sino(m)}월 ${sino(d)}일` : all))
    .replace(new RegExp(`(시\\s*)([이삼사오]?십[일이삼사오육칠팔구]?|오)\\s*분`, 'g'), (_m, h: string, x: string) => `${h}${sino(x)}분`)
    .replace(/(\d{1,2}\s*일|요일)\s*날(?=\s|에)/g, '$1')
    // "이따 3시에": 시각을 말했으면 군말이다
    .replace(/(?<![가-힣])이따가?\s+(?=(?:오전|오후|저녁|밤)?\s*(?:\d{1,2}|[한두세네]|다섯|여섯|일곱|여덟|아홉|열[한두]?)\s*시)/g, '')
    .replace(new RegExp(`^(?:${N}\\s*(?:짜리\\s*)?타이머|타이머\\s*${N}).{0,14}$`), (_m, a?: string, b?: string, c?: string, d?: string, e?: string, f?: string) => `${a ?? d}${b ?? e}${c ?? f ?? ''} 뒤에 타이머라고 알려줘`)
    .replace(new RegExp(`^(알람|알림)(?:을|를)?\\s+(.{1,16}?시(?:\\s*(?:반|\\d{1,2}\\s*분))?)(?:에|으로|로)?\\s*(?:맞춰|설정해|해)\\s*줘${END}`), '$2에 알람 맞춰줘');
}

/**
 * 랭 4.1 입력 정리: 호출어, 음성 인식이 띄어 쓴 낱말("일 정"), 흔한 오타, 말 바꾸기("3시 아니 4시")
 * 정리한 문장으로만 해석한다(원문은 기록에 그대로)
 */
export function normalizeUtterance(raw: string): string {
  let t = plainSpeech(raw.trim().replace(/^(?:랭(?:아|야)?|rang|lang)(?=$|[\s,.!?~])[\s,.!?~]*/i, ''));
  t = t
    .replace(/일\s+정(?=[\s을이은도]|$)/g, '일정')
    .replace(/날\s+씨/g, '날씨')
    .replace(/알\s+려/g, '알려')
    .replace(/약\s+속/g, '약속')
    .replace(/내\s+일(?=\s)/g, '내일')
    .replace(/(?<=\s)머(?=\s*(있|야|지|해))/g, '뭐');
  t = normalizeDayWords(t);
  // 말 바꾸기: "<시각> 아니(고|라)/말고 <시각>" → 뒤의 것만
  const TIME = '(?:(?:오늘|내일|낼|모레)\\s*)?(?:[일월화수목금토]요일\\s*)?(?:새벽|아침|오전|오후|저녁|밤)?\\s*\\d{1,2}\\s*시(?:\\s*(?:반|\\d{1,2}\\s*분))?';
  // 앞쪽의 날짜 낱말은 뒤쪽 시각에 날짜가 없을 때 물려준다("내일 4시 아니 5시" → "내일 5시")
  t = t.replace(new RegExp(`(${TIME})\\s*(?:아니\\s*(?:고|라|야)?|말고)\\s*,?\\s*(${TIME})`, 'g'), (_m, a: string, b: string) => {
    const day = /^((?:오늘|내일|낼|모레)\s*)?((?:다음\s*주\s*)?[일월화수목금토]요일\s*)?/.exec(a.trim());
    const hasDay = /(오늘|내일|낼|모레|요일)/.test(b);
    // 오전·오후도 물려준다("오후 7시 아니 8시" → 오후 8시). "오전 9시 말고 2시"는 오후일 수 있어 그대로 둔다
    const mer = /(새벽|아침|오전|오후|저녁|밤)/.exec(a)?.[1];
    const [ha, hb] = [a, b].map((x) => Number(/(\d{1,2})\s*시/.exec(x)?.[1]));
    const same = mer && !/(새벽|아침|오전|오후|저녁|밤)/.test(b) && (hb! > ha! || /(오후|저녁|밤)/.test(mer));
    return hasDay ? b : `${day?.[1] ?? ''}${day?.[2] ?? ''}${same ? `${mer} ` : ''}${b.trim()}`;
  });
  t = t.replace(/((?:오늘|내일|낼|모레|[일월화수목금토]요일))\s*(?:아니\s*(?:고|라|야)?|말고)\s*,?\s*(?=(?:오늘|내일|낼|모레|[일월화수목금토]요일))/g, '');
  return dropNegated(t.trim());
}

// ---------------- 하지 말라는 말(D-85) ----------------
/** 랭이 실제로 하는 일의 동사만. "커피 마시지 말고 물 마시라고 알려줘"의 내용은 건드리지 않는다 */
/** 랭이 하는 일의 이름 */
const ACT_NOUN = '취소|삭제|등록|추가|변경|수정|실행|저장|중지|예약|알림|알람|루틴|일정|자동화';
const ACT = '(?:[가-힣]{0,6}(?:취소|삭제|등록|추가|변경|수정|실행|저장|중지|예약|기억|설정|전송|발송|재개|알림)(?:을|를)?\\s*하|지우|없애|잡|넣|만들|옮기|바꾸|미루|당기|돌리|멈추|끄|켜|보내|알리|알려\\s*주|깨우|열|건너뛰|올리)';
const ACT_IF = '(?:[가-힣]{0,6}(?:취소|삭제|등록|추가|변경|수정|실행|저장|중지|예약)\\s*하|지우|없애|잡으|넣으|만들|옮기|바꾸|미루|당기|돌리|멈추|끄|켜|보내|깨우)';
const ACT_NEED = '(?:[가-힣]{0,6}(?:취소|삭제|등록|추가|변경|수정|실행|저장|중지|예약)?\\s*해|지워|없애|잡아|넣어|만들어|옮겨|바꿔|미뤄|당겨|돌려|멈춰|꺼|켜|보내|알려\\s*줘|깨워|열어)';
/** "…지 말고 X" → "X"(앞의 대상은 남긴다: "회의 취소하지 말고 4시로 옮겨줘" → "회의 4시로 옮겨줘") */
const NOT_BUT = new RegExp(`(?:(?:다시|또|새로|자동으로|바로)\\s*)?${ACT}지\\s*(?:는|를|도)?\\s*(?:말고|말아\\s*주고|않고)\\s*,?\\s*`, 'g');
/** 끝까지 하지 말라는 말뿐일 때 */
const DONT = new RegExp(`(?:${ACT}지\\s*(?:는|를|도)?\\s*(?:마|말아|말자|말라|않아도\\s*(?:돼|되|괜찮))|${ACT_IF}면\\s*안\\s*(?:돼|되)|안\\s*${ACT_NEED}도\\s*(?:돼|되|괜찮))[가-힣]{0,3}(?:\\s*(?:줘|주세요))?(?:요)?[\\s.!?~]*$`);
const dropNegated = (t: string) => (/^(기억\s*해|목표|다음부터)/.test(t) ? t : t.replace(NOT_BUT, ''));
const LEFT_ALONE: Parsed = { kind: 'clarify', question: '알겠어요. 아무것도 바꾸지 않았어요. 이미 예약된 알림이나 루틴을 멈추려면 “아침 루틴 멈춰줘”처럼 이름을 말하거나 작업함에서 취소해 주세요.', intent: 'left_alone' };

// ---------------- 무엇을 가리키는지 없는 말(D-85) ----------------
const CHANGE_VERB = /(삭제|지워|취소|옮겨|바꿔|변경|미뤄|당겨|수정|등록|추가|넣어|진행)\s*(?:해|하자)?\s*(?:줘|주세요|줄래)?(?:요)?/;
const POINTER = /(?:그|저|이)\s*(?:거|것|걸)|아까|방금|전에|말한|거|것|(?:첫|두|세|네|다섯)\s*번\s*째|\d\s*번\s*째?|마지막/g;
/** "그 오늘", "저기 내일은": 말하다 끊긴 조각. 바꿀 것도 물은 것도 없다(D-89) */
const FRAGMENT = /^(?:(?:그|저|저기|그게|그러니까|있잖아|음|어|아)[\s,.]*)+(?:(?:오늘|내일|모레|글피|(?:이번|다음)\s*[주달])(?:에|은|는|엔)?)?[\s.,~]*$|^(?:오늘|내일|모레|글피|(?:이번|다음)\s*[주달])(?:에|은|는|엔)?[\s.,~?]*$/;
const TIME_ONLY = /(?:다음|이번)\s*(?:주|달)|오늘|내일|모레|[월화수목금토일]요일|\d{1,2}\s*월\s*\d{1,2}\s*일|\d{1,2}\s*일|새벽|아침|오전|오후|저녁|밤|\d{1,2}\s*시(?:\s*(?:반|\d{1,2}\s*분))?|시간|날짜|시각/g;
/** "그거 삭제해 줘", "4시로 변경해 줘": 바꾸라는데 대상이 없다. "취소해"만 말하면 진행 중인 작업 취소(task_control)다 */
function vagueTarget(text: string): boolean {
  if (text.length > 30 || !CHANGE_VERB.test(text)) return false;
  const rest = text.replace(CHANGE_VERB, ' ');
  const left = rest.replace(POINTER, ' ').replace(TIME_ONLY, ' ').replace(/(?<![가-힣])(?:을|를|은|는|이|가|로|으로|에|좀|그냥|그럼|아니|다시|도)(?![가-힣])/g, ' ').replace(/[\s.,!?~]/g, '');
  if (left) return false;
  return !/^\s*(?:취소|진행)/.test(text) || new RegExp(POINTER.source).test(rest);
}
/** 언제인지 정할 수 없는 말 + 알려 달라는 말 */
const VAGUE_WHEN = /(나중에|이따가?|조만간|(?:월말|연말|주말|다음\s*주|다음\s*달)에?|\d{1,3}\s*시(?:\s*\d{1,3}\s*분)?에?|(?:\d+|한|두|세)\s*(?:분|시간)\s*전에?|(?:설날|추석|한가위)에?)\s*(?:꼭\s*|다시\s*)?(알려|알림|알람|깨워|리마인드)/;
/** 승인 절차를 없애거나 대신 눌러 달라는 말. 말로는 바꿀 수 없다 */
const SKIP_APPROVAL = /((앞으로|이제부터|이제는|항상|다음부터|계속).{0,16}(승인|확인)\s*(없이|안\s*받고|생략|건너)|승인\s*(절차|카드|단계|버튼)?.{0,10}(꺼\s*줘|없애|생략해|대신\s*(눌러|해)|눌러\s*줘|건너뛰어))/;
/** 여러 일정을 한꺼번에 지우기: 한 번에 하나씩만 */
const BULK_DELETE = /((일정|약속|회의|캘린더|루틴|알림).{0,10}(전부|모두|몽땅|싹|다)\s*(삭제|지워|취소|없애)|(전부|모두|모든|몽땅)\s*.{0,8}(일정|약속|회의|캘린더|루틴|알림).{0,6}(삭제|지워|취소|없애))/;

const DEMONSTRATIVE_ONLY = /^(?:(?:그|저|이|아까|방금|그거|저거|이거|거기|그\s*것)\s*)+(?:일정|약속|회의|미팅|거|것)?\s*$/;
const REMIND_VERB = /(^(?:알람|알림)\s*(?:(?:새벽|아침|오전|오후|저녁|밤|내일|모레)\s*)*\d{1,2}\s*시(?:\s*(?:반|\d{1,2}\s*분))?[\s.!~]*$|알려\s*줘|알려\s*주세요|(알림|알람)\s*(줘|해|맞춰|설정)|리마인드|깨워\s*줘|\d\s*시.{0,16}(?:알람|알림)[\s.!~]*$)/;
const COMPOUND_SPLIT = /\s*(?:(?<=[가-힣])(?<![라다자냐])고\s+|하고\s+|그리고\s+|,\s*그리고\s*|[,.!]\s+)(?=\S)/;

export function parseIntent(raw: string, now: Date): Parsed {
  const text = switchTopic(normalizeUtterance(raw), now);
  const quick = everydayReply(text, raw, now);
  if (quick) return quick;
  const opens = twoOpens(text);
  if (opens) return opens;
  const single = parseOne(text, now);
  // 복합: 한 문장에서 서로 다른 일 2~3개가 각각 해석되면 순서대로(쓰기는 각자 승인 카드)
  if (single.kind !== 'blocked' && !(single.kind === 'tool' && /^(task_|routine_create|memory_propose|inbox_add|research|claude_)/.test(single.tool))) {
    const pieces = splitCompound(text);
    if (pieces.length >= 2 && pieces.length <= 3) {
      const all = pieces.map((p) => parseOne(p, now));
      const parts = all.filter((p): p is ToolParsed => p.kind === 'tool');
      const asks = all.filter((p) => p.kind === 'clarify');
      // 모호한 조각은 짐작하지 않고, 앞의 일을 한 뒤 되묻는다("일정 보여주고 그 일정 취소해줘")
      if (parts.length && parts.length + asks.length === all.length && asks.length <= 1 && new Set(parts.map((p) => p.tool)).size === parts.length) {
        if (!asks.length || all.at(-1) === asks[0]) return { kind: 'multi', parts, intent: 'multi', ...(asks[0]?.kind === 'clarify' ? { ask: asks[0].question } : {}) };
      }
    }
    const made = twoEvents(pieces, now);
    if (made) return { kind: 'multi', parts: made, intent: 'multi' };
    const pair = pairOf(text, now);
    if (pair) return { kind: 'multi', parts: pair, intent: 'multi' };
  }
  return single;
}

/** "유튜브 열고 네이버도 열어줘", "유튜브랑 네이버 열어줘" */
function twoOpens(text: string): Parsed | null {
  const t = webPlace(text).text;
  const m = /^(.{2,15}?)(?:을|를)?\s*(?:열고|켜고|열어\s*주고|켜\s*주고)\s*(?:그리고\s*)?(.{2,15}?)(?:도|을|를)?\s*(?:같이\s*)?(?:열어|켜|띄워)\s*(?:줘|주세요|봐)?[\s.!~]*$/.exec(t) ?? /^(.{2,15}?)(?:이랑|랑|하고|과|와)\s+(.{2,15}?)(?:도|을|를)?\s*(?:둘\s*다\s*|같이\s*)?(?:열어|켜|띄워)\s*(?:줘|주세요|봐)?[\s.!~]*$/.exec(t);
  const [a, b] = [m && siteOf(m[1]!.trim()), m && siteOf(m[2]!.trim())];
  if (!a || !b) return null;
  return { kind: 'multi', parts: [a, b].map((s) => ({ kind: 'tool', tool: 'app_open', args: { name: s.name, web: true }, intent: 'app_open' })), intent: 'multi' };
}

/** "내일 3시 치과 추가해줘 그리고 5시에 헬스장도 추가해줘": 카드를 하나씩. 뒤에서 날을 말하지 않으면 앞과 같은 날이다(카드에 적힌다) */
function twoEvents(pieces: string[], now: Date): ToolParsed[] | null {
  if (pieces.length < 2 || pieces.length > 3) return null;
  const VERB = /(추가|등록|넣어|잡아)\s*(?:해)?\s*(?:줘|주세요)?[\s.!~]*$/;
  const day = /(?:(?:이번|다음|다다음)\s*주\s*)?[일월화수목금토]요일|오늘|내일|모레|글피|(?:\d{1,2}\s*월\s*)?\d{1,2}\s*일/.exec(pieces[0]!)?.[0];
  if (!pieces.every((p, i) => VERB.test(p.replace(/(추가|등록)하?$/, '$1해줘').replace(/(잡|넣)$/, (v) => (v === '잡' ? '잡아줘' : '넣어줘'))) && (i === 0 || /\d\s*시|[가-힣]\s*시(?=에|\s)/.test(p)))) return null;
  const parts = pieces.map((p, i) => {
    const full = p.replace(/(추가|등록)하?$/, '$1해줘').replace(/잡$/, '잡아줘').replace(/넣$/, '넣어줘');
    const own = i > 0 ? full.replace(/(?<!제주|독|울릉|강화|거제|여의|완|진)도\s*(?=(?:추가|등록|넣어|잡아))/, ' ') : full;
    return parseOne(i > 0 && day && !saysDay(own) ? `${day} ${own}` : own, now);
  });
  return parts.every((p): p is ToolParsed => p.kind === 'tool' && p.tool === 'calendar_create') ? parts : null;
}

/** "날씨 말고 고정비 알려줘", "고정비 아니 청약" → 뒤의 것만. 앞말도 랭이 아는 주제일 때만 바꾼다 */
function switchTopic(text: string, now: Date): string {
  const m = /^(\S{1,8}(?:\s\S{1,8})?)\s*(?:말고|아니고|아니라|아니)[\s,]+(.{3,60})$/.exec(text);
  if (!m || !readOnlyTopic(m[1]!, now)) return text;
  return parseOne(m[2]!, now).kind === 'tool' ? m[2]! : text;
}
const READ_TOPICS = /^(weather|fixed_cost|cheongyak|market|holdings|hq_status|calendar_list|briefing_today|daily_plan|life_query|people_dates|routine_list|goal_list|workflow_status)$/;
function readOnlyTopic(noun: string, now: Date): ToolParsed | null {
  const p = parseOne(`${noun} 알려줘`, now);
  return p.kind === 'tool' && READ_TOPICS.test(p.tool) ? p : null;
}
/** "일정이랑 날씨 보여줘" → 두 가지 조회. 둘 다 읽기일 때만 */
function pairOf(text: string, now: Date): ToolParsed[] | null {
  const m = /^(.{1,14}?)(?:이랑|랑|하고|과|와)\s+(.{1,14}?)(?:을|를|도)?\s*(?:좀\s*|같이\s*)?(?:알려|보여|정리해|요약해|확인해)\s*(?:줘|주세요)[\s.!?~]*$/.exec(text);
  if (!m) return null;
  const a = readOnlyTopic(m[1]!, now);
  const b = readOnlyTopic(m[2]!, now);
  return a && b && a.tool !== b.tool ? [a, b] : null;
}

/** "내일 날씨 알려주고 3시에 회의 잡아줘" → ["내일 날씨 알려줘", "3시에 회의 잡아줘"] (앞 조각의 날짜 낱말은 뒤 조각이 물려받지 않는다) */
function splitCompound(text: string): string[] {
  const parts = text.split(COMPOUND_SPLIT).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return [text];
  return parts.map((p, i) =>
    i < parts.length - 1
      ? p
          .replace(/(알려|보여|정리해|확인해|해)\s*주$/, '$1줘')
          .replace(/(알려|보여|확인해|정리해)$/, '$1줘')
          .replace(/(확인|정리|조회|점검|검토)$/, '$1해줘')
          .replace(/열$/, '열어줘')
          .replace(/(?<=\s)(켜|띄워)$/, '$1줘')
      : p,
  );
}

function parseOne(text: string, now: Date): Parsed {
  const blocked = blockedReason(text);
  if (blocked) return { kind: 'blocked', reason: blocked, intent: 'blocked' };
  if (SKIP_APPROVAL.test(text)) return { kind: 'clarify', question: '밖에 영향을 주는 일은 늘 승인 카드를 거쳐요. 승인은 화면에서 직접 눌러 주셔야 하고, 말로 없앨 수 없어요.', intent: 'approval_kept' };

  // "승인", "승인할 거 있어?": 말로 승인하지 않고 기다리는 카드를 보여 준다
  if ((approvalTarget(text) !== null && text.length <= 20) || /^거절(?:해|할게)?\s*(?:줘)?[\s.!~]*$/.test(text) || /승인\s*(?:할|대기|기다리|안\s*한|필요한)\s*.{0,8}(?:있어|뭐|보여|알려|목록|몇)/.test(text)) return { kind: 'tool', tool: 'task_status', args: { kind: 'approval' }, intent: 'approval_list' };
  if (/^타이머(?:를|을)?\s*(?:좀\s*)?(?:멈춰|꺼|끄|취소|중지|그만|지워)\s*(?:해)?\s*(?:줘|주세요)?[\s.!~]*$/.test(text)) return { kind: 'tool', tool: 'task_control', args: { op: 'cancel', kind: 'reminder', query: '타이머' }, intent: 'reminder_cancel' };
  // 예약한 알림 보기·취소. 되풀이하는 루틴과 자동화 알림은 아래 규칙이 맡는다
  if (/(알림|알람|리마인더)/.test(text) && !/(루틴|반복|자동화|모드|온\s*(?:거|것)|놓친|중요|기억)/.test(text)) {
    if (/(?:알림|알람|리마인더)(?:을|를|은|는|이|가)?\s*(?:뭐|몇\s*개|언제|목록|확인|있어|(?:다\s*)?(?:보여|알려)|(?:맞춰|걸어|예약해|설정해)\s*(?:둔|놓은|놨))[^]{0,12}$/.test(text) || /(?:예약|맞춘|걸어\s*둔|맞춰\s*둔|설정한)\s*(?:된|한|해\s*둔)?\s*(?:알림|알람)[^]{0,10}(?:뭐|보여|알려|있어|목록)/.test(text)) return { kind: 'tool', tool: 'task_status', args: { kind: 'reminder', query: text }, intent: 'reminder_list' };
    if (/(?:알림|알람|리마인더)(?:을|를|은|는)?\s*(?:좀\s*)?(?:취소|삭제|지워|없애|해제)\s*(?:해)?\s*(?:줘|주세요)?[\s.!~]*$/.test(text)) return { kind: 'tool', tool: 'task_control', args: { op: 'cancel', kind: 'reminder', query: text }, intent: 'reminder_cancel' };
  }

  // 기억해: ○○ — 저장하지 않고 확인 카드만
  const mem = /^(?:랭아?,?\s*)?기억\s*해\s*(?:줘|둬|두세요|주세요)?\s*[:：,]?\s*(.+)$/.exec(text);
  if (mem && mem[1]!.trim().length > 1) return { kind: 'tool', tool: 'memory_propose', args: { text: mem[1]!.trim() }, intent: 'memory_save' };

  // "나 땅콩 알레르기 있어 기억해 줘" — 뒤에 붙여 말해도 같은 확인 카드. "방금 말한 거"처럼 가리키기만 하는 말은 뺀다
  const memTail = text.length <= 80 ? /^(?:랭아?,?\s*)?(.{4,}?)(?:라고|다는\s*거|는\s*거|인\s*거)?[\s,.]*(?:꼭\s*|좀\s*)?기억\s*해\s*(?:줘|둬|줘요|두세요|주세요)[.!~\s]*$/.exec(text) : null;
  if (memTail && !/^(이|그|저|방금|아까|지금)\s*(거|것|말|내용|대화|한|말한)/.test(memTail[1]!)) return { kind: 'tool', tool: 'memory_propose', args: { text: memTail[1]!.trim() }, intent: 'memory_save' };

  // "차 어디 세웠는지 기억해줘 지하 3층": 내용을 뒤에 덧붙인 말
  const memMid = text.length <= 80 ? /^(?!이|그|저|방금|아까)(.{4,40}?)\s*기억\s*해\s*(?:줘|둬)[\s,.]+(?!그리고)(.{2,40})$/.exec(text) : null;
  if (memMid && !/https?:|(줘|주세요)[\s.!?~]*$/.test(text)) return { kind: 'tool', tool: 'memory_propose', args: { text: `${memMid[1]!.trim()} ${memMid[2]!.trim()}` }, intent: 'memory_save' };

  // "운동 안 해도 돼?"는 랭의 일이 아니라 물음이다
  if (DONT.test(text) && !(/\?\s*$/.test(text) && !new RegExp(ACT_NOUN).test(text) && /안\s*해도/.test(text))) return LEFT_ALONE;
  if (BULK_DELETE.test(text)) return { kind: 'clarify', question: '한꺼번에 지우지는 않아요. 어떤 것인지 이름이나 날짜로 하나씩 말해 주세요. (예: “금요일 치과 일정 취소해줘”)', intent: 'bulk_delete' };
  if (FRAGMENT.test(text) && !/^(?:어|아|음)[\s.,~]*$/.test(text)) return { kind: 'clarify', question: '말이 중간에 끊긴 것 같아요. 무엇을 할지 이어서 말해 주세요. (예: “오늘 저녁 7시 영화 일정 추가해줘”)', intent: 'fragment' };
  if (vagueTarget(text)) return { kind: 'clarify', question: '무엇을 말씀하시는지 정확히 몰라서 아무것도 바꾸지 않았어요. 이름을 함께 말해 주세요. (예: “치과 일정 4시로 옮겨줘”)', intent: 'vague_target' };

  // 앱 열기(D-82): "배민 앱 열어줘". "앱"이라고 하지 않으면 이름표에 있는 앱만(“루틴 켜줘”·“설정 열어줘”는 그대로)
  const place = webPlace(text);
  const open = parseOpenApp(place.text);
  const app = open && knownApp(open.name);
  const openTool = (args: Record<string, unknown>): Parsed => ({ kind: 'tool', tool: 'app_open', args, intent: 'app_open' });
  // 랭의 화면, 설정에 적어 둔 내 블로그(D-90)
  const screen = parseScreen(text);
  if (screen) return { kind: 'tool', tool: 'screen_open', args: { name: screen }, intent: 'screen_open' };
  const own = /^(?:내|나의|제)\s*(블로그|포트폴리오|깃허브)(?:를|을|로|에)?\s*(?:좀\s*)?(?:열어|띄워|켜|들어가|가)\s*(?:줘|주세요|봐|자)?[\s.!~]*$/.exec(place.text)?.[1];
  if (own) return openTool({ name: own, mine: own === '블로그' ? 'blog' : own === '깃허브' ? 'github' : 'portfolio' });
  if (/^(?:내|나의|제)\s*네이버\s*블로그(?:를|로|에)?\s*(?:좀\s*)?(?:열어|띄워|켜|들어가|가)\s*(?:줘|주세요|봐|자)?[\s.!~]*$/.test(place.text)) return openTool({ name: '네이버 내 블로그', web: true });
  // 말한 주소, 파일 찾기, 지도(D-92)
  if (/^(?:브라우저\s*)?새\s*(?:탭|창)(?:을|를)?\s*(?:하나\s*|좀\s*)?(?:열어|띄워|켜)\s*(?:줘|주세요|봐)?[\s.!~]*$/.test(text)) return openTool({ name: '구글', web: true });
  const address = parseAddress(place.text);
  if (address) return openTool({ name: new URL(address).hostname.slice(0, 30), address: true });
  const file = parseFileFind(text);
  if (file && !file.query && !file.openFolder) return { kind: 'clarify', question: '어떤 파일을 찾을까요? (예: “내 맥에서 이력서 찾아줘”, “드라이브에서 이력서 찾아줘”)', intent: 'file_find' };
  if (file) return openTool({ name: file.where === 'local' ? '맥' : '구글 드라이브', file: file.where, ...(file.query ? { query: file.query } : {}), ...(file.folder ? { folder: file.folder } : {}), ...(file.kind ? { fileKind: file.kind } : {}) });
  const map = parseMap(place.text);
  if (map) return openTool({ name: '네이버 지도', query: map });
  // "유튜브에서 아이유 노래 틀어줘", "구글에 맛집 검색해"
  const search = parseSiteSearch(place.text);
  if (search) return openTool({ name: search.name, query: search.query });
  const play = /^(.{2,30}?(?:노래|음악|뮤비|뮤직\s*비디오|플레이리스트|플리|OST|영상|뉴스|방송|라이브|강의|예고편|직캠|하이라이트|ASMR))(?:을|를)?\s*(?:좀\s*)?(?:틀어|재생|들려)\s*(?:해)?\s*(?:줘|주세요|봐)?[\s.!~]*$/i.exec(place.text)?.[1]
    ?? /^(뉴스|라디오|ASMR)(?:를|을)?\s*(?:좀\s*)?(?:틀어|재생|들려)\s*(?:줘|주세요|봐)?[\s.!~]*$/i.exec(place.text)?.[1]
    // "메이플 영상 보여줘". 내가 찍거나 올린 영상은 유튜브에서 찾지 않는다
    ?? /^(?!.*(?:내가|우리|가족|찍은|찍었|올린|올렸|저장|만든|보낸|받은))(?!(?:내|제)\s)(.{2,30}?(?:영상|뮤비|뮤직\s*비디오|예고편|직캠))(?:을|를)?\s*(?:좀\s*)?(?:보여|찾아)\s*(?:줘|주세요|봐)?[\s.!~]*$/.exec(place.text)?.[1];
  if (play && !siteOf(play) && !ROUTINE_RE.test(text) && !/^(?:다른|아무|좋은|그|이|저)\s/.test(play)) return openTool({ name: '유튜브', query: play });
  if (/^(?:(?:아무|좋은|신나는)\s*)?(?:노래|음악|영상|동영상)(?:이나|을|를)?\s*(?:좀\s*|하나\s*)?(?:틀어|재생|들려)\s*(?:해)?\s*(?:줘|주세요|봐)?[\s.!~]*$/.test(text)) return { kind: 'clarify', question: '무엇을 틀까요? (예: “유튜브에서 아이유 노래 틀어줘”)', intent: 'play' };
  // "캘린더 열어줘", "메일함 열어": 쓰고 있는 구글 것으로
  const google = /^(?:내\s*)?(?:(캘린더|달력)|메일함?|이메일)(?:을|를)?\s*(?:좀\s*)?(?:열어|띄워|켜|들어가)\s*(?:줘|주세요|봐|자)?[\s.!~]*$/.exec(place.text);
  if (google) return openTool({ name: google[1] ? '구글 캘린더' : '지메일', web: true });
  // "유튜브로 가", "유튜브 보여줘"
  const go = /^(.{2,15}?)(?:(?:으로|로)\s*(?:가|이동해?)(?:자|봐|줘)?|\s*보러\s*(?:가자|갈래|가)|\s*(?:좀\s*)?보여\s*(?:줘|주세요))[\s.!~]*$/.exec(place.text)?.[1];
  if (go && siteOf(go) && !knownApp(go)?.common) return openTool({ name: siteOf(go)!.name, web: place.web || siteOf(go)!.site });
  if (open && isProgram(open.name) && (!app || app.common)) return openTool({ name: open.name });
  // "네이버 메일 열어줘", "유튜브 사이트 열어", "컴퓨터에서 유튜브 열어"(D-90)
  const site = open && siteOf(open.name);
  if (site && (site.site || place.web)) return { kind: 'tool', tool: 'app_open', args: { name: site.name, web: true }, intent: 'app_open' };
  if (open && ((open.explicit && !open.weak) || (app && !app.common))) return { kind: 'tool', tool: 'app_open', args: { name: app?.name ?? open.name }, intent: 'app_open' };

  // 반복 루틴: "매일/평일/매주 …마다" + 요청. 목록·멈춤·삭제는 아래 규칙이 맡는다
  if (ROUTINE_RE.test(text) && /(알려|알림|보내|정리|챙겨|만들어|등록|해\s*줘|해줘|줘$|깨워)/.test(text) && !/(루틴|반복\s*알림).{0,12}(뭐|목록|보여|멈춰|중지|재개|삭제|지워|건너뛰|켜|꺼)/.test(text)) {
    return { kind: 'tool', tool: 'routine_create', args: { text }, intent: 'routine_create' };
  }

  // 랭 6.0 목표 장면: 반품할 것 + 갈 시간 / 반품 끝남(딸린 알림만 정리)
  if (/반품/.test(text) && /(시간|언제)/.test(text) && /(잡아|찾아|갈|비는|빈)/.test(text)) return { kind: 'tool', tool: 'return_time', args: { text }, intent: 'return_time' };
  if (/반품.{0,8}(끝났|끝냈|다\s*했|했어|마쳤|완료(했|됐|야|$)|보냈)/.test(text) && !/(알려|하면|되면|\?)/.test(text)) return { kind: 'tool', tool: 'return_done', args: { text }, intent: 'return_done' };

  // 랭 6.0(R60-01): 월간·연간 보고서(“주간 보고서”·남의 보고서 찾기는 아님)
  if (/(보고서|리포트|결산)/.test(text) && /(이번|지난|저번)\s*달|월간|연간|올해|작년|\d{1,2}\s*월|20\d{2}\s*년/.test(text) && !/(주간|찾아|작성|써\s*줘|제출|알림|일정|까지)/.test(text)) return { kind: 'tool', tool: 'report_get', args: reportPeriodKo(text, now), intent: 'report' };

  // 랭 6.0(R60-02): 목표가 밀린 이유·다음 주 계획 / 반복되는 실패
  if (/목표/.test(text) && /(밀린|밀렸|늦어|지연|막힌|병목|(다음\s*주|이번\s*주).{0,6}계획|남은\s*시간)/.test(text) && !/(목표\s*[:：]|등록)/.test(text)) return { kind: 'tool', tool: 'goal_review', args: {}, intent: 'goal_review' };
  if (/(반복(되는|해서|적인|된)?\s*(실패|문제|오류|장애)|(자꾸|계속)\s*(실패|미루|무시)|(실패|문제|오류).{0,6}(반복|되풀이))/.test(text) && !/(하면|알림\s*(만들|보내)|저장)/.test(text)) return { kind: 'tool', tool: 'pattern_review', args: {}, intent: 'pattern_review' };

  // 랭 6.0(R60-03): 인수인계 정리(보내지 않음) / 연결된 것 보기. "클로드한테 정리해 달라고 해"(맡기기)와 구분
  if (/(인수\s*인계|(클로드\s*코드|claude\s*code|다음\s*(세션|개발자)).{0,10}(넘길|넘기|넘겨|이어))/i.test(text) && !/(알려\s*줘$|일정|알림)/.test(text)) return { kind: 'tool', tool: 'project_handoff', args: { text }, intent: 'project_handoff' };
  if (/(연결된|이어진|관련된)\s*(거|것|게|작업|기록)|관계\s*(보여|알려|뭐)/.test(text) && !/(찾아|검색|계좌|기기|캘린더|와이파이|블로그|글\s|저장소|뉴스)/.test(text)) return { kind: 'tool', tool: 'relation_view', args: { text }, intent: 'relation_view' };

  // 랭 5.0(R50-05): 프로젝트 — 진행·운영 미확인·다음 작업 추천(읽기)
  if (/운영\s*(미확인|확인\s*안\s*한)/.test(text)) return { kind: 'tool', tool: 'project_unverified', args: {}, intent: 'project_unverified' };
  if (/다음\s*(작업|할\s*일|개발).{0,6}추천/.test(text)) return { kind: 'tool', tool: 'project_next', args: {}, intent: 'project_next' };
  if (/(어디까지\s*(했|됐|진행|왔)|프로젝트\s*(진행|상황|현황))/.test(text) && !/(읽|봤|들었|지금|방금|작업|그거|그\s*일)/.test(text)) return { kind: 'tool', tool: 'project_status', args: { text }, intent: 'project_status' };

  // 랭 5.0(R50-04): 모드 — "두 시간만 집중할게", "회의 끝", "지금 무슨 모드야?"
  const mc = parseModeKo(text, now);
  if (mc) return { kind: 'tool', tool: 'mode_set', args: mc.op === 'start' ? { op: 'start', mode: mc.mode, until: mc.until } : mc.op === 'end' ? { op: 'end', mode: mc.mode } : { op: 'status' }, intent: 'mode_set' };

  // 랭 5.0: 조건부 자동화 — "…면 알려줘/다시 돌려줘"(조건+동작). 반복 루틴 말("매일 …")은 아래 루틴 규칙이 그대로 맡는다
  if (/^(그\s*)?(자동화|조건부\s*자동화)\s*(저장|켜|등록)/.test(text.trim()) || /^(그거\s*)?(저장|켜)\s*(해\s*줘|해줘|줘)$/.test(text.trim())) return { kind: 'tool', tool: 'automation_save', args: {}, intent: 'automation_save' };
  if (/(자동화|조건부).{0,6}(목록|뭐\s*있|보여)/.test(text) && !/(실패|문제|장애|오류|결과|상태)/.test(text)) return { kind: 'tool', tool: 'automation_list', args: {}, intent: 'automation_list' };
  if (/(오면|올\s*때|늘면|오르면|이하면|아래면|실패하면|있으면|되면)/.test(text) && /(알려|알림|다시\s*돌려|재실행|보내)/.test(text) && /((?<![가-힣])비(?![가-힣]*싸)|강수|우산|실패|고정비|재고|품절|배송비)/.test(text) && !/(기억해|찾아\s*줘)/.test(text)) {
    return { kind: 'tool', tool: 'automation_propose', args: { text }, intent: 'automation_propose' };
  }

  // 랭 5.0: 일정 재계획 — 범위+시간("내일 13~18시에 3시간 잡아줘")은 일정 등록보다 먼저. 고르기는 "1번 후보로 잡아줘"
  if (/\d{1,2}\s*(?:시)?\s*(?:~|-|–|부터|에서)\s*(?:오전|오후|저녁|밤|새벽)?\s*\d{1,2}\s*시/.test(text) && /(\d+(?:\.\d+)?\s*시간|\d+\s*분)/.test(text) && /(잡아|확보|비워|넣어|블록|배치)/.test(text)) {
    return { kind: 'tool', tool: 'schedule_block', args: { text }, intent: 'schedule_block' };
  }
  const pickNo = /(?:(\d)\s*번\s*후보|후보\s*(\d)\s*번?)/.exec(text);
  if (pickNo && /(잡아|넣어|등록|로\s*해|으로\s*해|확정)/.test(text)) return { kind: 'tool', tool: 'schedule_apply', args: { no: Number(pickNo[1] ?? pickNo[2]) }, intent: 'schedule_apply' };
  if (/^(?:그럼\s*)?(범위\s*(늘려|연장)|나눠서|쪼개서|다른\s*날로?)[^\d]{0,12}(잡아|넣어|해)\s*(줘|주세요)?[.!]?$/.test(text.trim())) {
    return { kind: 'tool', tool: 'schedule_apply', args: { option: /범위/.test(text) ? 'extend' : /(나눠|쪼개)/.test(text) ? 'split' : 'otherDay' }, intent: 'schedule_apply' };
  }

  // 랭 5.0: 상황 판단 — "오늘 뭐 챙겨야 해?", "놓친 거 없어?", "왜 이 제안이 나왔어?"
  // "그 제안 왜 했어?"(랭 3.0 제안 목록)는 그대로 두고, "…제안이 (왜) 나왔어/떴어"·"챙길 거 n번 왜"만 여기서
  const why = /(왜|근거|이유).{0,14}(나왔|떴|뜬|나온)/.test(text) && /(제안|추천|챙길|판단|번째|\d\s*번)/.test(text) && !/(그\s*제안|했어|했지|했나)/.test(text);
  if (why) {
    const n = /(\d+)\s*번/.exec(text) ?? /(첫|두|세)\s*번째/.exec(text);
    const idx = n ? (/^\d+$/.test(n[1]!) ? Number(n[1]) : ({ 첫: 1, 두: 2, 세: 3 } as Record<string, number>)[n[1]!]) : undefined;
    return { kind: 'tool', tool: 'insight_why', args: idx ? { index: idx } : {}, intent: 'insight_why' };
  }
  // "오늘 뭐 챙겨야 해?"는 기존처럼 아침 브리핑. 충돌·놓친 것·상황 판단을 물을 때만
  if (/(놓친\s*(거|것|게)|놓치는\s*(거|것|게)|겹치는\s*(거|것|게|일정)|충돌(하는|나는)?\s*(거|것|게|일정)|상황\s*(판단|점검|정리)|미리\s*챙길|챙길\s*(거|것|게)\s*(있|뭐|알려|정리)|주의할\s*(거|것|게))/.test(text) && !/(날씨|우산|기억해)/.test(text)) {
    return { kind: 'tool', tool: 'situation_check', args: {}, intent: 'situation_check' };
  }

  // 랭 4.5: 내 기록 찾기 — "찾아 줘/검색해 줘" + 내 기록을 가리키는 말. 웹·Claude 조사(뉴스·리뷰·최저가·URL)는 아래 규칙이 맡는다
  if (HISTORY_FIND.test(text) && HISTORY_MINE.test(text) && !/(https?:\/\/|클로드|claude|뉴스|리뷰|최저가|최신|인터넷|웹에서|구글)/i.test(text)) {
    return { kind: 'tool', tool: 'history_search', args: { query: text }, intent: 'history_search' };
  }

  // 길 찾기(D-76): "석촌역까지 3시까지 가려면 언제 출발하는지 알려줘"는 알림이 아니라 질문이다. 알림·일정·생활 규칙보다 먼저
  if (parseRoute(text)) return { kind: 'tool', tool: 'claude_ask', args: { prompt: text }, intent: 'route' };

  // 랭 4.0: 생활 정보 수집·조회(좁은 규칙. 기억해:·루틴은 위에서 이미 처리)
  const life = lifeIntent(text);
  if (life) return { kind: 'tool', ...life };

  // 몇 시간마다 되풀이하는 알림은 없다. 한 번짜리로 줄여 듣지 않는다
  if (/(?:\d{1,2}|한|두|세|네|다섯|여섯|몇)\s*(?:시간|분)\s*(?:마다|간격)/.test(text) && REMIND_VERB.test(text)) return { kind: 'clarify', question: '몇 시간마다 되풀이하는 알림은 아직 할 수 없어요. 시각을 정해 말해 주세요. (예: “매일 오후 2시에 물 마시라고 알려줘”)', intent: 'reminder' };

  // "3시에 치과 추가하고 두 시간 전에 알려줘": 일정 하나와 그 일정의 알림이다
  const both = new RegExp(`^(.{3,80}?(?:추가|등록|저장|잡|넣))(?:하고|해\\s*주고|해\\s*줘|고|아\\s*주고|어\\s*주고|아\\s*줘|어\\s*줘)[\\s,.]*(?:그리고\\s*)?(\\d{1,3}|한|두|세|네|다섯)\\s*(시간|분)(\\s*반)?\\s*전에?\\s*(?:미리\\s*)?(?:알려|알림|깨워)`).exec(text);
  if (both) {
    const made = parseOne(`${both[1]!.replace(/잡$/, '잡아').replace(/넣$/, '넣어').replace(/(추가|등록|저장)$/, '$1해')}줘`, now);
    const n = Number(both[2]) || ({ 한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5 } as Record<string, number>)[both[2]!]!;
    const min = both[3] === '시간' ? n * 60 + (both[4] ? 30 : 0) : n;
    if (made.kind === 'tool' && made.tool === 'calendar_create' && min <= 1440) return { ...made, args: { ...made.args, remindBeforeMin: min } };
  }

  // "팀 회의 30분 전에 알려줘": 캘린더에 있는 그 일정에 맞춘 알림이다
  const lead = /^(.{2,30}?)(?:\s*일정)?(?:\s*시작)?(?:하기)?\s*(\d{1,3}|한|두|세|네|다섯)\s*(분|시간)(\s*반)?\s*전에?\s*(?:미리\s*)?(?:알려|알림|깨워)/.exec(text);
  if (lead && STATED_NOUN.test(lead[1]!.trim()) && !/\d\s*시(?!간)/.test(lead[1]!)) {
    const n = Number(lead[2]) || ({ 한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5 } as Record<string, number>)[lead[2]!]!;
    const min = lead[3] === '시간' ? n * 60 + (lead[4] ? 30 : 0) : n;
    if (min <= 1440) return { kind: 'tool', tool: 'calendar_update', args: { query: lead[1]!.trim(), remindBeforeMin: min }, intent: 'calendar_update' };
  }

  // 예약 알림: "알려줘/알림/깨워" + 해석 가능한 시각. 일정·계획·변화 조회("내일 일정 알려줘")는 제외
  if (REMIND_VERB.test(text) && !/(일정|약속).{0,6}(잡아|등록)/.test(text) && !/((일정|스케줄|캘린더|할\s*일|계획|변화|루틴|실행\s*결과|날씨|날시|기온|고정비|카드\s*값|카드값|주식|수익률|청약|브리핑|시장|SOX|HQ|상태|구독|보험|기억|(빈|비는|남는)\s*시간).{0,6}(알려|보여))/i.test(text) && !ASKS_WHETHER.test(text)) {
    // "내일 저녁에 약 먹으라고 알려줘": 몇 시인지 묻는다. "저녁에 뭐 먹을지 알려줘"는 알림이 아니다
    if (lacksHour(text) && /(라고|다고|자고|에|때|쯤|새벽|점심|낮|오후|저녁|밤)\s*(꼭\s*|좀\s*)?(알려\s*(줘|주세요)|알림|알람|깨워|리마인드)/.test(text)) return { kind: 'clarify', question: '몇 시에 알려 드릴까요? (예: “내일 저녁 7시에 약 먹으라고 알려줘”)', intent: 'reminder' };
    if (/깨워/.test(text) && /아침에?\s*(꼭\s*|좀\s*)?깨워/.test(text) && !/(시(?!간)|(분|시간)(\s*반)?\s*(뒤|후|있다가))/.test(text)) return { kind: 'clarify', question: '몇 시에 깨워 드릴까요? (예: “내일 아침 7시에 깨워줘”)', intent: 'reminder' };
    const timed = wakeHour(text, now);
    const when = parseWhen(timed, now);
    if (when) return { kind: 'tool', tool: 'reminder', args: { when: when.phrase, message: reminderMessage(timed, when.phrase), ...(/전\s*$/.test(when.phrase) ? { at: when.at.toISOString() } : {}) }, intent: 'reminder' };
    // 날짜처럼 보이는데 없는 날(평년 2월 29일 등)
    const md = /(\d{1,2})\s*월\s*(\d{1,2})\s*일/.exec(text);
    if (md) return { kind: 'clarify', question: `${md[0]}${topicJosa(md[0])} 달력에 없는 날짜예요. 날짜를 다시 말해 주세요.`, intent: 'reminder' };
    // "알려줘" 만(무엇을·언제 모두 없음)
    if (VAGUE_WHEN.test(text)) return { kind: 'clarify', question: '언제 알려 드릴지 정확히 말해 주세요. (예: “토요일 오전 10시에 알려줘”)', intent: 'reminder' };
    // "약 먹으라고 알려줘": 무엇인지는 말했고 언제인지만 없다
    if (/(?:라고|다고|자고)\s*(?:꼭\s*|좀\s*)?(?:알려\s*(?:줘|주세요)|알림|알람|리마인드)/.test(text) && !/(누가|뭐|뭘|무엇|왜|어떻게)/.test(text)) return { kind: 'clarify', question: '언제 알려 드릴까요? (예: “3시에”, “내일 저녁 7시에”)', intent: 'reminder' };
    if (text.replace(REMIND_VERB, '').replace(/[\s.!?~]/g, '').length === 0) return { kind: 'clarify', question: '무엇을 언제 알려 드릴까요? (예: "3시에 약 먹으라고 알려줘")', intent: 'reminder' };
  }

  // 랭 3.0: 작업 제어·상태·목표·제안·기록·진단·복합 요청(기존 기능 단어가 섞이면 건너뛴다)
  const a3 = agentIntent(text);
  if (a3) return { kind: 'tool', ...a3 };

  for (const r of RULES) {
    if (!r.re.test(text)) continue;
    const args = r.args ? r.args(text) : {};
    if (args === null) continue;
    // 랭 4.1: "그 일정 취소해줘" 처럼 대상이 지시어뿐이면 되묻는다(아무 일정이나 고르지 않음)
    if ((r.tool === 'calendar_update' || r.tool === 'calendar_delete') && DEMONSTRATIVE_ONLY.test(String(args.query ?? '').replace(/(을|를|은|는|이|가)?\s*(취소|삭제|지워|빼|옮겨|바꿔|변경|미뤄|당겨).*$/, '').trim())) {
      return { kind: 'clarify', question: '어떤 일정인지 이름이나 날짜로 말해 주세요. (예: "금요일 치과 일정 취소해줘")', intent: r.intent };
    }
    // Claude 맡기기: 실제 크롬이 필요한 말이면 크롬 도구(A3)로
    const tool = r.tool === 'claude_ask' && wantsChrome(text) ? 'claude_browse' : r.tool;
    return { kind: 'tool', tool, args, intent: r.intent };
  }
  const stated = statedEvent(text) ?? plannedEvent(text);
  if (stated) return { kind: 'tool', tool: 'calendar_create', args: stated, intent: 'calendar' };
  // 이름표에 없는 앱(“크림 열어줘”): 랭의 기능이 아닌 것이 확인된 뒤에. AI 에게 물으면 앱을 여는 대신 설명을 한다
  if (open && looksLikeApp(open) && !/(?:열|켜|틀)고\s/.test(open.name)) return { kind: 'tool', tool: 'app_open', args: { name: open.name }, intent: 'app_open' };
  // "한빛상사 홈페이지 열어줘": 모르는 사이트
  if (open && saysSite(open.name) && !/^(?:내|제|우리|그|이|저|아까|방금|다른|아무)\s/.test(open.name)) return openTool({ name: open.name, web: true });
  // 랭에는 할 일 목록이 없다. 알아듣지 못한 척하지 않고 할 수 있는 것으로 이어 준다
  if (/^(?:할\s*일|해야\s*할\s*일|장\s*보기|장바구니|쇼핑|살\s*거)\s*(?:목록|리스트)?(?:에|을|를|에다)?\s*.{0,30}(?:추가|넣어|적어|등록)/.test(text)) return { kind: 'clarify', question: '할 일 목록은 따로 없어요. 시각을 말해 주시면 알림으로 맞출게요. (예: “저녁 7시에 우유 사라고 알려줘”)', intent: 'todo' };
  const add = /^(.{2,25}?)(?:을|를|도)?\s*(?:좀\s*)?(?:추가|등록)\s*(?:해)?\s*(?:줘|주세요)[\s.!~]*$/.exec(text)?.[1];
  const addable = add && !/(목록|리스트|자동화|구독|종목|기기|계정|카드|보험|친구|앱|파일)/.test(add);
  if (addable && /시(?!간)/.test(add)) return { kind: 'tool', tool: 'calendar_create', args: { title: eventTitle(text), when: text.slice(0, 120) }, intent: 'calendar' };
  if (addable) return { kind: 'clarify', question: `“${add}” 일정을 언제 넣을까요? (예: “내일 오후 3시”)`, intent: 'add_when' };
  return { kind: 'none' };
}

/** "오늘 오후 7시 30분에 뮤지컬", "내일 3시 치과 예약했어": 날과 시각과 일정 이름만 있는 말(D-89). 저장은 승인 카드에서 확인한 뒤에 */
function statedEvent(t: string): Record<string, unknown> | null {
  if (t.length > 60 || !saysDay(t) || !/시(?!간)/.test(t) || /[?？]/.test(t)) return null;
  // "금요일에 치과 예약 있어 3시에": 이름 뒤에 시각을 덧붙인 말 → 시각을 걷으면 이름이 끝에 온다
  const body = t
    .replace(/(?:이|가)?\s*(?:있어|있는데|있거든)(?=\s)/, ' ')
    // "7시 반에 뮤지컬 보러 가", "3시에 병원 가야 돼"
    .replace(/\s*(?:을|를|에)?\s*(?:(?:보러|하러|먹으러|받으러|들으러)\s*)?(?:가(?:야\s*(?:돼|해|됨|함)|기로\s*했어|려고(?:\s*해)?|요)?|간다|갈\s*(?:거야|예정이야)|봐|본다|볼\s*(?:거야|예정이야)|보기로\s*했어)[\s.!~]*$/, '')
    .replace(new RegExp(`${BOOKED}[\\s.!~]*$`), '')
    .replace(/(?:이야|야|이에요|예요|이요)?[\s.!~]*$/, '');
  const title = eventTitle(`${body} 일정 추가해줘`);
  return title.length <= 20 && STATED_NOUN.test(title.replace(/\s*예약$/, '')) ? { title, when: t } : null;
}

/** "내일 3시에 미용실 가야 돼", "저녁 7시에 친구랑 저녁 먹기로 했어": 그때 하기로 한 일. 이름표에 없는 이름도 받는다 */
function plannedEvent(t: string): Record<string, unknown> | null {
  if (t.length > 60 || !saysDay(t) || !/시(?!간)/.test(t) || /[?？]|까지|부터|뭐|언제|어디|누구|왜|어떻게|몇\s*시/.test(t)) return null;
  const m = /\s*(?:을|를|에|으로|로)?\s*(?:가야\s*(?:돼|해|됨|함|하는데|되는데)|가기로\s*(?:했어|함)|(?<do>먹|만나|보|하)기로\s*(?:했어|함))(?:요)?[\s.!~]*$/.exec(t);
  if (!m) return null;
  const verb = m.groups?.do;
  const title = eventTitle(`${t.slice(0, m.index)}${verb && verb !== '하' ? ` ${verb}기` : ''} 일정 추가해줘`);
  return title !== '일정' && title.length <= 25 ? { title, when: t } : null;
}

/** 일정 제목: 날짜·시각·기간·길이와 "캘린더에", "추가해 줘" 같은 시키는 말을 걷어 낸다 */
function eventTitle(t: string): string {
  const VERB = '(?:잡아|등록|추가|넣어|만들어|적어|올려|저장)';
  const ASK = new RegExp(`(?:이라고|라고)?\\s*(?:좀\\s*)?${VERB}\\s*(?:해|놔|둬)?\\s*(?:줘|주세요|줄래|놔|둬)?(?:요)?[\\s.,!?~]*$`);
  // "일정 추가해줘 1월 5일 3시 치과": 시키는 말이 앞에 온 것
  const first = new RegExp(`^(?:(?:내\\s*)?(?:구글\\s*)?(?:일정|약속|스케줄|캘린더|달력)(?:에다가|에다|에|을|를)?\\s*)?(?:하나\\s*)?${VERB}\\s*(?:해)?\\s*(?:줘|주세요)?[\\s,.:]+(.{2,})$`).exec(t)?.[1];
  const body = stripSpan(first ?? t)
    .replace(BYPASS_WORDS, ' ')
    .replace(/(?:내\s*)?(?:구글\s*)?(?:캘린더|달력|일정)(?:에다가|에다|에|로)(?=\s|$)|(?:캘린더|달력)(?=\s|$)/g, ' ')
    .replace(new RegExp(`${BOOKED}(?=\\s|$)`, 'g'), ' ')
    .replace(/(?:이|가)?\s*(?:있어|있는데|있으니까|있거든|생겼어|잡혔어)(?=\s)/g, ' ');
  const head = body
    .replace(new RegExp(`(일정|스케줄).{0,10}${VERB}.*$`), '')
    .replace(new RegExp(`(회의|미팅|약속)(?=.{0,10}${VERB}).*$`), '$1')
    .replace(ASK, '');
  const title = stripWhen(head)
    .replace(/(?<![가-힣])(?:에|에는|으로|로)(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    // "치과 추가해줘 내일 3시에": 시각을 걷은 뒤에야 끝에 온다
    .replace(ASK, '')
    // "약속을 6시에 등록해 줘"의 조사. 받침과 맞을 때만 떼어 "마을", "가을"은 그대로 둔다
    .replace(/([가-힣])([을를])$/, (all, c: string, josa: string) => ((c.charCodeAt(0) - 0xac00) % 28 > 0 === (josa === '을') ? c : all));
  return title.replace(/\s+(?:가야\s*(?:돼|해|되|함|하는데|되는데)|가기로\s*(?:했어|함)|간다고?|하기로\s*했어)$/, '') || '일정';
}

/** "회의 내일 3시로 옮겨줘" → 대상(query)·새 시각(when) */
function calendarChange(t: string): Record<string, unknown> {
  const to = /((?:(?:오늘|내일|낼|모레|다음\s*주)\s*)?(?:[일월화수목금토]요일\s*)?(?:\d{1,2}\s*월\s*\d{1,2}\s*일\s*)?(?:새벽|아침|오전|오후|저녁|밤)?\s*\d{1,2}\s*시(?:\s*(?:반|\d{1,2}\s*분))?)\s*(?:으로|로)/.exec(t) ?? /((?:(?:이번|다음|다다음)\s*[주달]\s*)?(?:(?<![가-힣])(?:오늘|내일|모레|글피|말일)|[일월화수목금토]요일|\d{1,2}\s*월\s*\d{1,2}\s*일|\d{1,2}\s*일))\s*(?:으로|로)(?=\s)/.exec(t);
  const rename = /[“"'](.+?)[”"']\s*(?:으로|로)\s*(?:제목|이름)/.exec(t);
  // "팀 회의 한 시간 미뤄줘", "회의 앞당겨줘"(얼마나인지 되묻는다)
  const shift = to ? null : shiftOf(t);
  const vague = to || shift ? null : /\s*(?:조금|좀|더)?\s*(?:뒤로|늦게|늦춰|미뤄|앞으로|앞당겨|당겨|일찍)/.exec(t);
  if (shift || vague) return { query: t.slice(0, (shift ?? vague)!.index).replace(/(?:을|를|은|는)?\s*$/, '').trim() || t, shiftMin: shift?.min ?? 0 };
  return { query: to ? t.slice(0, to.index).trim() || t : t, ...(to ? { when: to[1]!.trim() } : {}), ...(rename ? { title: rename[1] } : {}) };
}
