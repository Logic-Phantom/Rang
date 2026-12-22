// 작업 계획(랭 3.0 §2-4, §11). 순서: ① 규칙 템플릿(AI 0회) → ② 명시적 위임인데 템플릿이 없을 때만 Workers AI 계획(예산 80% 미만)
// → ③ 어떤 계획이든 기존 도구 레지스트리에 있는 도구·입력 스키마로만 검증. 없는 도구·A4 도구·임의 API 는 버린다.
import { logSafe } from '../privacy/policy';
import type { AppDeps, Env } from '../env';
import { getTool } from '../agent/tools/registry';
import { addUsage } from '../agent/repo';
import { budgetState } from '../agent/loop';
import { estimateNeurons, workersAiChat } from '../agent/providers/workersAi';
import { urlsIn } from '../research/compare';
import { claudeTarget } from '../claude/routine';
import { fromKst, kstParts } from '../lib/time';
import type { PlanInput, PlanStepInput } from './store';

/** 한 작업의 최대 단계(한 번 실행은 4단계, 나머지는 체크포인트에서 이어서) */
export const MAX_PLAN_STEPS = 8;

/** 계획에 넣을 수 있는 도구. 대화 전용(기억 카드·작업 제어·목표)이나 실제 크롬(A3)은 넣지 않는다 */
export const PLANNABLE = new Set([
  'about_me',
  'briefing_today',
  'weather',
  'fixed_cost',
  'market',
  'cheongyak',
  'holdings',
  'hq_status',
  'memory_recall',
  'daily_plan',
  'workflow_status',
  'changes_recent',
  'routine_list',
  'calendar_list',
  'calendar_free',
  'calendar_create',
  'calendar_update',
  'calendar_delete',
  'research',
  'research_compare',
  'handoff',
  'web_handoff',
  'call_script',
  'workflow_rerun',
  'claude_ask',
  'reminder',
]);

export interface PlanCheck {
  ok: boolean;
  steps: PlanStepInput[];
  dropped: { tool: string; reason: string }[];
}

/** 계획 검증: 레지스트리에 있고, 계획 가능하고, A4 가 아니고, 입력 스키마를 통과한 단계만 남긴다 */
export function validatePlan(steps: PlanStepInput[]): PlanCheck {
  const out: PlanStepInput[] = [];
  const dropped: PlanCheck['dropped'] = [];
  for (const s of steps.slice(0, MAX_PLAN_STEPS)) {
    const tool = getTool(s.tool);
    if (!tool) {
      dropped.push({ tool: s.tool, reason: '없는 도구' });
      continue;
    }
    if (tool.risk === 'A4') {
      dropped.push({ tool: s.tool, reason: '차단 등급' });
      continue;
    }
    if (!PLANNABLE.has(s.tool)) {
      dropped.push({ tool: s.tool, reason: '계획에 넣을 수 없는 도구' });
      continue;
    }
    const parsed = tool.input.safeParse(s.args ?? {});
    if (!parsed.success) {
      dropped.push({ tool: s.tool, reason: '입력값이 맞지 않음' });
      continue;
    }
    out.push({ title: (s.title || tool.label).slice(0, 60), tool: s.tool, args: parsed.data as Record<string, unknown>, runIf: s.runIf });
  }
  return { ok: out.length > 0, steps: out, dropped };
}

// ---------------- 규칙 템플릿 ----------------
/** "이번 주 안에" → 이번 주 일요일 23:59(KST), "오늘 안에" → 오늘 23:59 */
export function deadlineFrom(text: string, now: Date): string | null {
  const p = kstParts(now);
  if (/오늘\s*(안에|중|까지)/.test(text)) return fromKst(p.y, p.m, p.d, 23, 59).toISOString();
  if (/내일\s*(안에|까지)/.test(text)) return new Date(fromKst(p.y, p.m, p.d, 23, 59).getTime() + 86400_000).toISOString();
  if (/이번\s*주\s*(안에|중|까지|내)/.test(text)) return new Date(fromKst(p.y, p.m, p.d, 23, 59).getTime() + ((7 - p.dow) % 7) * 86400_000).toISOString();
  if (/이번\s*달\s*(안에|중|까지|내)/.test(text)) return new Date(fromKst(p.y, p.m + 1, 1, 0, 0).getTime() - 60_000).toISOString();
  return null;
}

/** 앞으로 올 토요일 오전 10시(KST). 오늘이 토요일이고 10시 전이면 오늘 */
export function nextSaturdayMorning(now: Date): string {
  const p = kstParts(now);
  const add = (6 - p.dow + 7) % 7 || (p.h < 10 ? 0 : 7);
  const d = new Date(fromKst(p.y, p.m, p.d, 10, 0).getTime() + add * 86400_000);
  const q = kstParts(d);
  return `${q.m}월 ${q.d}일 오전 10시`;
}

interface TemplateCtx {
  text: string;
  now: Date;
  urls: string[];
  runner: boolean;
}
export interface Template {
  type: string;
  re: RegExp;
  title: (c: TemplateCtx) => string;
  steps: (c: TemplateCtx) => PlanStepInput[];
}

const topicOf = (t: string) =>
  t
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/^(랭아?|랭),?\s*/, '')
    .replace(/(해\s*줘|해줘|해\s*주세요|부탁해|까지|좀)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);

/** 웹 정보를 모으는 단계: URL 이 있으면 안전 읽기 비교, 없고 PC 러너가 켜져 있으면 Claude(승인), 아니면 직접 찾도록 안내 */
function gatherSteps(c: TemplateCtx, what: string): PlanStepInput[] {
  if (c.urls.length) return [{ title: `${what} 공개 자료 비교`, tool: 'research_compare', args: { topic: topicOf(c.text) } }];
  if (c.runner) return [{ title: `${what} 웹에서 찾기(Claude)`, tool: 'claude_ask', args: { prompt: topicOf(c.text) } }];
  return [{ title: `${what} 직접 찾을 곳 안내`, tool: 'web_handoff', args: { title: `${what} 찾아보기`, purpose: topicOf(c.text), mode: 'search' } }];
}

export const TEMPLATES: Template[] = [
  {
    type: 'automation_check',
    re: /(자동화|워크플로|HQ|에이치큐).{0,24}(확인|점검|살펴|체크).{0,40}(실패|문제|해결|방안|원인|고쳐)/i,
    title: () => '자동화 상태 점검과 해결 방안',
    steps: () => [
      { title: 'HQ 운영 상태 확인', tool: 'hq_status', args: {} },
      { title: '최근 자동화 실행 결과 확인', tool: 'workflow_status', args: {} },
      { title: '최근 변화·장애 확인', tool: 'changes_recent', args: {} },
    ],
  },
  {
    type: 'week_schedule',
    re: /(이번\s*주|다음\s*주|이번\s*달)?\s*(일정|스케줄).{0,24}(확인|보고|살펴|체크).{0,30}(정리|중요|우선|챙길)/,
    title: (c) => (/다음\s*주/.test(c.text) ? '다음 주 일정 정리' : '이번 주 일정 정리'),
    steps: (c) => [
      { title: '캘린더 일정 확인', tool: 'calendar_list', args: { range: /다음\s*주/.test(c.text) ? '다음 주' : '이번 주' } },
      { title: '이번 주 할 일·놓치기 쉬운 일 정리', tool: 'daily_plan', args: { range: 'week' } },
    ],
  },
  {
    type: 'spending_review',
    re: /(지출|생활비|고정비|소비|구독료).{0,24}(분석|줄일|줄이|절약|아낄|아끼|점검|검토|방법)/,
    title: () => '지출 분석과 절약 방법',
    steps: () => [
      { title: '고정비·결제 예정 조회', tool: 'fixed_cost', args: {} },
      { title: '최근 고정비 변화 확인', tool: 'changes_recent', args: {} },
      { title: '지출 관련 기억 찾기', tool: 'memory_recall', args: {} },
      { title: '해지·변경 직접 진행 안내', tool: 'handoff', args: { topic: '구독 해지·요금제 변경 검토' } },
    ],
  },
  {
    type: 'project_review',
    re: /(프로젝트|앱|서비스|저장소|레포).{0,30}(문제|개선|분석|점검|검토).{0,40}(계획|방안|정리|세워)/,
    title: () => '프로젝트 문제점 분석과 개선 계획',
    steps: (c) => [
      { title: '내 프로젝트 자료 찾기', tool: 'about_me', args: { query: topicOf(c.text) } },
      { title: '프로젝트 관련 기억 찾기', tool: 'memory_recall', args: {} },
      { title: '자동화 실행 결과 확인', tool: 'workflow_status', args: {} },
      { title: '최근 변화·장애 확인', tool: 'changes_recent', args: {} },
    ],
  },
  {
    type: 'purchase_compare',
    re: /(제품|물건|가격|구매|살\s*만한|최저가|노트북|폰|이어폰).{0,30}(비교|찾아|알아|조건)/,
    title: () => '제품 비교와 구매 조건 정리',
    steps: (c) => [...gatherSteps(c, '제품'), { title: '공식 구매 페이지에서 직접 결정', tool: 'web_handoff', args: { title: '구매는 직접 결정', purpose: '가격·배송·조건을 확인하고 구매 여부를 직접 결정', mode: 'decide' } }],
  },
  {
    type: 'reservation_prep',
    re: /(예약|예매).{0,24}(준비|찾아|알아|할\s*만한|할만한|곳)/,
    title: () => '예약 후보 조사와 예약 준비',
    steps: (c) => [
      ...(/(오늘|내일|모레|[일월화수목금토]요일|\d{1,2}\s*시)/.test(c.text) ? [{ title: '그 시간 일정 비어 있는지 확인', tool: 'calendar_free', args: { when: c.text.slice(0, 60) } } as PlanStepInput] : []),
      ...gatherSteps(c, '예약 후보'),
      { title: '공식 예약 페이지에서 직접 예약', tool: 'web_handoff', args: { title: '예약은 직접 완료', purpose: '공식 예약 페이지에서 조건 확인 후 직접 예약하고 결과를 알려 주세요', mode: 'decide' } },
    ],
  },
  {
    type: 'research_apply',
    re: /(기술|자료|도구|라이브러리|방법).{0,24}(조사|알아보|찾아).{0,40}(적용|검토|정리|비교)/,
    title: () => '기술 조사와 적용 검토',
    steps: (c) => [...gatherSteps(c, '기술'), { title: '내 프로젝트 자료 찾기', tool: 'about_me', args: { query: topicOf(c.text) } }, { title: '관련 기억 찾기', tool: 'memory_recall', args: {} }],
  },
];

export function matchTemplate(text: string): Template | null {
  return TEMPLATES.find((t) => t.re.test(text)) ?? null;
}

/** 명시적 위임(템플릿이 없어도 작업으로 받는다): AI 계획 후보 */
export const DELEGATE_RE = /(작업으로\s*(맡|만들|등록|처리)|맡길게|맡아\s*줘|맡아서|끝까지\s*(처리|해|챙겨)|단계별로\s*(처리|진행|해))/;

/** 목표에서 온 일정 잡기(제안 수락): 빈 시간 확인 → 비어 있으면 일정 등록 카드(A3, 승인 후에만) */
export function goalSchedulePlan(goalTitle: string, now: Date, minutes = 120): PlanInput {
  const when = nextSaturdayMorning(now);
  return {
    title: `${goalTitle} 일정 잡기`,
    taskType: 'goal_schedule',
    steps: [
      { title: `${when} 비어 있는지 확인`, tool: 'calendar_free', args: { when, durationMin: minutes } },
      { title: `${goalTitle} ${minutes / 60}시간 일정 등록`, tool: 'calendar_create', args: { title: goalTitle.slice(0, 60), when, durationMin: minutes }, runIf: 'prev_ok' },
    ],
  };
}

export async function rulePlan(env: Env, deps: AppDeps, text: string, template: Template): Promise<PlanInput> {
  const now = deps.now();
  const c: TemplateCtx = { text, now, urls: urlsIn(text).slice(0, 5), runner: (await claudeTarget(env, now, 'web')) !== null };
  return { title: template.title(c), taskType: template.type, steps: validatePlan(template.steps(c)).steps, deadline: deadlineFrom(text, now) };
}

/** AI 계획: 예산 80% 미만이고 AI 가 있을 때만. 실패·예산 부족이면 null(호출한 쪽이 규칙으로 대체) */
export async function aiPlan(env: Env, deps: AppDeps, text: string): Promise<{ plan: PlanInput | null; reason: string | null }> {
  const now = deps.now();
  const budget = await budgetState(env, now);
  if (budget.saving) return { plan: null, reason: 'saving' };
  if (!env.AI) return { plan: null, reason: 'no_ai' };
  const runner = (await claudeTarget(env, now, 'web')) !== null;
  const tools = [...PLANNABLE]
    .filter((n) => runner || n !== 'claude_ask')
    .map((n) => getTool(n))
    .filter((t): t is NonNullable<typeof t> => !!t)
    .map((t) => `- ${t.name} (${t.risk}): ${t.description} · 입력 ${JSON.stringify((t.parameters as { properties?: unknown }).properties ?? {})}`)
    .join('\n');
  const system = [
    '너는 개인 비서 랭의 작업 계획기다. 사용자의 요청을 아래 도구만으로 실행할 단계 목록으로 나눈다.',
    '규칙: 아래 목록에 없는 도구·API 를 만들지 않는다. 결제·비밀번호·남에게 메시지는 계획에 넣지 않는다. 최대 6단계.',
    '출력은 JSON 하나만: {"title":"짧은 제목","steps":[{"title":"단계 이름","tool":"도구 이름","args":{...}}]}',
    '도구:',
    tools,
  ].join('\n');
  try {
    const res = await workersAiChat(env, [
      { role: 'system', content: system },
      { role: 'user', content: text.slice(0, 500) },
    ], null, { maxTokens: 700 });
    await addUsage(env.DB, now, { neurons: Math.ceil(res.usage.neurons ?? estimateNeurons(res.model, res.usage)) });
    const raw = /\{[\s\S]*\}/.exec(res.text)?.[0];
    if (!raw) return { plan: null, reason: 'invalid' };
    const j = JSON.parse(raw) as { title?: unknown; steps?: unknown };
    const steps = Array.isArray(j.steps) ? (j.steps as { title?: unknown; tool?: unknown; args?: unknown }[]).map((s) => ({ title: String(s.title ?? ''), tool: String(s.tool ?? ''), args: (s.args && typeof s.args === 'object' ? s.args : {}) as Record<string, unknown> })) : [];
    const checked = validatePlan(steps);
    if (!checked.ok) return { plan: null, reason: 'invalid' };
    return { plan: { title: String(j.title ?? '').slice(0, 60) || topicOf(text).slice(0, 40), taskType: 'ai_plan', steps: checked.steps, deadline: deadlineFrom(text, now) }, reason: null };
  } catch (err) {
    console.error('ai_plan_failed', logSafe((err as Error)?.message ?? String(err)));
    return { plan: null, reason: 'error' };
  }
}

/**
 * 요청 → 계획. 템플릿이 있으면 규칙, 없으면(명시적 위임일 때만) AI, 그것도 안 되면 최소 계획(기억 찾기 + 직접 진행 안내)으로라도
 * 작업을 남긴다(AI 계획 실패 → 규칙 기반 대체, §11).
 */
export async function planFor(env: Env, deps: AppDeps, text: string): Promise<{ plan: PlanInput; via: 'rules' | 'ai' | 'fallback' }> {
  const t = matchTemplate(text);
  if (t) return { plan: await rulePlan(env, deps, text, t), via: 'rules' };
  const ai = await aiPlan(env, deps, text);
  if (ai.plan) return { plan: ai.plan, via: 'ai' };
  const now = deps.now();
  return {
    via: 'fallback',
    plan: {
      title: topicOf(text).slice(0, 40) || '맡긴 일',
      taskType: 'fallback',
      deadline: deadlineFrom(text, now),
      steps: validatePlan([
        { title: '관련 기억 찾기', tool: 'memory_recall', args: {} },
        { title: '오늘 할 일과 함께 보기', tool: 'daily_plan', args: { range: 'today' } },
        { title: '직접 진행할 순서 정리', tool: 'web_handoff', args: { title: topicOf(text).slice(0, 30) || '맡긴 일', purpose: topicOf(text), mode: 'decide' } },
      ]).steps,
    },
  };
}
