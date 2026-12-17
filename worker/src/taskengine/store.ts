// Task Engine 저장소: agent_tasks · agent_task_steps. 상태는 AI 기억이 아니라 여기(D1)에 명시적으로 남는다.
import type { AgentStepDto, AgentStepStatus, AgentTaskDto, AgentTaskSource, AgentTaskStatus, Risk, SourceChip } from '../../../shared/types';
import { all, first, run, type Db } from '../lib/db';
import { newId } from '../lib/time';
import { getTool } from '../agent/tools/registry';
import { canTransition, OPEN_STATUSES } from './states';
import { validateGraph, type RunStep } from '../verify/graph';
import { featureOn } from '../lib/features';

export class PlanGraphError extends Error {}

/** 저장된 단계 → 의존성 계산용 */
export function runStepOf(s: StepRow): RunStep {
  let deps: number[] | null;
  try {
    deps = s.depends_on != null ? (JSON.parse(s.depends_on) as number[]) : null;
  } catch {
    deps = null;
  }
  return { seq: s.seq, status: s.status, error: s.error, dependsOn: deps, required: s.required !== 0, onFailure: s.on_failure ?? 'block', onRejected: s.on_rejected ?? 'block', verifyStatus: s.verify_status ?? null };
}

export interface TaskRow {
  id: string;
  title: string;
  description: string;
  task_type: string;
  status: AgentTaskStatus;
  priority: number;
  source: AgentTaskSource;
  parent_task_id: string | null;
  goal_id: string | null;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  completed_at: string | null;
  next_run_at: string | null;
  deadline: string | null;
  checkpoint_json: string;
  current_step: number;
  total_steps: number;
  execution_summary: string | null;
  error_message: string | null;
  retry_count: number;
  idempotency_key: string;
  approval_state: 'none' | 'waiting' | 'approved' | 'rejected';
  waiting_reason: string | null;
  lease_until: string | null;
  last_activity_at: string;
}
export interface StepRow {
  id: string;
  task_id: string;
  seq: number;
  title: string;
  tool: string;
  args_json: string;
  args_hash: string;
  run_if: 'always' | 'prev_ok' | 'prev_alert';
  risk: Risk;
  requires_approval: number;
  status: AgentStepStatus;
  output_text: string | null;
  output_json: string | null;
  error: string | null;
  attempts: number;
  resumable: number;
  approval_task_id: string | null;
  started_at: string | null;
  finished_at: string | null;
  // 랭 4.1(0009). 이전 DB 에서는 undefined
  depends_on?: string | null;
  required?: number;
  on_failure?: 'block' | 'stop';
  on_rejected?: 'block' | 'stop';
  verify_status?: string | null;
  verify_detail?: string | null;
}

export interface PlanStepInput {
  title: string;
  tool: string;
  args: Record<string, unknown>;
  runIf?: StepRow['run_if'];
  /** 랭 4.1: 선행 단계 번호(1부터). 하나라도 있으면 의존성 방식으로 실행한다 */
  dependsOn?: number[];
  required?: boolean;
  onFailure?: 'block' | 'stop';
  onRejected?: 'block' | 'stop';
}
export interface PlanInput {
  title: string;
  taskType: string;
  steps: PlanStepInput[];
  deadline?: string | null;
  priority?: number;
}

export { canonical, argsHash } from '../lib/hash';
import { argsHash } from '../lib/hash';

/** 읽기 전용(A0) 도구는 끊긴 뒤 다시 돌려도 안전하다. 그 밖은 외부 결과를 모르면 사용자에게 묻는다 */
export const isResumable = (risk: Risk) => risk === 'A0';

export async function createAgentTask(
  db: Db,
  now: Date,
  input: { plan: PlanInput; description: string; source: AgentTaskSource; idempotencyKey: string; goalId?: string | null; parentId?: string | null; status?: AgentTaskStatus },
): Promise<{ id: string; created: boolean }> {
  const existing = await first<{ id: string }>(db, `SELECT id FROM agent_tasks WHERE idempotency_key = ?`, input.idempotencyKey);
  if (existing) return { id: existing.id, created: false };
  // 랭 4.1: 의존성 검사(없는 참조·자기 참조·순환 거절) 후 선행이 먼저 오도록 정렬
  const graph = input.plan.steps.some((s) => s.dependsOn !== undefined || s.required !== undefined || s.onFailure !== undefined || s.onRejected !== undefined);
  if (graph) {
    const v = validateGraph(input.plan.steps);
    if (!v.ok) throw new PlanGraphError(v.error.message);
    if (!(await featureOn(db, 'verify'))) throw new PlanGraphError('단계 의존성 기능이 꺼져 있어요(0009 마이그레이션 전이거나 롤백 플래그).');
    const newSeq = new Map(v.order.map((old, i) => [old, i + 1]));
    input = { ...input, plan: { ...input.plan, steps: v.order.map((old) => { const st = input.plan.steps[old - 1]!; return { ...st, dependsOn: (st.dependsOn ?? []).map((d) => newSeq.get(d)!) }; }) } };
  }
  const id = newId('at');
  const at = now.toISOString();
  const status = input.status ?? 'queued';
  const stmts = [
    db
      .prepare(
        `INSERT INTO agent_tasks (id, title, description, task_type, status, priority, source, parent_task_id, goal_id, created_at, updated_at, next_run_at, deadline, total_steps, idempotency_key, last_activity_at, checkpoint_json)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .bind(id, input.plan.title.slice(0, 80), input.description.slice(0, 500), input.plan.taskType, status, input.plan.priority ?? 2, input.source, input.parentId ?? null, input.goalId ?? null, at, at, status === 'queued' ? at : null, input.plan.deadline ?? null, input.plan.steps.length, input.idempotencyKey, at, JSON.stringify({ nextSeq: 1, done: [] })),
  ];
  let seq = 0;
  for (const s of input.plan.steps) {
    seq++;
    const tool = getTool(s.tool);
    const risk: Risk = tool?.risk ?? 'A4';
    stmts.push(
      graph
        ? db
            .prepare(`INSERT INTO agent_task_steps (id, task_id, seq, title, tool, args_json, args_hash, run_if, risk, requires_approval, status, resumable, depends_on, required, on_failure, on_rejected) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
            .bind(newId('st'), id, seq, s.title.slice(0, 80), s.tool, JSON.stringify(s.args), await argsHash(s.args), 'always', risk, risk === 'A2' || risk === 'A3' ? 1 : 0, 'pending', isResumable(risk) ? 1 : 0, JSON.stringify(s.dependsOn ?? []), s.required === false ? 0 : 1, s.onFailure ?? 'block', s.onRejected ?? 'block')
        : db
            .prepare(`INSERT INTO agent_task_steps (id, task_id, seq, title, tool, args_json, args_hash, run_if, risk, requires_approval, status, resumable) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
            .bind(newId('st'), id, seq, s.title.slice(0, 80), s.tool, JSON.stringify(s.args), await argsHash(s.args), s.runIf ?? 'always', risk, risk === 'A2' || risk === 'A3' ? 1 : 0, 'pending', isResumable(risk) ? 1 : 0),
    );
  }
  try {
    await db.batch(stmts);
  } catch (err) {
    // 같은 키로 동시에 만들었으면 먼저 만든 것을 쓴다
    const again = await first<{ id: string }>(db, `SELECT id FROM agent_tasks WHERE idempotency_key = ?`, input.idempotencyKey);
    if (again) return { id: again.id, created: false };
    throw err;
  }
  return { id, created: true };
}

export const getTaskRow = (db: Db, id: string) => first<TaskRow>(db, `SELECT * FROM agent_tasks WHERE id = ?`, id);
export const getSteps = (db: Db, taskId: string) => all<StepRow>(db, `SELECT * FROM agent_task_steps WHERE task_id = ? ORDER BY seq`, taskId);
export const getStep = (db: Db, id: string) => first<StepRow>(db, `SELECT * FROM agent_task_steps WHERE id = ?`, id);
export const stepByApproval = (db: Db, approvalTaskId: string) => first<StepRow>(db, `SELECT * FROM agent_task_steps WHERE approval_task_id = ?`, approvalTaskId);

/**
 * 조건부 전이: 지금 상태가 from 중 하나이고 규칙이 허용할 때만 바꾼다. 바뀌었으면 true.
 * patch 는 함께 바꿀 열(열 이름은 코드 상수만 쓴다).
 */
export async function transition(db: Db, now: Date, id: string, from: AgentTaskStatus[], to: AgentTaskStatus, patch: Partial<Record<'next_run_at' | 'error_message' | 'execution_summary' | 'completed_at' | 'waiting_reason' | 'approval_state' | 'lease_until' | 'retry_count', unknown>> = {}): Promise<boolean> {
  const allowed = from.filter((f) => canTransition(f, to));
  if (!allowed.length) return false;
  const cols = Object.keys(patch);
  const sets = ['status = ?', 'updated_at = ?', 'last_activity_at = ?', ...cols.map((c) => `${c} = ?`)];
  const at = now.toISOString();
  const r = await run(db, `UPDATE agent_tasks SET ${sets.join(', ')} WHERE id = ? AND status IN (${allowed.map(() => '?').join(',')})`, to, at, at, ...cols.map((c) => patch[c as keyof typeof patch] ?? null), id, ...allowed);
  return r.meta.changes > 0;
}

export async function setStep(db: Db, id: string, patch: Partial<Pick<StepRow, 'status' | 'output_text' | 'output_json' | 'error' | 'approval_task_id' | 'finished_at' | 'started_at' | 'args_json' | 'args_hash'>>, onlyFrom?: AgentStepStatus[]): Promise<boolean> {
  const cols = Object.keys(patch) as (keyof typeof patch)[];
  if (!cols.length) return false;
  const where = onlyFrom?.length ? ` AND status IN (${onlyFrom.map(() => '?').join(',')})` : '';
  const r = await run(db, `UPDATE agent_task_steps SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?${where}`, ...cols.map((c) => patch[c] ?? null), id, ...(onlyFrom ?? []));
  return r.meta.changes > 0;
}

/** 체크포인트: 끝난 단계 수·다음 단계·끝난 단계 목록 */
export async function saveCheckpoint(db: Db, now: Date, taskId: string): Promise<void> {
  const steps = await getSteps(db, taskId);
  const done = steps.filter((s) => s.status === 'done' || s.status === 'skipped');
  const next = steps.find((s) => !['done', 'skipped', 'cancelled'].includes(s.status));
  await run(
    db,
    `UPDATE agent_tasks SET current_step = ?, checkpoint_json = ?, updated_at = ?, last_activity_at = ? WHERE id = ?`,
    done.length,
    JSON.stringify({ done: done.map((s) => s.seq), nextSeq: next?.seq ?? null, at: now.toISOString() }),
    now.toISOString(),
    now.toISOString(),
    taskId,
  );
}

function handoffOf(s: StepRow): AgentStepDto['handoff'] {
  if (s.status !== 'waiting_user' && !['handoff', 'web_handoff', 'call_script'].includes(s.tool)) return null;
  try {
    const j = JSON.parse(s.output_json ?? 'null') as { handoff?: { title: string; links: SourceChip[]; checklist: string[] } } | null;
    return j?.handoff ?? null;
  } catch {
    return null;
  }
}

export function toDto(t: TaskRow, steps: StepRow[]): AgentTaskDto {
  return {
    id: t.id,
    title: t.title,
    description: t.description,
    taskType: t.task_type,
    status: t.status,
    priority: t.priority,
    source: t.source,
    goalId: t.goal_id,
    createdAt: t.created_at,
    updatedAt: t.updated_at,
    startedAt: t.started_at,
    completedAt: t.completed_at,
    nextRunAt: t.next_run_at,
    deadline: t.deadline,
    currentStep: t.current_step,
    totalSteps: t.total_steps,
    summary: t.execution_summary,
    error: t.error_message,
    retryCount: t.retry_count,
    approvalState: t.approval_state,
    waitingReason: t.waiting_reason,
    lastActivityAt: t.last_activity_at,
    outcome: (t as TaskRow & { outcome?: AgentTaskDto['outcome'] }).outcome ?? null,
    steps: steps.map((s) => ({
      id: s.id,
      seq: s.seq,
      title: s.title,
      tool: s.tool,
      toolLabel: getTool(s.tool)?.label ?? s.tool,
      risk: s.risk,
      requiresApproval: s.requires_approval === 1,
      status: s.status,
      output: s.output_text,
      error: s.error,
      attempts: s.attempts,
      approvalTaskId: s.approval_task_id,
      startedAt: s.started_at,
      finishedAt: s.finished_at,
      handoff: handoffOf(s),
      dependsOn: runStepOf(s).dependsOn,
      required: s.required !== 0,
      verifyStatus: s.verify_status ?? null,
      verifyDetail: s.verify_detail ?? null,
    })),
  };
}

export async function getAgentTask(db: Db, id: string): Promise<AgentTaskDto | null> {
  const t = await getTaskRow(db, id);
  return t ? toDto(t, await getSteps(db, id)) : null;
}

export async function listAgentTasks(db: Db, opts: { statuses?: AgentTaskStatus[]; limit?: number } = {}): Promise<AgentTaskDto[]> {
  const where = opts.statuses?.length ? `WHERE status IN (${opts.statuses.map(() => '?').join(',')})` : '';
  const rows = await all<TaskRow>(
    db,
    `SELECT * FROM agent_tasks ${where} ORDER BY CASE status WHEN 'waiting_user' THEN 0 WHEN 'pending_approval' THEN 0 WHEN 'running' THEN 1 WHEN 'queued' THEN 2 WHEN 'paused' THEN 3 ELSE 4 END, last_activity_at DESC LIMIT ?`,
    ...(opts.statuses ?? []),
    Math.min(opts.limit ?? 50, 100),
  );
  if (!rows.length) return [];
  const steps = await all<StepRow>(db, `SELECT * FROM agent_task_steps WHERE task_id IN (${rows.map(() => '?').join(',')}) ORDER BY seq`, ...rows.map((r) => r.id));
  return rows.map((r) =>
    toDto(
      r,
      steps.filter((s) => s.task_id === r.id),
    ),
  );
}

export const openTasks = (db: Db) => listAgentTasks(db, { statuses: OPEN_STATUSES, limit: 20 });

/** 끝난 지 180일 지난 작업은 지운다(단계는 CASCADE) */
export async function pruneAgentTasks(db: Db, now: Date): Promise<number> {
  return (await run(db, `DELETE FROM agent_tasks WHERE status IN ('completed','failed','cancelled','expired') AND updated_at < ?`, new Date(now.getTime() - 180 * 86400_000).toISOString())).meta.changes;
}

/** 단계 검증 상태 저장(랭 4.1 표가 없으면 아무것도 하지 않음) */
export async function setVerify(env: { DB: Db }, stepId: string, status: string, detail: string): Promise<void> {
  if (!(await featureOn(env.DB, 'verify'))) return;
  await run(env.DB, `UPDATE agent_task_steps SET verify_status = ?, verify_detail = ? WHERE id = ?`, status, detail.slice(0, 200), stepId);
}
