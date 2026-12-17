// 규칙 기반 의도 파서. 자주 쓰는 요청은 LLM 없이 바로 처리한다(비용 0, 가장 빠름, LLM 한도가 끝나도 동작).
import { blockedReason } from './policy';
import { parseWhen } from './timeparse';
import { ROUTINE_RE } from '../routines/schedule';
import { reminderMessage, stripWhen } from './tools/registry';
import { wantsChrome } from '../claude/jobs';
import { agentIntent } from './intents3';
import { lifeIntent } from './intentsLife';

export type Parsed =
  | { kind: 'tool'; tool: string; args: Record<string, unknown>; intent: string }
  | { kind: 'blocked'; reason: string; intent: 'blocked' }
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
  { intent: 'calendar', tool: 'calendar_create', re: /(일정|약속|캘린더).{0,10}(잡아|등록|추가|넣어|만들어)/, args: (t) => ({ title: stripWhen(t.replace(/(일정|약속|캘린더).{0,10}(잡아|등록|추가|넣어|만들어).*$/, '')).replace(/^(에|에는)\s+/, '') || '일정', when: t }) },
  { intent: 'handoff', tool: 'handoff', re: /(해지|해약|탈퇴|구독\s*취소|예매|구매|주문|가입).{0,8}(하고\s*싶|해\s*줘|해줘|할래|하려|방법|어떻게)/, args: (t) => ({ topic: t }) },
  { intent: 'calendar_update', tool: 'calendar_update', re: /(일정|약속|회의|미팅).{0,20}(옮겨|바꿔|변경|미뤄|당겨)/, args: (t) => calendarChange(t) },
  { intent: 'calendar_delete', tool: 'calendar_delete', re: /(일정|약속|회의|미팅).{0,12}(취소|삭제|지워|빼\s*줘)/, args: (t) => ({ query: t }) },
  { intent: 'calendar_free', tool: 'calendar_free', re: /(비어\s*(있|있어)|시간\s*(돼|되|비어|있어)|일정\s*(겹|없어\?))/, args: (t) => ({ when: t }) },
  { intent: 'calendar_list', tool: 'calendar_list', re: /(일정|캘린더|스케줄|약속).{0,8}(뭐|있어|있나|알려|보여|확인|어때|몇\s*개)|(오늘|내일|모레|이번\s*주|다음\s*주)\s*(일정|스케줄)/, args: (t) => ({ range: t }) },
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
  { intent: 'holdings', tool: 'holdings', re: /(평단|보유\s*(종목|주식)|내\s*주식|수익률|손익|물렸|하이닉스|삼성전자|주가)/ },
  { intent: 'fixedcost', tool: 'fixed_cost', re: /(고정비|구독료|결제\s*예정|카드\s*값|카드값|나갈\s*돈|이번\s*달\s*(지출|돈))/ },
  { intent: 'cheongyak', tool: 'cheongyak', re: /청약/ },
  { intent: 'market', tool: 'market', re: /(SOX|반도체\s*(지수|어때)|나스닥|증시|미장|미국\s*시장|S&P)/i },
  { intent: 'weather', tool: 'weather', re: /(날씨|우산|비\s*(와|오|올)|기온|몇\s*도|옷\s*(뭐|어떻게)|추워|더워)/ },
  { intent: 'briefing', tool: 'briefing_today', re: /(오늘\s*브리핑|브리핑|뭐\s*챙겨|챙길\s*(거|것)|오늘\s*(뭐|어때|요약)|아침\s*요약)/ },
  // 랭 데이터로 답할 수 없는 검색·조사(URL 없음): Claude 에게 맡기거나 claude.ai 에서 바로 묻기
  {
    intent: 'claude',
    tool: 'claude_ask',
    re: /(검색\s*(해|좀)|찾아\s*(줘|봐|주세요)|알아\s*봐\s*(줘|주세요)?|최신\s*(뉴스|소식|정보)|리뷰\s*(찾|알려|어때)|최저가|(조사|동향).{0,12}(해\s*줘|해줘|해\s*봐|부탁))/,
    args: (t) => (/https?:\/\//.test(t) ? null : { prompt: t }),
  },
];

export function parseIntent(raw: string, now: Date): Parsed {
  const text = raw.trim();
  const blocked = blockedReason(text);
  if (blocked) return { kind: 'blocked', reason: blocked, intent: 'blocked' };

  // 기억해: ○○ — 저장하지 않고 확인 카드만
  const mem = /^(?:랭아?,?\s*)?기억\s*해\s*(?:줘|둬|두세요|주세요)?\s*[:：,]?\s*(.+)$/.exec(text);
  if (mem && mem[1]!.trim().length > 1) return { kind: 'tool', tool: 'memory_propose', args: { text: mem[1]!.trim() }, intent: 'memory_save' };

  // 반복 루틴: "매일/평일/매주 …마다" + 요청. 목록·멈춤·삭제는 아래 규칙이 맡는다
  if (ROUTINE_RE.test(text) && /(알려|알림|보내|정리|챙겨|만들어|등록|해\s*줘|해줘|줘$|깨워)/.test(text) && !/(루틴|반복\s*알림).{0,12}(뭐|목록|보여|멈춰|중지|재개|삭제|지워|건너뛰|켜|꺼)/.test(text)) {
    return { kind: 'tool', tool: 'routine_create', args: { text }, intent: 'routine_create' };
  }

  // 랭 4.0: 생활 정보 수집·조회(좁은 규칙. 기억해:·루틴은 위에서 이미 처리)
  const life = lifeIntent(text);
  if (life) return { kind: 'tool', ...life };

  // 예약 알림: "알려줘/알림/깨워" + 해석 가능한 시각. 일정·계획·변화 조회("내일 일정 알려줘")는 제외
  if (/(알려\s*줘|알려\s*주세요|알림\s*(줘|해|맞춰)|리마인드|깨워\s*줘)/.test(text) && !/(일정|약속).{0,6}(잡아|등록)/.test(text) && !/((일정|스케줄|캘린더|할\s*일|계획|변화|루틴|실행\s*결과).{0,6}(알려|보여))/.test(text)) {
    const when = parseWhen(text, now);
    if (when) return { kind: 'tool', tool: 'reminder', args: { when: when.phrase, message: reminderMessage(text, when.phrase) }, intent: 'reminder' };
  }

  // 랭 3.0: 작업 제어·상태·목표·제안·기록·진단·복합 요청(기존 기능 단어가 섞이면 건너뛴다)
  const a3 = agentIntent(text);
  if (a3) return { kind: 'tool', ...a3 };

  for (const r of RULES) {
    if (!r.re.test(text)) continue;
    const args = r.args ? r.args(text) : {};
    if (args === null) continue;
    // Claude 맡기기: 실제 크롬이 필요한 말이면 크롬 도구(A3)로
    const tool = r.tool === 'claude_ask' && wantsChrome(text) ? 'claude_browse' : r.tool;
    return { kind: 'tool', tool, args, intent: r.intent };
  }
  return { kind: 'none' };
}

/** "회의 내일 3시로 옮겨줘" → 대상(query)·새 시각(when) */
function calendarChange(t: string): Record<string, unknown> {
  const to = /((?:(?:오늘|내일|낼|모레|다음\s*주)\s*)?(?:[일월화수목금토]요일\s*)?(?:\d{1,2}\s*월\s*\d{1,2}\s*일\s*)?(?:새벽|아침|오전|오후|저녁|밤)?\s*\d{1,2}\s*시(?:\s*(?:반|\d{1,2}\s*분))?)\s*(?:으로|로)/.exec(t);
  const rename = /[“"'](.+?)[”"']\s*(?:으로|로)\s*(?:제목|이름)/.exec(t);
  return { query: to ? t.slice(0, to.index).trim() || t : t, ...(to ? { when: to[1]!.trim() } : {}), ...(rename ? { title: rename[1] } : {}) };
}
