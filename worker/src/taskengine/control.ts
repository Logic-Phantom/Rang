// 사용자 개입(랭 3.0 §2-6, §6): 멈춤·재개·취소·마지막 단계부터 다시·건너뛰기·다음 단계·직접 한 일 완료,
// 그리고 기존 승인 카드(tasks)와의 연결(승인 전 검증, 승인·거절 뒤 작업 이어 가기). 모든 처리는 task_id 기준.
import type { AgentTaskDto, AgentTaskSource } from '../../../shared/types';
import type { AppDeps, Env } from '../env';
import { all, run } from '../lib/db';
import { recordActivity } from '../activity/log';
import { memoryRejectReason } from '../agent/repo';
import { redact } from '../security/redact';
import { cancelJobForTask } from '../claude/jobs';
import { argsHash, createAgentTask, getAgentTask, getStep, getSteps, getTaskRow, saveCheckpoint, setStep, setVerify, stepByApproval, transition, type PlanInput, type StepRow } from './store';
import { closeLinkedApprovals, runTaskSlice } from './runner';
import { CONTROL_FROM, OPEN_STATUSES } from './states';

export class TaskControlError extends Error {
  constructor(
    message: string,
    readonly code: 'not_found' | 'conflict' | 'invalid' = 'conflict',
  ) {
    super(message);
  }
}

/** 새 작업 등록 → (원하면) 첫 조각 실행. 같은 요청(같은 멱등 키)을 두 번 받아도 작업은 하나 */
export async function startTask(env: Env, deps: AppDeps, input: { plan: PlanInput; request: string; source: AgentTaskSource; idempotencyKey: string; goalId?: string | null; runNow?: boolean; interactive?: boolean }): Promise<{ task: AgentTaskDto; created: boolean }> {
  const now = deps.now();
  const { id, created } = await createAgentTask(env.DB, now, { plan: input.plan, description: redact(input.request, 500), source: input.source, idempotencyKey: input.idempotencyKey, goalId: input.goalId ?? null });
  if (created) {
    await recordActivity(env.DB, now, { kind: 'task_created', actor: input.source === 'suggestion' || input.source === 'goal' ? 'rang' : 'user', taskId: id, goalId: input.goalId ?? null, summary: `작업 “${input.plan.title}” 등록(${input.source})` });
    await recordActivity(env.DB, now, { kind: 'task_planned', actor: 'rang', taskId: id, summary: `계획 ${input.plan.steps.length}단계: ${input.plan.steps.map((s) => s.title).join(' → ')}`.slice(0, 300) });
    if (input.runNow !== false) await runTaskSlice(env, deps, id, { interactive: input.interactive });
  }
  return { task: (await getAgentTask(env.DB, id))!, created };
}

/** 멱등 키: 같은 날 같은 요청 문장이면 같은 작업(재전송·두 번 누름 방지) */
export async function requestKey(text: string, now: Date, source: string): Promise<string> {
  return `${source}:${now.toISOString().slice(0, 10)}:${await argsHash(text.replace(/\s+/g, ' ').trim())}`;
}

async function mustTask(env: Env, id: string) {
  const t = await getTaskRow(env.DB, id);
  if (!t) throw new TaskControlError('없는 작업입니다.', 'not_found');
  return t;
}

export async function pauseTask(env: Env, deps: AppDeps, id: string, actor: 'user' | 'system' = 'user'): Promise<AgentTaskDto> {
  const t = await mustTask(env, id);
  if (!(await transition(env.DB, deps.now(), id, CONTROL_FROM.pause, 'paused', { next_run_at: null, lease_until: null }))) throw new TaskControlError(t.status === 'paused' ? '이미 멈춰 있어요.' : '지금 상태에서는 멈출 수 없어요.');
  await recordActivity(env.DB, deps.now(), { kind: 'task_paused', actor, taskId: id, summary: `“${t.title}” 멈춤` });
  return (await getAgentTask(env.DB, id))!;
}

export async function resumeTask(env: Env, deps: AppDeps, id: string, opts: { interactive?: boolean } = {}): Promise<AgentTaskDto> {
  const t = await mustTask(env, id);
  const now = deps.now();
  if (!(await transition(env.DB, now, id, CONTROL_FROM.resume, 'queued', { next_run_at: now.toISOString() }))) throw new TaskControlError(t.status === 'paused' ? '지금은 재개할 수 없어요.' : '멈춘 작업이 아니에요.');
  await recordActivity(env.DB, now, { kind: 'task_resumed', actor: 'user', taskId: id, summary: `“${t.title}” 재개(끝난 ${t.current_step}단계는 다시 하지 않음)` });
  await runTaskSlice(env, deps, id, { interactive: opts.interactive });
  return (await getAgentTask(env.DB, id))!;
}

/** 취소: 예정된 실행이 더 없도록 queued·대기 단계를 닫고, 연결된 승인 카드도 닫는다(취소 후 외부 실행 금지) */
export async function cancelTask(env: Env, deps: AppDeps, id: string): Promise<AgentTaskDto> {
  const t = await mustTask(env, id);
  const now = deps.now();
  if (!(await transition(env.DB, now, id, CONTROL_FROM.cancel, 'cancelled', { next_run_at: null, lease_until: null }))) throw new TaskControlError('이미 끝난 작업이에요.');
  await run(env.DB, `UPDATE agent_task_steps SET status = 'cancelled' WHERE task_id = ? AND status IN ('pending','waiting_approval','waiting_user')`, id);
  const cards = await all<{ approval_task_id: string }>(env.DB, `SELECT approval_task_id FROM agent_task_steps WHERE task_id = ? AND approval_task_id IS NOT NULL`, id);
  await closeLinkedApprovals(env, now, id, '작업을 취소해 닫음');
  for (const c of cards) await cancelJobForTask(env, now, c.approval_task_id).catch(() => undefined);
  await recordActivity(env.DB, now, { kind: 'task_cancelled', actor: 'user', taskId: id, summary: `“${t.title}” 취소` });
  return (await getAgentTask(env.DB, id))!;
}

/** "마지막 단계부터 다시 해": 실패한 단계(또는 끊겨 확인이 필요한 단계)를 대기로 돌려 그 단계부터. 끝난 단계는 다시 하지 않는다 */
export async function retryTask(env: Env, deps: AppDeps, id: string, opts: { interactive?: boolean } = {}): Promise<AgentTaskDto> {
  const t = await mustTask(env, id);
  const now = deps.now();
  const steps = await getSteps(env.DB, id);
  const target = steps.find((s) => s.status === 'failed') ?? steps.find((s) => s.status === 'waiting_user' && t.waiting_reason === 'confirm');
  if (!target) throw new TaskControlError('다시 할 단계가 없어요.');
  const from = t.status === 'failed' ? (['failed'] as const) : (['waiting_user'] as const);
  await setStep(env.DB, target.id, { status: 'pending', error: null }, ['failed', 'waiting_user']);
  if (!(await transition(env.DB, now, id, [...from], 'queued', { next_run_at: now.toISOString(), error_message: null, waiting_reason: null }))) throw new TaskControlError('지금 상태에서는 다시 할 수 없어요.');
  await run(env.DB, `UPDATE agent_tasks SET retry_count = retry_count + 1 WHERE id = ?`, id);
  await recordActivity(env.DB, now, { kind: 'step_retry', actor: 'user', taskId: id, stepId: target.id, tool: target.tool, summary: `“${target.title}”부터 다시` });
  await runTaskSlice(env, deps, id, { interactive: opts.interactive });
  return (await getAgentTask(env.DB, id))!;
}

/** 지금 단계 건너뛰기(대기·승인 대기·확인 필요·실패 단계). 승인 카드가 있으면 닫는다 */
export async function skipStep(env: Env, deps: AppDeps, id: string, opts: { interactive?: boolean } = {}): Promise<AgentTaskDto> {
  const t = await mustTask(env, id);
  if (!OPEN_STATUSES.includes(t.status) && t.status !== 'failed') throw new TaskControlError('이미 끝난 작업이에요.');
  const now = deps.now();
  const steps = await getSteps(env.DB, id);
  const cur = steps.find((s) => ['waiting_approval', 'waiting_user', 'failed'].includes(s.status)) ?? steps.find((s) => s.status === 'pending');
  if (!cur) throw new TaskControlError('건너뛸 단계가 없어요.');
  await setStep(env.DB, cur.id, { status: 'skipped', error: '사용자가 건너뜀', finished_at: now.toISOString() });
  if (cur.approval_task_id) await run(env.DB, `UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'awaiting_approval'`, now.toISOString(), cur.approval_task_id);
  await saveCheckpoint(env.DB, now, id);
  await recordActivity(env.DB, now, { kind: 'step_skipped', actor: 'user', taskId: id, stepId: cur.id, tool: cur.tool, summary: `“${cur.title}” 건너뜀(사용자)` });
  if (t.status !== 'paused') {
    await transition(env.DB, now, id, ['waiting_user', 'pending_approval', 'failed', 'queued'], 'queued', { next_run_at: now.toISOString(), waiting_reason: null, error_message: null });
    await runTaskSlice(env, deps, id, { interactive: opts.interactive });
  }
  return (await getAgentTask(env.DB, id))!;
}

/** 직접 한 단계를 끝냈다(로그인 확인·예약·구매 결정 등). 메모에 비밀번호·인증번호·긴 번호가 있으면 받지 않는다 */
export async function completeHandoff(env: Env, deps: AppDeps, id: string, note: string, opts: { interactive?: boolean } = {}): Promise<AgentTaskDto> {
  const t = await mustTask(env, id);
  const reject = note ? memoryRejectReason(note) : null;
  if (reject) throw new TaskControlError(reject.replace('기억하지', '받지'), 'invalid');
  const steps = await getSteps(env.DB, id);
  const cur = steps.find((s) => s.status === 'waiting_user');
  if (!cur || t.status !== 'waiting_user') throw new TaskControlError('직접 확인을 기다리는 단계가 없어요.');
  const now = deps.now();
  const clean = redact(note, 300);
  await setStep(env.DB, cur.id, { status: 'done', output_text: `${cur.output_text ?? ''}\n사용자 확인: ${clean || '완료'}`.trim().slice(0, 1500), finished_at: now.toISOString(), error: null }, ['waiting_user']);
  await saveCheckpoint(env.DB, now, id);
  await recordActivity(env.DB, now, { kind: 'handoff_done', actor: 'user', taskId: id, stepId: cur.id, summary: `“${cur.title}” 직접 완료${clean ? `: ${clean}` : ''}` });
  await transition(env.DB, now, id, ['waiting_user'], 'queued', { next_run_at: now.toISOString(), waiting_reason: null });
  await runTaskSlice(env, deps, id, { interactive: opts.interactive });
  return (await getAgentTask(env.DB, id))!;
}

/** "다음 단계 진행해": 기다리는 게 직접 확인이면 완료로, 대기 중이면 바로 실행. 승인 카드는 이 말로 승인하지 않는다 */
export async function advanceTask(env: Env, deps: AppDeps, id: string, opts: { interactive?: boolean } = {}): Promise<{ task: AgentTaskDto; note: string | null }> {
  const t = await mustTask(env, id);
  if (t.status === 'waiting_user' && t.waiting_reason === 'handoff') return { task: await completeHandoff(env, deps, id, '', opts), note: null };
  if (t.status === 'pending_approval') return { task: (await getAgentTask(env.DB, id))!, note: 'approval' };
  if (t.status === 'paused') return { task: await resumeTask(env, deps, id, opts), note: null };
  if (t.status === 'queued') {
    await run(env.DB, `UPDATE agent_tasks SET next_run_at = ? WHERE id = ? AND status = 'queued'`, deps.now().toISOString(), id);
    await runTaskSlice(env, deps, id, opts);
    return { task: (await getAgentTask(env.DB, id))!, note: null };
  }
  return { task: (await getAgentTask(env.DB, id))!, note: t.status };
}

// ---------------- 기존 승인 카드와의 연결 ----------------
/** 작업 단계에 딸린 승인 카드의 유효 시간. 지나면 다시 확인한다(오래된 카드로 외부 변경 금지) */
export const ENGINE_APPROVAL_TTL_MS = 24 * 3600_000;

/**
 * 승인 직전 검사(작업 단계 카드만): 작업이 취소·만료·멈춤이면, 카드가 오래됐으면, 카드 내용과 단계 인자가 다르면 실행하지 않는다.
 * 문제가 있으면 카드를 닫고 이유를 돌려준다. 작업과 무관한 카드는 null.
 */
export async function guardApproval(env: Env, now: Date, card: { id: string; plan_json: string; created_at: string }): Promise<string | null> {
  const step = await stepByApproval(env.DB, card.id);
  if (!step) return null;
  const task = await getTaskRow(env.DB, step.task_id);
  // 멈춘 작업: 카드는 그대로 두고 실행만 막는다(재개한 뒤 승인)
  if (task?.status === 'paused') return '작업이 멈춰 있어요. 작업을 재개한 뒤 승인해 주세요.';
  let why: string | null = null;
  if (!task || ['cancelled', 'expired', 'completed', 'failed'].includes(task.status)) why = '이 승인 카드의 작업이 이미 끝났거나 취소됐어요.';
  else if (step.status !== 'waiting_approval') why = '이 단계는 이미 처리됐어요.';
  else if (now.getTime() - new Date(card.created_at).getTime() > ENGINE_APPROVAL_TTL_MS) why = '승인 카드가 만료됐어요(24시간). 작업에서 “다시 시도”하면 새 카드를 만들어요.';
  else if ((await argsHash(JSON.parse(card.plan_json))) !== step.args_hash) why = '승인 카드 내용과 실행할 내용이 달라 실행하지 않았어요. 다시 확인해 주세요.';
  if (why) {
    await run(env.DB, `UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'awaiting_approval'`, now.toISOString(), card.id);
    if (step.status === 'waiting_approval') await setStep(env.DB, step.id, { status: 'failed', error: why }, ['waiting_approval']);
    if (task && ['pending_approval'].includes(task.status)) await transition(env.DB, now, task.id, ['pending_approval'], 'failed', { error_message: why, lease_until: null });
  }
  return why;
}

/** 승인·거절 뒤: 단계 결과를 남기고 작업을 이어 간다(승인과 실행의 연결 보존) */
export async function onApprovalResolved(env: Env, deps: AppDeps, cardId: string, outcome: { decision: 'approved' | 'rejected'; ok?: boolean; pending?: boolean; text?: string; voice?: boolean; verify?: { status: string; detail: string } }): Promise<AgentTaskDto | null> {
  const step = await stepByApproval(env.DB, cardId);
  if (!step) return null;
  const now = deps.now();
  if (step.status !== 'waiting_approval') {
    // 랭 4.1: 작업이 취소된 뒤 늦게 도착한 결과 → 실제로 일어난 효과만 기록하고, 후속 단계는 돌리지 않는다
    if (outcome.decision === 'approved' && ['cancelled', 'failed'].includes(step.status)) {
      await recordActivity(env.DB, now, { kind: 'late_result', actor: 'system', taskId: step.task_id, stepId: step.id, tool: step.tool, summary: `취소 뒤 도착한 결과 기록: “${step.title}” ${outcome.ok === false ? '실패' : '실행됨'}${outcome.verify ? `(${outcome.verify.status})` : ''} · 후속 단계 실행 안 함` });
      await run(env.DB, `UPDATE agent_task_steps SET output_text = ?, verify_status = ?, verify_detail = ? WHERE id = ?`, redact(`[취소 뒤 도착] ${outcome.text ?? ''}`, 1500), outcome.verify?.status ?? null, outcome.verify?.detail ?? null, step.id).catch(() => undefined);
    }
    return null;
  }
  const s: StepRow = step;
  if (outcome.decision === 'rejected') {
    await setStep(env.DB, s.id, { status: 'skipped', error: '사용자가 거절함', finished_at: now.toISOString() }, ['waiting_approval']);
    await setVerify(env, s.id, 'not_needed', '거절됨(실행 안 함)');
    await recordActivity(env.DB, now, { kind: 'rejected', actor: 'user', taskId: s.task_id, stepId: s.id, tool: s.tool, summary: `“${s.title}” 거절${outcome.voice ? '(음성)' : ''}` });
  } else {
    const ok = outcome.ok !== false;
    const text = outcome.pending ? `${outcome.text ?? ''}\n외부 실행 요청이 접수됐어요. 최종 결과는 작업함에서 추적해요.`.trim() : (outcome.text ?? '');
    await setStep(env.DB, s.id, { status: ok ? 'done' : 'failed', output_text: redact(text, 1500), output_json: JSON.stringify({ facts: { ok, pending: !!outcome.pending }, alert: !ok }), error: ok ? null : redact(text, 160), finished_at: now.toISOString() }, ['waiting_approval']);
    if (outcome.verify) await setVerify(env, s.id, outcome.verify.status, outcome.verify.detail);
    await recordActivity(env.DB, now, { kind: 'approved', actor: 'user', taskId: s.task_id, stepId: s.id, tool: s.tool, summary: `“${s.title}” 승인${outcome.voice ? '(음성)' : ''} → ${ok ? (outcome.pending ? '요청 접수' : '실행 완료') : '실행 실패'}` });
  }
  await saveCheckpoint(env.DB, now, s.task_id);
  await run(env.DB, `UPDATE agent_tasks SET approval_state = ? WHERE id = ?`, outcome.decision, s.task_id);
  const steps = await getSteps(env.DB, s.task_id);
  const failedStep = steps.find((x) => x.id === s.id && x.status === 'failed');
  // 랭 4.1: 의존성을 쓰는 작업에서 on_failure=block 이면 이 단계에 기대는 단계만 막고 나머지는 이어 간다
  const graphMode = steps.some((x) => x.depends_on != null);
  if (failedStep && !(graphMode && failedStep.on_failure !== 'stop')) {
    await transition(env.DB, now, s.task_id, ['pending_approval', 'paused'], 'failed', { error_message: `${s.seq}단계 “${s.title}” 실행 실패`, lease_until: null });
    return getAgentTask(env.DB, s.task_id);
  }
  if (await transition(env.DB, now, s.task_id, ['pending_approval'], 'queued', { next_run_at: now.toISOString(), waiting_reason: null })) {
    await runTaskSlice(env, deps, s.task_id, { interactive: true });
  }
  return getAgentTask(env.DB, s.task_id);
}

/** 단계 하나를 사람이 읽는 문장으로 */
export function stepLine(s: { seq: number; title: string; status: string }): string {
  const label: Record<string, string> = { pending: '대기', running: '진행 중', waiting_approval: '승인 대기', waiting_user: '직접 확인 필요', done: '완료', failed: '실패', skipped: '건너뜀', cancelled: '취소' };
  return `${s.seq}. ${s.title} — ${label[s.status] ?? s.status}`;
}

/** "지금 어디까지 했어?": DB 에 있는 단계 상태만으로 말한다(진행률을 지어내지 않음) */
export function describeTask(t: AgentTaskDto, detail = false): string {
  const done = t.steps.filter((s) => s.status === 'done' || s.status === 'skipped');
  const cur = t.steps.find((s) => ['running', 'waiting_approval', 'waiting_user', 'failed'].includes(s.status)) ?? t.steps.find((s) => s.status === 'pending');
  const next = cur ? t.steps.find((s) => s.seq > cur.seq && s.status === 'pending') : null;
  const head = `“${t.title}” ${t.steps.length}단계 중 ${done.length}단계 끝`;
  const parts = [head];
  if (done.length) parts.push(`끝낸 것: ${done.map((s) => s.title + (s.status === 'skipped' ? '(건너뜀)' : '')).join(', ')}`);
  if (cur) parts.push(`지금: ${cur.title}(${stepLine(cur).split(' — ')[1]})`);
  if (next) parts.push(`다음: ${next.title}`);
  if (t.status === 'paused') parts.push('작업은 멈춰 있어요. “계속해”라고 하면 이어서 해요.');
  if (t.status === 'completed' && t.summary) parts.push(detail ? t.summary : t.summary.split('\n').slice(0, 4).join('\n'));
  if (t.error && t.status === 'failed') parts.push(`실패 이유: ${t.error}`);
  if (detail) for (const s of t.steps.filter((x) => x.output && x.status === 'done')) parts.push(`— ${s.title}: ${(s.output ?? '').split('\n')[0]!.slice(0, 100)}`);
  return parts.join('\n');
}

export async function stepOf(env: Env, id: string) {
  return getStep(env.DB, id);
}
