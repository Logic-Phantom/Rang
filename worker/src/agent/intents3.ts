// 랭 3.0 규칙 의도: 작업 제어·상태, 목표, 제안, 활동 기록, 자기 진단, 복합 요청 위임.
// 기존 규칙(parser.ts RULES)보다 먼저 보되, 다른 기능 단어가 섞인 말은 건드리지 않는다(기존 발화 회귀 보존).
import { DELEGATE_RE, matchTemplate } from '../taskengine/planner';

export type Intent3 = { tool: string; args: Record<string, unknown>; intent: string };

const LEAD = String.raw`^(?:랭아?,?\s*)?`;
/** 이 단어가 있으면 작업 제어·상태 말이 아니다(루틴·일정·HQ 등 기존 기능) */
const OTHER_DOMAIN = /(루틴|반복\s*알림|일정|약속|회의|미팅|캘린더|HQ|에이치큐|워크플로|자동화|브리핑|청약|주식|구독|해지|예매|알림\s*(꺼|켜))/i;
const TASK_WORD = /(작업|단계|그거|이거|그\s*일|맡긴\s*(거|일))/;

function controlOp(t: string): string | null {
  if (new RegExp(`${LEAD}(잠깐\\s*)?(멈춰|멈춰\\s*줘|중지해|일시\\s*정지해?)\\s*[.!]?$`).test(t) || (TASK_WORD.test(t) && /(멈춰|중지|일시\s*정지)/.test(t))) return 'pause';
  if (/(이건|그건|이거|그거)\s*나중에\s*(해|하자|할게|해\s*줘)/.test(t)) return 'later';
  if (/(마지막|실패한)\s*단계부터\s*(다시|재시도)/.test(t) || (TASK_WORD.test(t) && /다시\s*(해|시도|돌려)/.test(t))) return 'retry';
  if (/(이|그|이번)\s*단계.{0,6}(건너뛰|넘어가|스킵|빼)/.test(t)) return 'skip';
  if (/다음\s*단계.{0,4}(진행|해|가|넘어가)/.test(t)) return 'next';
  if (/(직접\s*(했어|완료했|처리했|끝냈)|(그|이)\s*단계.{0,4}(다\s*)?(했어|끝냈어))/.test(t)) return 'done';
  if (new RegExp(`${LEAD}(계속\\s*(해(?=\\s*(?:봐|줘|주세요)?\\s*[.!~]*$)|진행|하자)|이어서\\s*(해|진행|하자))`).test(t) || (TASK_WORD.test(t) && /(재개|이어서|계속)/.test(t))) return 'resume';
  if (new RegExp(`${LEAD}취소\\s*해(\\s*줘)?\\s*[.!]?$`).test(t) || (/작업/.test(t) && /취소/.test(t))) return 'cancel';
  return null;
}

export function agentIntent(text: string): Intent3 | null {
  const t = text.trim();

  // "다음부터는 ○○ 해 줘" → 선호 기억 제안(확인 카드만)
  const pref = /^(?:랭아?,?\s*)?다음(?:부터|번부터)는?\s*(.{2,200})$/.exec(t);
  if (pref) return { tool: 'memory_propose', args: { text: pref[1]!.trim() }, intent: 'memory_save' };

  // 자기 진단
  if (/((랭|너|네|시스템|서버)\s*(의\s*)?(상태|연결).{0,4}(점검|확인|체크|진단)|자가\s*진단|상태\s*점검|어디\s*고장|연결\s*(상태\s*)?점검)/.test(t) && !/(HQ|에이치큐|워크플로|자동화|작업)/i.test(t)) return { tool: 'system_check', args: {}, intent: 'system_check' };

  // 활동 기록
  if (/(지난달|저번\s*달).{0,12}(완료|달성|끝낸).{0,4}목표/.test(t)) return { tool: 'activity_query', args: { range: 'goals_done' }, intent: 'activity' };
  if (/(제안(?!서)|추천).{0,8}(근거|이유|왜)|왜\s*(그걸|그거|이걸)?\s*제안/.test(t)) return { tool: 'suggestion_list', args: {}, intent: 'suggestions' };
  if (/실패한\s*(작업|일|거).{0,6}(뭐|보여|알려|있|목록)/.test(t)) return { tool: 'activity_query', args: { range: 'failed' }, intent: 'activity' };
  if (/(승인(했던|한)|허락한)\s*(작업|거|것|일)/.test(t)) return { tool: 'activity_query', args: { range: 'approved' }, intent: 'activity' };
  if (/(오늘|방금|최근).{0,6}(네가|너가|랭이)?\s*(실행한|처리한|한)\s*(일|거|것|작업)/.test(t) && /(네가|너가|랭이|실행한|처리한)/.test(t)) return { tool: 'activity_query', args: { range: /오늘/.test(t) ? 'today' : 'recent' }, intent: 'activity' };

  // 목표
  if (/목표(?!\s*(?:주가|가격|가\b|가는|가가)).{0,8}(보여|알려|뭐|목록|진행률|어디까지|어때|있어|어떻게\s*(돼|되))/.test(t) && !/(목표로|목표\s*[:：])/.test(t)) return { tool: 'goal_list', args: {}, intent: 'goal_list' };
  if (/^(?:랭아?,?\s*)?목표\s*[:：]\s*\S/.test(t) || /(목표로\s*(등록|잡아|세워|삼)|목표\s*(등록|추가|세워|만들어))/.test(t) || /(올해|내년|이번\s*달|연말|\d{1,2}\s*월)\s*(안에|까지|중에).{2,40}(고\s*싶|할\s*거야|해\s*낼\s*거야)/.test(t)) {
    return { tool: 'goal_create', args: { text: t }, intent: 'goal_create' };
  }

  // 제안
  if (/(제안(?!서)|챙겨\s*줄).{0,6}(있어|뭐|보여|알려|할\s*거)|먼저\s*알려\s*줄\s*(거|것)/.test(t)) return { tool: 'suggestion_list', args: {}, intent: 'suggestions' };

  // 작업 상태
  if (!OTHER_DOMAIN.test(t) && /(지금\s*어디까지|지금까지\s*뭐\s*했|작업\s*(상태|어디까지|진행|현황|목록)|진행\s*상황|진행\s*중인\s*(작업|거|일)|맡긴\s*(거|일|작업).{0,6}(어떻게|어디까지|상태)|^(?:랭아?,?\s*)?상태\s*알려\s*줘)/.test(t)) {
    return { tool: 'task_status', args: { query: t }, intent: 'task_status' };
  }

  // 작업 제어(짧은 말·음성)
  if (!OTHER_DOMAIN.test(t)) {
    const op = controlOp(t);
    if (op) return { tool: 'task_control', args: { op, query: t }, intent: `task_${op}` };
  }

  // 복합 요청 → 작업으로 받는다: 명시적 위임, 또는 여러 단계를 요구하는 템플릿 문장
  if (DELEGATE_RE.test(t) || (matchTemplate(t) && multiStep(t))) return { tool: 'task_create', args: { text: t }, intent: 'task_create' };
  return null;
}

/** 두 가지 이상을 이어서 하라는 말인가("확인하고 … 정리해 줘", "찾아서 … 비교") */
export function multiStep(t: string): boolean {
  return /(하고|해서|한\s*(뒤|다음|후)|하고\s*나서|그리고|다음에|해\s*보고|보고|살펴보고|찾아서|알아보고|확인해서|분석해서|분석하고|조사하고|조사해서|정리하고)\s*\S/.test(t) && t.length >= 14;
}
