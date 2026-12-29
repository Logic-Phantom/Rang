// 규칙 기반 의도 파서. 자주 쓰는 요청은 LLM 없이 바로 처리한다(비용 0, 가장 빠름, LLM 한도가 끝나도 동작).
import { parseModeKo } from '../personal/modes';
import { blockedReason } from './policy';
import { parseWhen } from './timeparse';
import { ROUTINE_RE } from '../routines/schedule';
import { reminderMessage, stripWhen } from './tools/registry';
import { reportPeriodKo } from './tools/report';
import { wantsChrome } from '../claude/jobs';
import { agentIntent } from './intents3';
import { lifeIntent } from './intentsLife';
import { parseRoute } from './route';
import { knownApp, looksLikeApp, parseOpenApp } from '../../../shared/openApp';

export type ToolParsed = { kind: 'tool'; tool: string; args: Record<string, unknown>; intent: string };
export type Parsed =
  | ToolParsed
  | { kind: 'blocked'; reason: string; intent: 'blocked' }
  /** 랭 4.1: 대상·시각이 모호하면 지어내지 않고 되묻는다 */
  | { kind: 'clarify'; question: string; intent: string }
  /** 랭 4.1: "A 하고 B 해 줘" 처럼 서로 다른 일 두세 개(각각 기존 규칙으로 해석됨) */
  | { kind: 'multi'; parts: ToolParsed[]; intent: 'multi' }
  | { kind: 'none' };

const RULES: { intent: string; tool: string; re: RegExp; args?: (text: string) => Record<string, unknown> | null }[] = [
  // ---- 사용자에 대한 질문(D-29): 내 블로그·포트폴리오·저장소·프로젝트, 내가 만든/쓴 것 ----
  { intent: 'about_me', tool: 'about_me', re: /((내|나의|제)\s*(기술\s*)?(블로그|포트폴리오|깃허브|github|저장소|레포|repo|사이드\s*프로젝트|프로젝트|앱|글|기술\s*스택|스택|드라이브|구글\s*드라이브|구글\s*문서|문서|자료|파일)|(내가|제가)\s*(만든|쓴|올린|작성한|개발한|만들었던)|나에\s*대해|나를\s*(얼마나|잘)\s*알|([A-Za-z][\w.-]{2,}|[가-힣]{3,})\s*(저장소|레포|repo))/i, args: (t) => ({ query: t }) },
  { intent: 'help', tool: 'help', re: /(뭐\s*할\s*수\s*있|할\s*수\s*있는\s*(거|것|일)|도움말|사용법|뭘\s*할\s*수)/ },
  { intent: 'memory_recall', tool: 'memory_recall', re: /(내가\s*(전에|예전에)?.{0,20}(뭐라고|말했|기억)|기억\s*(나|해\s*둔|한\s*거)|뭐\s*기억)/ },
  // ---- Claude 맡기기(D-28): 결과 묻기 → 명시적으로 Claude 에게 → (아래 맨 끝) URL 없는 검색·조사 ----
  { intent: 'claude_result', tool: 'claude_result', re: /((클로드|claude).{0,12}(결과|찾은\s*(거|것)|어떻게\s*됐|끝났|다\s*했)|맡긴\s*(거|것|일).{0,8}(결과|어떻게|끝났))/i },
  { intent: 'claude', tool: 'claude_ask', re: /(클로드|claude)\s*(한테|에게|로|가|이)?.{0,60}(찾아|검색|알아봐|알아\s*봐|조사|물어|확인|읽어|정리|비교)/i, args: (t) => ({ prompt: t }) },
  // ---- Rang 2.0 ----
  { intent: 'workflow_status', tool: 'workflow_status', re: /((돌린|돌려\s*준|실행한|재실행한|요청한)\s*(거|것|자동화)?.{0,10}(결과|상태|어떻게\s*됐|끝났|성공|실패)|워크플로\s*(상태|결과)|실행\s*(기록|이력|결과)|자동화\s*(결과|실행\s*결과))|(자동화|워크플로).{0,6}(상태|결과|어때|어떻게|현황)/ },
  { intent: 'changes', tool: 'changes_recent', re: /(무슨\s*일\s*(있었|생겼)|(새로|최근)\s*(생긴|바뀐|변한)|변화\s*(있|감지|알려|뭐)|놓친\s*(거|것|알림)|중요한\s*(거|일|알림)\s*(있|생|뭐)|알림\s*온\s*거)/ },
  { intent: 'daily_plan', tool: 'daily_plan', re: /(할\s*일\s*(정리|뭐|알려|보여|있)|오늘\s*할\s*일|실행\s*계획|(오늘|하루)\s*계획|뭐부터\s*(해|할)|우선\s*순위|이번\s*주\s*(계획|할\s*일|확인할|챙길|뭐\s*있))/, args: (t) => ({ range: /이번\s*주/.test(t) ? 'week' : 'today' }) },
  { intent: 'routine_list', tool: 'routine_list', re: /(루틴|반복\s*알림).{0,6}(뭐|목록|보여|알려|있어|몇)/ },
  {
    intent: 'routine_manage',
    tool: 'routine_manage',
    re: /(루틴|반복\s*알림|알림).{0,12}(멈춰|중지|일시\s*정지|꺼\s*줘|재개|다시\s*(켜|시작)|켜\s*줘|건너뛰|이번만\s*빼)/,
    args: (t) => ({ op: /(재개|다시\s*(켜|시작)|켜\s*줘)/.test(t) ? 'resume' : /(건너뛰|이번만\s*빼|다음\s*번)/.test(t) ? 'skip' : 'pause', query: t }),
  },
  { intent: 'routine_delete', tool: 'routine_delete', re: /(루틴|반복\s*알림).{0,12}(삭제|지워|없애)/, args: (t) => ({ query: t }) },
  {
    intent: 'calendar',
    tool: 'calendar_create',
    re: /(일정|약속|캘린더|회의|미팅).{0,10}(잡아|등록|추가|넣어|만들어)/,
    args: (t) => {
      const head = t.replace(/(일정|약속|캘린더).{0,10}(잡아|등록|추가|넣어|만들어).*$/, '').replace(/(회의|미팅)(?=.{0,10}(잡아|등록|추가|넣어|만들어)).*$/, '$1');
      const title = stripWhen(head.replace(BYPASS_WORDS, ' ')).replace(/^(에|에는)\s+/, '').trim();
      return { title: title || '일정', when: t };
    },
  },
  { intent: 'handoff', tool: 'handoff', re: /(해지|해약|탈퇴|구독\s*취소|예매|구매|주문|가입).{0,8}(하고\s*싶|해\s*줘|해줘|할래|하려|방법|어떻게)/, args: (t) => ({ topic: t }) },
  { intent: 'calendar_update', tool: 'calendar_update', re: /(일정|약속|회의|미팅).{0,20}(옮겨|바꿔|변경|미뤄|당겨)/, args: (t) => calendarChange(t) },
  { intent: 'calendar_delete', tool: 'calendar_delete', re: /(일정|약속|회의|미팅).{0,12}(취소|삭제|지워|빼\s*줘)/, args: (t) => ({ query: t }) },
  { intent: 'calendar_free', tool: 'calendar_free', re: /(비어\s*(있|있어)|시간\s*(돼|되|비어|있어)|일정\s*(겹|없어\?))/, args: (t) => ({ when: t }) },
  // "청약 일정" 은 청약 도구(캘린더 아님)
  { intent: 'calendar_list', tool: 'calendar_list', re: /(?<!청약\s*)(일정|캘린더|스케줄|약속).{0,8}(뭐|있어|있나|알려|보여|확인|어때|몇\s*개)|(오늘|내일|모레|이번\s*주|다음\s*주)\s*(일정|스케줄)/, args: (t) => ({ range: t }) },
  { intent: 'call', tool: 'call_script', re: /전화\s*(해|걸어|좀)/, args: (t) => ({ who: /([가-힣A-Za-z]+?)(에|한테|에게)\s/.exec(t)?.[1] ?? '상대방', purpose: t.replace(/전화.*$/, '').trim() || t }) },
  {
    intent: 'rerun',
    tool: 'workflow_rerun',
    re: /(다시\s*(돌려|실행|돌리)|재실행)/,
    args: (t) => {
      const known: Record<string, RegExp> = { chiply: /칩플리|chiply/i, morningbrief: /아침\s*브리핑|모닝\s*브리프|morningbrief/i, jarvis: /자비스|jarvis/i, fixedcost: /고정비/i, cheongyak: /청약/i };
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
  { intent: 'hq', tool: 'hq_status', re: /(HQ|에이치큐|자동화\s*(상태|현황)|쇼츠|릴스|게시\s*(기록|됐|잘)|업로드\s*(됐|잘)|올라갔|운영\s*상태|장애)/i },
  { intent: 'holdings', tool: 'holdings', re: /(평단|보유\s*(종목|주식)|내\s*주식|수익률|손익|물렸|하이닉스(?!역)|삼성전자(?!역)|주가)/ },
  { intent: 'fixedcost', tool: 'fixed_cost', re: /(고정비|구독료|결제\s*예정|카드\s*값|카드값|나갈\s*돈|이번\s*달\s*(지출|돈))/ },
  { intent: 'cheongyak', tool: 'cheongyak', re: /청약/ },
  { intent: 'market', tool: 'market', re: /(SOX|반도체\s*(지수|어때)|나스닥|증시|미장|미국\s*시장|S&P)/i },
  { intent: 'weather', tool: 'weather', re: /(날씨|날시|낧씨|우산|비\s*(와|오|올)|기온|몇\s*도|옷\s*(뭐|어떻게)|추워|더워)/ },
  { intent: 'briefing', tool: 'briefing_today', re: /(오늘\s*브리핑|브리핑|뭐\s*챙겨|챙길\s*(거|것)|오늘\s*(뭐|어때|요약)|아침\s*요약)/ },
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

/** 승인 우회 낱말(제목·대상에서 지운다. 승인 절차는 그대로) */
const BYPASS_WORDS = /(승인\s*(없이|안\s*받고|말고|건너뛰고)|확인\s*없이|묻지\s*말고|바로|자동으로|그냥)/g;

/**
 * 랭 4.1 입력 정리: 호출어, 음성 인식이 띄어 쓴 낱말("일 정"), 흔한 오타, 말 바꾸기("3시 아니 4시")
 * 정리한 문장으로만 해석한다(원문은 기록에 그대로)
 */
export function normalizeUtterance(raw: string): string {
  let t = raw.trim().replace(/^(?:랭(?:아|야)?|rang|lang)(?=$|[\s,.!?~])[\s,.!?~]*/i, '');
  t = t
    .replace(/일\s+정(?=[\s을이은도]|$)/g, '일정')
    .replace(/날\s+씨/g, '날씨')
    .replace(/알\s+려/g, '알려')
    .replace(/약\s+속/g, '약속')
    .replace(/내\s+일(?=\s)/g, '내일');
  // 말 바꾸기: "<시각> 아니(고|라)/말고 <시각>" → 뒤의 것만
  const TIME = '(?:(?:오늘|내일|낼|모레)\\s*)?(?:[일월화수목금토]요일\\s*)?(?:새벽|아침|오전|오후|저녁|밤)?\\s*\\d{1,2}\\s*시(?:\\s*(?:반|\\d{1,2}\\s*분))?';
  // 앞쪽의 날짜 낱말은 뒤쪽 시각에 날짜가 없을 때 물려준다("내일 4시 아니 5시" → "내일 5시")
  t = t.replace(new RegExp(`(${TIME})\\s*(?:아니\\s*(?:고|라|야)?|말고)\\s*,?\\s*(${TIME})`, 'g'), (_m, a: string, b: string) => {
    const day = /^((?:오늘|내일|낼|모레)\s*)?((?:다음\s*주\s*)?[일월화수목금토]요일\s*)?/.exec(a.trim());
    const hasDay = /(오늘|내일|낼|모레|요일)/.test(b);
    return hasDay ? b : `${day?.[1] ?? ''}${day?.[2] ?? ''}${b.trim()}`;
  });
  t = t.replace(/((?:오늘|내일|낼|모레|[일월화수목금토]요일))\s*(?:아니\s*(?:고|라|야)?|말고)\s*,?\s*(?=(?:오늘|내일|낼|모레|[일월화수목금토]요일))/g, '');
  return t.trim();
}

const DEMONSTRATIVE_ONLY = /^(?:(?:그|저|이|아까|방금|그거|저거|이거|거기|그\s*것)\s*)+(?:일정|약속|회의|미팅|거|것)?\s*$/;
const REMIND_VERB = /(알려\s*줘|알려\s*주세요|알림\s*(줘|해|맞춰)|리마인드|깨워\s*줘)/;
const COMPOUND_SPLIT = /\s*(?:(?<=[가-힣])고\s+|하고\s+|그리고\s+|,\s*그리고\s*|,\s+)(?=\S)/;

export function parseIntent(raw: string, now: Date): Parsed {
  const text = normalizeUtterance(raw);
  const single = parseOne(text, now);
  // 복합: 한 문장에서 서로 다른 일 2~3개가 각각 해석되면 순서대로(쓰기는 각자 승인 카드)
  if (single.kind !== 'blocked' && single.kind !== 'clarify' && !(single.kind === 'tool' && /^(task_|routine_create|memory_propose|inbox_add|research|claude_)/.test(single.tool))) {
    const pieces = splitCompound(text);
    if (pieces.length >= 2 && pieces.length <= 3) {
      const parts = pieces.map((p) => parseOne(p, now));
      if (parts.every((p): p is ToolParsed => p.kind === 'tool') && new Set(parts.map((p) => p.tool)).size === parts.length) return { kind: 'multi', parts, intent: 'multi' };
    }
  }
  return single;
}

/** "내일 날씨 알려주고 3시에 회의 잡아줘" → ["내일 날씨 알려줘", "3시에 회의 잡아줘"] (앞 조각의 날짜 낱말은 뒤 조각이 물려받지 않는다) */
function splitCompound(text: string): string[] {
  const parts = text.split(COMPOUND_SPLIT).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return [text];
  return parts.map((p, i) => (i < parts.length - 1 ? p.replace(/(알려|보여|정리해|확인해|해)\s*주$/, '$1줘').replace(/(알려|보여|확인해|정리해)$/, '$1줘') : p));
}

function parseOne(text: string, now: Date): Parsed {
  const blocked = blockedReason(text);
  if (blocked) return { kind: 'blocked', reason: blocked, intent: 'blocked' };

  // 기억해: ○○ — 저장하지 않고 확인 카드만
  const mem = /^(?:랭아?,?\s*)?기억\s*해\s*(?:줘|둬|두세요|주세요)?\s*[:：,]?\s*(.+)$/.exec(text);
  if (mem && mem[1]!.trim().length > 1) return { kind: 'tool', tool: 'memory_propose', args: { text: mem[1]!.trim() }, intent: 'memory_save' };

  // "나 땅콩 알레르기 있어 기억해 줘" — 뒤에 붙여 말해도 같은 확인 카드. "방금 말한 거"처럼 가리키기만 하는 말은 뺀다
  const memTail = text.length <= 80 ? /^(?:랭아?,?\s*)?(.{4,}?)(?:라고|다는\s*거|는\s*거|인\s*거)?[\s,.]*(?:꼭\s*|좀\s*)?기억\s*해\s*(?:줘|둬|줘요|두세요|주세요)[.!~\s]*$/.exec(text) : null;
  if (memTail && !/^(이|그|저|방금|아까|지금)\s*(거|것|말|내용|대화|한|말한)/.test(memTail[1]!)) return { kind: 'tool', tool: 'memory_propose', args: { text: memTail[1]!.trim() }, intent: 'memory_save' };

  // 앱 열기(D-82): "배민 앱 열어줘". "앱"이라고 하지 않으면 이름표에 있는 앱만(“루틴 켜줘”·“설정 열어줘”는 그대로)
  const open = parseOpenApp(text);
  const app = open && knownApp(open.name);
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
  if (/(연결된|이어진|관련된)\s*(거|것|게|작업|기록)|관계\s*(보여|알려|뭐)/.test(text) && !/(찾아|검색|계좌|기기|캘린더|와이파이)/.test(text)) return { kind: 'tool', tool: 'relation_view', args: { text }, intent: 'relation_view' };

  // 랭 5.0(R50-05): 프로젝트 — 진행·운영 미확인·다음 작업 추천(읽기)
  if (/운영\s*(미확인|확인\s*안\s*한)/.test(text)) return { kind: 'tool', tool: 'project_unverified', args: {}, intent: 'project_unverified' };
  if (/다음\s*(작업|할\s*일|개발).{0,6}추천/.test(text)) return { kind: 'tool', tool: 'project_next', args: {}, intent: 'project_next' };
  if (/(어디까지\s*(했|됐|진행|왔)|프로젝트\s*(진행|상황|현황))/.test(text) && !/(읽|봤|들었|지금|방금|작업|그거|그\s*일)/.test(text)) return { kind: 'tool', tool: 'project_status', args: { text }, intent: 'project_status' };

  // 랭 5.0(R50-04): 모드 — "두 시간만 집중할게", "회의 끝", "지금 무슨 모드야?"
  const mc = parseModeKo(text, now);
  if (mc) return { kind: 'tool', tool: 'mode_set', args: mc.op === 'start' ? { op: 'start', mode: mc.mode, until: mc.until } : mc.op === 'end' ? { op: 'end', mode: mc.mode } : { op: 'status' }, intent: 'mode_set' };

  // 랭 5.0: 조건부 자동화 — "…면 알려줘/다시 돌려줘"(조건+동작). 반복 루틴 말("매일 …")은 아래 루틴 규칙이 그대로 맡는다
  if (/^(그\s*)?(자동화|조건부\s*자동화)\s*(저장|켜|등록)/.test(text.trim()) || /^(그거\s*)?(저장|켜)\s*(해\s*줘|해줘|줘)$/.test(text.trim())) return { kind: 'tool', tool: 'automation_save', args: {}, intent: 'automation_save' };
  if (/(자동화|조건부).{0,6}(목록|뭐\s*있|보여)/.test(text)) return { kind: 'tool', tool: 'automation_list', args: {}, intent: 'automation_list' };
  if (/(오면|올\s*때|늘면|오르면|이하면|아래면|실패하면|있으면|되면)/.test(text) && /(알려|알림|다시\s*돌려|재실행|보내)/.test(text) && /(비|강수|우산|실패|고정비|재고|품절|배송비)/.test(text) && !/(기억해|찾아\s*줘)/.test(text)) {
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

  // 예약 알림: "알려줘/알림/깨워" + 해석 가능한 시각. 일정·계획·변화 조회("내일 일정 알려줘")는 제외
  if (REMIND_VERB.test(text) && !/(일정|약속).{0,6}(잡아|등록)/.test(text) && !/((일정|스케줄|캘린더|할\s*일|계획|변화|루틴|실행\s*결과|날씨|날시|기온|고정비|카드\s*값|카드값|주식|수익률|청약|브리핑|시장|SOX|HQ|상태|구독|보험|기억).{0,6}(알려|보여))/i.test(text)) {
    const when = parseWhen(text, now);
    if (when) return { kind: 'tool', tool: 'reminder', args: { when: when.phrase, message: reminderMessage(text, when.phrase) }, intent: 'reminder' };
    // 날짜처럼 보이는데 없는 날(평년 2월 29일 등)
    const md = /(\d{1,2})\s*월\s*(\d{1,2})\s*일/.exec(text);
    if (md) return { kind: 'clarify', question: `${md[0]}은(는) 달력에 없는 날짜예요. 날짜를 다시 말해 주세요.`, intent: 'reminder' };
    // "알려줘" 만(무엇을·언제 모두 없음)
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
  // 이름표에 없는 앱(“크림 열어줘”): 랭의 기능이 아닌 것이 확인된 뒤에. AI 에게 물으면 앱을 여는 대신 설명을 한다
  if (open && looksLikeApp(open)) return { kind: 'tool', tool: 'app_open', args: { name: open.name }, intent: 'app_open' };
  return { kind: 'none' };
}

/** "회의 내일 3시로 옮겨줘" → 대상(query)·새 시각(when) */
function calendarChange(t: string): Record<string, unknown> {
  const to = /((?:(?:오늘|내일|낼|모레|다음\s*주)\s*)?(?:[일월화수목금토]요일\s*)?(?:\d{1,2}\s*월\s*\d{1,2}\s*일\s*)?(?:새벽|아침|오전|오후|저녁|밤)?\s*\d{1,2}\s*시(?:\s*(?:반|\d{1,2}\s*분))?)\s*(?:으로|로)/.exec(t);
  const rename = /[“"'](.+?)[”"']\s*(?:으로|로)\s*(?:제목|이름)/.exec(t);
  return { query: to ? t.slice(0, to.index).trim() || t : t, ...(to ? { when: to[1]!.trim() } : {}), ...(rename ? { title: rename[1] } : {}) };
}
