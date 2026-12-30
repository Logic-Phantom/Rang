// 랭 3.0 도구: Task Engine(작업 등록·상태·제어) · 목표 · 선제적 제안 · 활동 기록 · 자기 진단 · 사용자에게 넘기는 웹 작업.
// 기존 도구는 그대로 두고 레지스트리에 "추가"만 한다. 위험 등급은 기존 A0~A4 정의를 따른다.
import { egress } from '../../privacy/policy';
import { z } from 'zod';
import type { AgentTaskDto, AgentTaskStatus, ChatEvent, SourceChip } from '../../../../shared/types';
import { fromKst, kstDay, kstParts } from '../../lib/time';
import { awaitingApprovals, getTask } from '../repo';
import { listActivity } from '../../activity/log';
import { checkUrl, FetchBlocked } from '../../research/safeFetch';
import { claudeAskUrl } from '../../claude/jobs';
import { runDiagnostics, diagnosticsText } from '../../diag/selfcheck';
import { categoryOf, createGoal, GoalError, goalTitle, listGoals, targetDateFrom } from '../../proactive/goals';
import { generateSuggestions, listSuggestions } from '../../proactive/suggestions';
import { planFor } from '../../taskengine/planner';
import { advanceTask, cancelTask, describeTask, pauseTask, requestKey, resumeTask, retryTask, skipStep, startTask, TaskControlError, completeHandoff } from '../../taskengine/control';
import { listAgentTasks } from '../../taskengine/store';
import { CONTROL_FROM, OPEN_STATUSES } from '../../taskengine/states';
import type { Json } from '../vault';
import { reminderCancel, reminderList } from './reminders';
import { say, type ToolContext, type ToolDef, type ToolOutput } from './types';

const TASKS_CHIP: SourceChip = { label: '작업함', href: '/tasks' };

/** 작업 카드와 함께, 단계가 만든 승인 카드·넘겨받기 카드를 대화에 바로 보여 준다 */
async function taskEvents(ctx: ToolContext, t: AgentTaskDto): Promise<ChatEvent[]> {
  const ev: ChatEvent[] = [{ type: 'agent_task', task: t }];
  const wait = t.steps.find((s) => s.status === 'waiting_approval' && s.approvalTaskId);
  if (wait) {
    const card = await getTask(ctx.env.DB, wait.approvalTaskId!);
    if (card && card.status === 'awaiting_approval') ev.push({ type: 'approval', task: card });
  }
  const hand = t.steps.find((s) => s.status === 'waiting_user' && s.handoff);
  if (hand?.handoff) ev.push({ type: 'handoff', title: hand.handoff.title, links: hand.handoff.links, checklist: hand.handoff.checklist, lead: '이 단계는 직접 해 주세요. 끝나면 작업함에서 “직접 완료”를 누르거나 “다 했어”라고 말해 주세요.' });
  return ev;
}

function statusLine(ctx: ToolContext, t: AgentTaskDto): string {
  switch (t.status) {
    case 'completed':
      return say(ctx, '모든 단계를 끝냈어요.', '모든 단계를 끝냈어.');
    case 'pending_approval':
      return say(ctx, '외부에 영향을 주는 단계라 승인을 기다리고 있어요.', '외부에 영향을 주는 단계라 승인 기다리는 중이야.');
    case 'waiting_user':
      return say(ctx, '직접 확인이 필요한 단계에서 기다리고 있어요.', '직접 확인이 필요한 단계에서 기다리는 중이야.');
    case 'queued':
      return say(ctx, '남은 단계는 이어서 진행할게요. 기다리지 않아도 돼요.', '남은 단계는 이어서 할게. 기다리지 않아도 돼.');
    case 'failed':
      return say(ctx, '중간에 실패했어요. “마지막 단계부터 다시 해”라고 하면 이어서 해요.', '중간에 실패했어. “마지막 단계부터 다시 해”라고 하면 이어서 할게.');
    case 'paused':
      return say(ctx, '멈춰 두었어요.', '멈춰 뒀어.');
    default:
      return '';
  }
}

// ---------------- A1: 작업 등록(복합 요청 → 계획 → 실행) ----------------
const createArgs = z.object({ text: z.string().min(2).max(500) });
export const taskCreate: ToolDef<z.infer<typeof createArgs>> = {
  name: 'task_create',
  label: '작업 등록',
  description: '여러 단계가 필요한 복합 요청을 작업으로 등록하고 기존 도구로 단계별 실행한다(중간 결과 저장, 외부 변경은 승인 후)',
  risk: 'A1',
  external: false,
  input: createArgs,
  parameters: { type: 'object', properties: { text: { type: 'string', description: '사용자 요청 그대로' } }, required: ['text'] },
  async run(ctx, args): Promise<ToolOutput> {
    const now = ctx.deps.now();
    const { plan, via } = await planFor(ctx.env, ctx.deps, args.text);
    if (!plan.steps.length) return { facts: { ok: false }, sensitive: [], text: say(ctx, '이 요청을 실행할 수 있는 도구 단계로 나누지 못했어요. 조금 더 구체적으로 말해 주세요.', '실행할 단계로 못 나눴어. 조금 더 구체적으로 말해 줘.'), sources: [] };
    const { task, created } = await startTask(ctx.env, ctx.deps, { plan, request: args.text, source: ctx.voice ? 'voice' : 'chat', idempotencyKey: await requestKey(args.text, now, 'chat'), interactive: true });
    const head = created
      ? say(ctx, `작업으로 등록했어요: ${task.title} (${task.totalSteps}단계${via === 'ai' ? ', AI 계획' : via === 'fallback' ? ', 기본 계획' : ''})`, `작업으로 등록했어: ${task.title} (${task.totalSteps}단계)`)
      : say(ctx, `같은 요청을 이미 작업으로 받았어요: ${task.title}`, `같은 요청은 이미 작업으로 받았어: ${task.title}`);
    return {
      facts: { ok: true, taskId: task.id, status: task.status, steps: task.totalSteps, done: task.currentStep },
      sensitive: [],
      text: [head, describeTask(task), statusLine(ctx, task)].filter(Boolean).join('\n'),
      sources: [TASKS_CHIP],
      events: await taskEvents(ctx, task),
      alert: task.status === 'failed',
    };
  },
};

// ---------------- 대상 작업 고르기 ----------------
type Pick = { task: AgentTaskDto } | { many: AgentTaskDto[] } | { none: true };
const CONTROL_WORDS = /(랭아?|작업|단계|지금|어디까지|했어|진행|상태|알려|줘|해|멈춰|잠깐|계속|취소|다시|마지막|부터|건너뛰|이거|그거|이건|나중에|번|좀|해줘|말해)/g;

export async function pickTask(ctx: ToolContext, query: string | undefined, statuses: AgentTaskStatus[]): Promise<Pick> {
  const list = await listAgentTasks(ctx.env.DB, { statuses, limit: 10 });
  if (!list.length) return { none: true };
  const q = query ?? '';
  const n = /(\d+)\s*번/.exec(q);
  if (n) {
    const hit = list[Number(n[1]) - 1];
    if (hit) return { task: hit };
  }
  const words = q
    .replace(CONTROL_WORDS, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/(은|는|이|가|을|를|의|도|만)$/, ''))
    .filter((w) => w.length >= 2);
  const matched = words.length ? list.filter((t) => words.some((w) => t.title.includes(w))) : [];
  if (matched.length === 1) return { task: matched[0]! };
  if (list.length === 1) return { task: list[0]! };
  return { many: matched.length > 1 ? matched : list };
}

function askWhich(ctx: ToolContext, many: AgentTaskDto[], verb: string): ToolOutput {
  return {
    facts: { ok: false, ambiguous: true, count: many.length },
    sensitive: [],
    text: [say(ctx, `어떤 작업을 ${verb}? 번호로 말해 주세요.`, `어떤 작업을 ${verb}? 번호로 말해 줘.`), ...many.slice(0, 5).map((t, i) => `${i + 1}번 — ${t.title} (${t.currentStep}/${t.totalSteps}단계)`)].join('\n'),
    sources: [TASKS_CHIP],
  };
}

const noneText = (ctx: ToolContext, what: string): ToolOutput => ({ facts: { ok: false, none: true }, sensitive: [], text: say(ctx, `${what} 작업이 없어요.`, `${what} 작업이 없어.`), sources: [TASKS_CHIP] });

/** "승인", "승인할 거 있어?": 말로 승인하지 않고 기다리는 카드를 다시 보여 준다 */
async function waitingApprovals(ctx: ToolContext): Promise<ToolOutput> {
  const rows = await awaitingApprovals(ctx.env.DB);
  if (!rows.length) return { facts: { count: 0 }, sensitive: [], text: say(ctx, '승인을 기다리는 일이 없어요.', '승인 기다리는 일 없어.'), sources: [TASKS_CHIP] };
  const cards = (await Promise.all(rows.slice(-3).map((r) => getTask(ctx.env.DB, r.id)))).flatMap((t) => (t ? [{ type: 'approval' as const, task: t }] : []));
  return {
    facts: { count: rows.length },
    sensitive: [],
    text: [say(ctx, `승인을 기다리는 일이 ${rows.length}건 있어요. 승인은 화면에서 직접 눌러 주세요.`, `승인 기다리는 일이 ${rows.length}건 있어. 승인은 화면에서 직접 눌러 줘.`), ...rows.slice(-5).map((r) => `— ${r.title}: ${r.what}`)].join('\n'),
    sources: [TASKS_CHIP],
    events: cards,
  };
}

// ---------------- A0: 작업 상태 ----------------
/** kind: 예약한 알림(reminder), 승인을 기다리는 일(approval). 없으면 진행 중인 작업 */
const statusArgs = z.object({ query: z.string().max(200).optional(), detail: z.boolean().optional(), kind: z.enum(['reminder', 'approval']).optional() });
export const taskStatus: ToolDef<z.infer<typeof statusArgs>> = {
  name: 'task_status',
  label: '작업 상태',
  description: '진행 중인 작업이 어디까지 했는지 저장된 상태 그대로 알려 준다. kind 를 reminder 로 하면 예약한 알림 목록, approval 로 하면 승인을 기다리는 일',
  risk: 'A0',
  external: false,
  input: statusArgs,
  parameters: { type: 'object', properties: { query: { type: 'string' }, detail: { type: 'boolean' }, kind: { type: 'string', enum: ['reminder', 'approval'] } } },
  async run(ctx, args): Promise<ToolOutput> {
    if (args.kind === 'reminder') return await reminderList(ctx, args.query ?? ctx.userText);
    if (args.kind === 'approval') return await waitingApprovals(ctx);
    let p = await pickTask(ctx, args.query ?? ctx.userText, OPEN_STATUSES);
    if ('none' in p) {
      // 열린 작업이 없으면 24시간 안에 끝난 작업
      const recent = (await listAgentTasks(ctx.env.DB, { statuses: ['completed', 'failed', 'cancelled'], limit: 5 })).filter((t) => ctx.deps.now().getTime() - new Date(t.lastActivityAt).getTime() < 86400_000);
      if (!recent.length) return noneText(ctx, '진행 중인');
      p = { task: recent[0]! };
    }
    if ('many' in p) {
      return { facts: { ok: true, count: p.many.length }, sensitive: [], text: [say(ctx, `진행 중인 작업이 ${p.many.length}개예요.`, `진행 중인 작업이 ${p.many.length}개야.`), ...p.many.slice(0, 5).map((t, i) => `${i + 1}번 — ${describeTask(t).split('\n').slice(0, 2).join(' · ')}`)].join('\n'), sources: [TASKS_CHIP], events: p.many.slice(0, 3).map((t) => ({ type: 'agent_task' as const, task: t })) };
    }
    const t = p.task;
    return { facts: { ok: true, taskId: t.id, status: t.status, done: t.currentStep, total: t.totalSteps }, sensitive: [], text: [describeTask(t, args.detail || /지금까지|뭐\s*했/.test(ctx.userText)), statusLine(ctx, t)].filter(Boolean).join('\n'), sources: [TASKS_CHIP], events: [{ type: 'agent_task', task: t }] };
  },
};

// ---------------- A1: 작업 제어 ----------------
const OPS = ['pause', 'resume', 'cancel', 'retry', 'skip', 'next', 'later', 'done'] as const;
const controlArgs = z.object({ op: z.enum(OPS), query: z.string().max(200).optional(), note: z.string().max(300).optional(), kind: z.literal('reminder').optional() });
const OP_FROM: Record<(typeof OPS)[number], AgentTaskStatus[]> = {
  pause: CONTROL_FROM.pause,
  later: CONTROL_FROM.pause,
  resume: CONTROL_FROM.resume,
  cancel: CONTROL_FROM.cancel,
  retry: ['failed', 'waiting_user'],
  skip: ['waiting_user', 'pending_approval', 'failed', 'queued', 'paused'],
  next: ['waiting_user', 'pending_approval', 'queued', 'paused'],
  done: ['waiting_user'],
};
const OP_VERB: Record<(typeof OPS)[number], [string, string]> = {
  pause: ['멈출까요', '멈출까'],
  later: ['미룰까요', '미룰까'],
  resume: ['이어서 할까요', '이어서 할까'],
  cancel: ['취소할까요', '취소할까'],
  retry: ['다시 할까요', '다시 할까'],
  skip: ['건너뛸까요', '건너뛸까'],
  next: ['진행할까요', '진행할까'],
  done: ['완료로 할까요', '완료로 할까'],
};
const OP_NONE: Record<(typeof OPS)[number], string> = { pause: '멈출', later: '미룰', resume: '멈춰 둔', cancel: '취소할', retry: '다시 할', skip: '건너뛸 단계가 있는', next: '진행할', done: '직접 확인을 기다리는' };

export const taskControl: ToolDef<z.infer<typeof controlArgs>> = {
  name: 'task_control',
  label: '작업 제어',
  description: '작업 멈추기·이어 하기·취소·마지막 단계부터 다시·이 단계 건너뛰기·다음 단계 진행·직접 한 단계 완료(승인은 하지 않음)',
  risk: 'A1',
  external: false,
  input: controlArgs,
  parameters: { type: 'object', properties: { op: { type: 'string', enum: [...OPS] }, query: { type: 'string' }, note: { type: 'string' }, kind: { type: 'string', enum: ['reminder'], description: '예약한 알림을 취소할 때만' } }, required: ['op'] },
  async run(ctx, args): Promise<ToolOutput> {
    if (args.kind === 'reminder' && args.op === 'cancel') return await reminderCancel(ctx, args.query ?? ctx.userText);
    const p = await pickTask(ctx, args.query ?? ctx.userText, OP_FROM[args.op]);
    if ('none' in p) return noneText(ctx, OP_NONE[args.op]);
    if ('many' in p) return askWhich(ctx, p.many, say(ctx, OP_VERB[args.op][0], OP_VERB[args.op][1]));
    const id = p.task.id;
    const opts = { interactive: true };
    try {
      let t: AgentTaskDto;
      let msg: string;
      switch (args.op) {
        case 'pause':
        case 'later':
          t = await pauseTask(ctx.env, ctx.deps, id);
          msg = say(ctx, `“${t.title}” 멈췄어요. 끝낸 ${t.currentStep}단계는 그대로 두고, “계속해”라고 하면 이어서 해요.`, `“${t.title}” 멈췄어. “계속해”라고 하면 이어서 할게.`);
          break;
        case 'resume':
          t = await resumeTask(ctx.env, ctx.deps, id, opts);
          msg = say(ctx, `“${t.title}” 이어서 진행했어요.`, `“${t.title}” 이어서 했어.`);
          break;
        case 'cancel':
          t = await cancelTask(ctx.env, ctx.deps, id);
          msg = say(ctx, `“${t.title}” 취소했어요. 기다리던 승인 카드도 닫았고, 더 실행하지 않아요.`, `“${t.title}” 취소했어. 승인 카드도 닫았어.`);
          break;
        case 'retry':
          t = await retryTask(ctx.env, ctx.deps, id, opts);
          msg = say(ctx, `“${t.title}” 실패한 단계부터 다시 했어요(끝난 단계는 다시 하지 않음).`, `“${t.title}” 실패한 단계부터 다시 했어.`);
          break;
        case 'skip':
          t = await skipStep(ctx.env, ctx.deps, id, opts);
          msg = say(ctx, '그 단계는 건너뛰었어요.', '그 단계는 건너뛰었어.');
          break;
        case 'done':
          t = await completeHandoff(ctx.env, ctx.deps, id, args.note ?? '', opts);
          msg = say(ctx, '직접 한 단계를 완료로 기록했어요(제가 직접 확인한 건 아니에요).', '직접 한 단계를 완료로 기록했어(내가 확인한 건 아니야).');
          break;
        case 'next': {
          const r = await advanceTask(ctx.env, ctx.deps, id, opts);
          t = r.task;
          msg = r.note === 'approval' ? say(ctx, '다음 단계는 승인이 필요해요. 카드에서 승인해 주세요(이 말로는 승인하지 않아요).', '다음 단계는 승인이 필요해. 카드에서 승인해 줘.') : say(ctx, '다음 단계를 진행했어요.', '다음 단계 진행했어.');
          break;
        }
      }
      return { facts: { ok: true, taskId: t.id, status: t.status }, sensitive: [], text: [msg, describeTask(t), statusLine(ctx, t)].filter(Boolean).join('\n'), sources: [TASKS_CHIP], events: await taskEvents(ctx, t) };
    } catch (err) {
      if (err instanceof TaskControlError) return { facts: { ok: false }, sensitive: [], text: err.message, sources: [TASKS_CHIP] };
      throw err;
    }
  },
};

// ---------------- 목표 ----------------
const goalArgs = z.object({ text: z.string().min(2).max(300) });
export const goalCreate: ToolDef<z.infer<typeof goalArgs>> = {
  name: 'goal_create',
  label: '목표 등록',
  description: '장기 목표를 등록하고 기본 단계를 만든다(진행률은 끝낸 단계로만 계산)',
  risk: 'A1',
  external: false,
  input: goalArgs,
  parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  async run(ctx, args): Promise<ToolOutput> {
    const now = ctx.deps.now();
    try {
      const title = goalTitle(args.text);
      const g = await createGoal(ctx.env.DB, now, { title, category: categoryOf(args.text), targetDate: targetDateFrom(args.text, now), description: '' });
      return {
        facts: { ok: true, goalId: g.id, steps: g.steps.length },
        sensitive: [],
        text: [say(ctx, `목표로 등록했어요: ${g.title}${g.targetDate ? ` (${g.targetDate}까지)` : ''}`, `목표로 등록했어: ${g.title}${g.targetDate ? ` (${g.targetDate}까지)` : ''}`), say(ctx, '먼저 이렇게 나눠 봤어요(설정 → 목표에서 고칠 수 있어요):', '이렇게 나눠 봤어(설정 → 목표에서 고칠 수 있어):'), ...g.steps.map((s) => `${s.seq}. ${s.title}`), say(ctx, '진행률은 끝낸 단계로만 계산해요. 오래 멈추면 먼저 일정 잡기를 제안할게요.', '진행률은 끝낸 단계로만 계산해. 오래 멈추면 먼저 제안할게.')].join('\n'),
        sources: [{ label: '설정·목표', href: '/settings#goals' }],
      };
    } catch (err) {
      if (err instanceof GoalError) return { facts: { ok: false }, sensitive: [], text: err.message, sources: [] };
      throw err;
    }
  },
};

export const goalList: ToolDef = {
  name: 'goal_list',
  label: '목표 보기',
  description: '등록한 목표와 진행률(끝낸 단계 / 전체 단계), 다음 단계',
  risk: 'A0',
  external: false,
  input: z.object({}).strict(),
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  async run(ctx): Promise<ToolOutput> {
    const goals = await listGoals(ctx.env.DB, { statuses: ['active', 'paused'] });
    if (!goals.length) return { facts: { count: 0 }, sensitive: [], text: say(ctx, '등록한 목표가 없어요. “목표: 올해 안에 자격증 따기”처럼 말해 주세요.', '등록한 목표가 없어. “목표: 올해 안에 자격증 따기”처럼 말해 줘.'), sources: [] };
    return {
      facts: { count: goals.length, goals: goals.map((g) => ({ title: g.title, done: g.progress?.done ?? 0, total: g.progress?.total ?? 0 })) },
      sensitive: [],
      text: goals.map((g) => `— ${g.title}: ${g.progress ? `${g.progress.done}/${g.progress.total}단계` : '단계 없음'}${g.targetDate ? ` · ${g.targetDate}까지` : ''}${g.nextAction ? ` · 다음: ${g.nextAction}` : ''}${g.status === 'paused' ? ' · 멈춤' : ''}`).join('\n'),
      sources: [{ label: '설정·목표', href: '/settings#goals' }],
    };
  },
};

// ---------------- A0: 제안 ----------------
export const suggestionList: ToolDef = {
  name: 'suggestion_list',
  label: '제안',
  description: '목표·작업·자동화 실패·고정비 변화에서 계산한 선제적 제안과 그 근거',
  risk: 'A0',
  external: false,
  input: z.object({}).strict(),
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  async run(ctx): Promise<ToolOutput> {
    await generateSuggestions(ctx.env, ctx.deps);
    const why = /(근거|왜|이유)/.test(ctx.userText);
    const list = why ? await listSuggestions(ctx.env.DB, { limit: 5 }) : await listSuggestions(ctx.env.DB, { open: true, limit: 5 });
    if (!list.length) return { facts: { count: 0 }, sensitive: [], text: say(ctx, '지금은 드릴 제안이 없어요. 있는 데이터에서 근거가 생기면 콘솔에 먼저 보여 드릴게요.', '지금은 제안할 게 없어.'), sources: [] };
    return {
      facts: { count: list.length },
      sensitive: [],
      text: list.map((s) => `— ${s.title}\n  근거: ${s.reason}`).join('\n'),
      sources: [TASKS_CHIP],
    };
  },
};

// ---------------- A0: 활동 기록 ----------------
const activityArgs = z.object({ range: z.enum(['today', 'failed', 'approved', 'suggestions', 'goals_done', 'recent']) });
export const activityQuery: ToolDef<z.infer<typeof activityArgs>> = {
  name: 'activity_query',
  label: '활동 기록',
  description: '랭이 실행한 일·실패한 작업·승인했던 작업·제안 근거·완료한 목표 기록(가린 요약)',
  risk: 'A0',
  external: false,
  input: activityArgs,
  parameters: { type: 'object', properties: { range: { type: 'string', enum: ['today', 'failed', 'approved', 'suggestions', 'goals_done', 'recent'] } }, required: ['range'] },
  async run(ctx, args): Promise<ToolOutput> {
    const now = ctx.deps.now();
    const p = kstParts(now);
    const todayStart = fromKst(p.y, p.m, p.d).toISOString();
    const since30 = new Date(now.getTime() - 30 * 86400_000).toISOString();
    let rows;
    let head: string;
    switch (args.range) {
      case 'today':
        rows = await listActivity(ctx.env.DB, { since: todayStart, kinds: ['task_created', 'step_done', 'approved', 'rejected', 'task_completed', 'task_failed', 'handoff_done', 'goal_step_done'], limit: 20 });
        head = say(ctx, `오늘(${kstDay(now)}) 실행한 일이에요.`, `오늘(${kstDay(now)}) 실행한 일이야.`);
        break;
      case 'failed':
        rows = await listActivity(ctx.env.DB, { since: since30, kinds: ['task_failed', 'step_failed', 'step_retry'], limit: 10 });
        head = say(ctx, '최근 30일 실패 기록이에요.', '최근 30일 실패 기록이야.');
        break;
      case 'approved':
        rows = await listActivity(ctx.env.DB, { since: since30, kinds: ['approved', 'rejected'], limit: 10 });
        head = say(ctx, '최근 30일 승인·거절 기록이에요(작업 단계 카드).', '최근 30일 승인·거절 기록이야.');
        break;
      case 'suggestions':
        rows = await listActivity(ctx.env.DB, { since: since30, kinds: ['suggestion_created', 'suggestion_accepted', 'suggestion_dismissed'], limit: 10 });
        head = say(ctx, '제안과 그 근거예요.', '제안과 근거야.');
        break;
      case 'goals_done': {
        const start = fromKst(p.m === 1 ? p.y - 1 : p.y, p.m === 1 ? 12 : p.m - 1, 1).toISOString();
        rows = await listActivity(ctx.env.DB, { since: start, until: fromKst(p.y, p.m, 1).toISOString(), kinds: ['goal_done'], limit: 20 });
        head = say(ctx, '지난달 달성한 목표예요.', '지난달 달성한 목표야.');
        break;
      }
      default:
        rows = await listActivity(ctx.env.DB, { limit: 15 });
        head = say(ctx, '최근 활동이에요.', '최근 활동이야.');
    }
    // 기존 승인 카드(작업과 무관한 것)의 승인 기록도 함께: audit_log 는 이미 원문 없이 도구 이름만 남긴다
    if (args.range === 'approved') {
      const { all } = await import('../../lib/db');
      const audits = await all<{ at: string; action: string; target: string | null; detail: string | null }>(ctx.env.DB, `SELECT at, action, target, detail FROM audit_log WHERE action LIKE 'task.approve%' AND at >= ? ORDER BY at DESC LIMIT 10`, since30);
      const titles = await Promise.all(audits.map(async (a) => (a.target ? ((await getTask(ctx.env.DB, a.target))?.title ?? a.detail) : a.detail)));
      const extra = audits.map((a, i) => ({ at: a.at, summary: `${titles[i] ?? '작업'} 승인${a.action.endsWith('voice') ? '(음성)' : ''}` }));
      const seen = new Set(rows.map((r) => r.summary));
      for (const e of extra) if (![...seen].some((s) => s.includes(e.summary.split(' 승인')[0] ?? ''))) rows.push({ id: 0, at: e.at, kind: 'approved', actor: 'user', taskId: null, goalId: null, suggestionId: null, tool: null, summary: e.summary });
      rows.sort((a, b) => b.at.localeCompare(a.at));
    }
    if (!rows.length) return { facts: { count: 0 }, sensitive: [], text: say(ctx, '해당하는 기록이 없어요.', '해당하는 기록이 없어.'), sources: [TASKS_CHIP] };
    const hm = (iso: string) => {
      const q = kstParts(new Date(iso));
      return `${q.m}/${q.d} ${String(q.h).padStart(2, '0')}:${String(q.min).padStart(2, '0')}`;
    };
    return { facts: { count: rows.length } as Json, sensitive: [], text: [head, ...rows.slice(0, 12).map((r) => `— ${hm(r.at)} ${r.summary}`)].join('\n'), sources: [TASKS_CHIP] };
  },
};

// ---------------- A0: 자기 진단 ----------------
export const systemCheck: ToolDef = {
  name: 'system_check',
  label: '상태 점검',
  description: '랭 자신의 상태 점검(Workers·D1·DO·알람·AI·캘린더·GitHub·HQ·브리핑·카카오·푸시). 비밀값은 보이지 않고 위험한 복구는 하지 않는다',
  risk: 'A0',
  external: false,
  input: z.object({}).strict(),
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  async run(ctx): Promise<ToolOutput> {
    const d = await runDiagnostics(ctx.env, ctx.deps, 'full');
    return { facts: { overall: d.overall, checks: d.checks.map((c) => ({ key: c.key, state: c.state })) } as unknown as Json, sensitive: [], text: diagnosticsText(d), sources: [{ label: '설정·시스템 상태', href: '/settings#system' }], alert: d.overall !== 'healthy' };
  },
};

// ---------------- A1: 사용자에게 넘기는 웹 작업(TYPE C) ----------------
const handoffArgs = z.object({ title: z.string().min(1).max(60), purpose: z.string().max(300).default(''), url: z.string().max(2000).optional(), mode: z.enum(['login', 'decide', 'search']).default('decide') });
export const webHandoff: ToolDef<z.infer<typeof handoffArgs>> = {
  name: 'web_handoff',
  label: '직접 진행 안내',
  description: '로그인·결제·예약 확정처럼 랭이 하지 않는 웹 단계를 사용자에게 넘긴다: 공식 링크·할 일·필요한 정보. 비밀번호·인증번호는 받지 않는다',
  risk: 'A1',
  external: false,
  input: handoffArgs,
  parameters: { type: 'object', properties: { title: { type: 'string' }, purpose: { type: 'string' }, url: { type: 'string' }, mode: { type: 'string', enum: ['login', 'decide', 'search'] } }, required: ['title'] },
  async run(ctx, args): Promise<ToolOutput> {
    const links: SourceChip[] = [];
    let note = '';
    if (args.url) {
      try {
        // 사용자에게 줄 링크도 안전 검사: https/http 공개 주소만(내부망·localhost·메타데이터 주소 금지)
        const u = checkUrl(args.url);
        links.push({ label: `열기·${u.hostname}`, href: u.toString() });
      } catch (err) {
        note = err instanceof FetchBlocked ? err.message : '링크를 열 수 없는 주소예요.';
      }
    }
    if (args.mode === 'search' && args.purpose) {
      // 랭 4.1: 개인 내용이 섞인 검색어는 URL 에 넣지 않는다
      if (egress('url_query', args.purpose).allowed) links.push({ label: '웹에서 검색', href: `https://www.google.com/search?q=${encodeURIComponent(args.purpose.slice(0, 120))}` });
      links.push({ label: 'claude.ai 에서 묻기', href: claudeAskUrl(args.purpose.slice(0, 300)) });
    }
    const checklist =
      args.mode === 'login'
        ? ['링크를 열고 직접 로그인하세요(비밀번호·인증번호는 랭에게 알려 주지 마세요)', args.purpose ? `확인할 것: ${args.purpose}` : '필요한 화면을 확인하세요', '끝나면 “직접 완료”로 결과를 짧게 알려 주세요']
        : args.mode === 'search'
          ? ['공식 사이트를 먼저 확인하세요', '비교할 페이지 주소를 1~5개 알려 주면 안전하게 읽어 비교해요', '끝나면 “직접 완료”를 눌러 주세요']
          : ['공식 페이지에서 가격·배송·조건·환불 규정을 확인하세요', '결제·예약 확정은 직접 하세요(랭은 하지 않아요)', '끝나면 “직접 완료”로 결과를 알려 주세요. 확인 전에는 완료로 표시하지 않아요'];
    return {
      facts: { ok: true, mode: args.mode, links: links.length },
      sensitive: [],
      text: [say(ctx, `“${args.title}”은(는) 직접 진행해 주세요.`, `“${args.title}”은(는) 직접 해 줘.`), args.purpose, note].filter(Boolean).join(' '),
      sources: links,
      events: [{ type: 'handoff', title: args.title, links, checklist }],
    };
  },
};

export const AGENT3_TOOLS = [taskCreate, taskStatus, taskControl, goalCreate, goalList, suggestionList, activityQuery, systemCheck, webHandoff];
