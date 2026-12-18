// Task Engine 실행기(랭 3.0 §2-5). 기존 최대 4스텝 원칙을 지킨다: 한 번 실행에서 최대 4단계만 하고,
// 단계마다 D1 에 결과·체크포인트를 남긴 뒤, 남은 단계는 queued + next_run_at 으로 Agenda 알람이 이어서 돌린다.
// 무제한 루프를 만들지 않으며, 끝난 단계는 다시 실행하지 않는다. 단계 실행에는 AI 를 부르지 않는다(도구 호출뿐).
import { logSafe } from '../privacy/policy';
import { DEFAULT_SETTINGS, DEFAULT_TASK_NOTIFY_PREFS, type SettingsDto, type SourceChip, type TaskNotifyPrefsDto } from '../../../shared/types';
import type { AppDeps, Env } from '../env';
import { all, first, run } from '../lib/db';
import { getSetting } from '../lib/kv';
import { redact } from '../security/redact';
import { approvalPolicyFor } from '../agent/policy';
import { AUTO_ALLOWED_KEY, scheduleReminderIfNeeded } from '../agent/loop';
import { createTask } from '../agent/repo';
import { getTool } from '../agent/tools/registry';
import type { ApprovalPlan, ToolContext, ToolOutput } from '../agent/tools/types';
import { consumeOnce, hubPolicy, noteConnectorResult } from '../hub/registry';
import { recordActivity } from '../activity/log';
import { getNotifyPrefs, isQuietHour, notifyMe } from '../notify/notify';
import { sendAlert } from '../alerts/deliver';
import { SETTINGS_KEY } from '../routes/auth';
import { pokeAgenda } from '../agenda/Agenda';
import { argsHash, getSteps, getTaskRow, runStepOf, saveCheckpoint, setStep, setVerify, transition, type StepRow, type TaskRow } from './store';
import { BLOCKED_MARK, computeOutcome, OUTCOME_LABEL, readiness, stopsTask } from '../verify/graph';
import { verifyAfterRun } from '../verify/check';
import { featureOn } from '../lib/features';
import { buildReport } from './report';
import { onTaskCompleted } from '../proactive/goals';

/** 기존 에이전트 루프와 같은 한 번 실행 한도 */
export const MAX_STEPS_PER_RUN = 4;
export const MAX_ATTEMPTS = 3;
export const LEASE_MS = 120_000;
/** 재시도 간격: 1분 → 5분 → 15분 */
export const RETRY_DELAYS_MS = [60_000, 300_000, 900_000];
/** 남은 단계를 다음 알람에서 이어 갈 때의 간격(같은 요청 안에서 무한히 이어 돌지 않게) */
export const CONTINUE_DELAY_MS = 5_000;
export const TASK_NOTIFY_KEY = 'task.notify';
/** 사용자에게 넘기는 단계(직접 로그인·확인·결정) */
export const HANDOFF_TOOLS = new Set(['handoff', 'web_handoff', 'call_script']);

export async function loadSettings(env: Env): Promise<SettingsDto> {
  return { ...DEFAULT_SETTINGS, ...(await getSetting<Partial<SettingsDto>>(env.DB, SETTINGS_KEY, {})) };
}

type Outcome =
  | { kind: 'done'; output: ToolOutput }
  | { kind: 'approval'; approvalTaskId: string }
  | { kind: 'handoff'; output: ToolOutput }
  | { kind: 'blocked'; reason: string }
  | { kind: 'error'; error: string };

/** 단계 결과 중 다음 단계 조건 판단에 필요한 최소값만 저장한다(금액 같은 원문 facts 는 남기지 않는다) */
function slimOutput(o: ToolOutput) {
  const f = (o.facts && typeof o.facts === 'object' && !Array.isArray(o.facts) ? o.facts : {}) as Record<string, unknown>;
  const keep: Record<string, unknown> = {};
  for (const k of ['ok', 'free', 'refused', 'pending', 'available', 'connected', 'count', 'critical', 'found', 'duplicate']) if (k in f) keep[k] = f[k];
  const h = (o.events ?? []).find((e) => e.type === 'handoff') as { title: string; links: SourceChip[]; checklist: string[] } | undefined;
  return { facts: keep, alert: !!o.alert, sources: o.sources.slice(0, 5), handoff: h ? { title: h.title, links: h.links.slice(0, 5), checklist: h.checklist.slice(0, 8) } : null };
}

function outputFacts(s: StepRow | undefined): { facts: Record<string, unknown>; alert: boolean } {
  try {
    const j = JSON.parse(s?.output_json ?? '{}') as { facts?: Record<string, unknown>; alert?: boolean };
    return { facts: j.facts ?? {}, alert: !!j.alert };
  } catch {
    return { facts: {}, alert: false };
  }
}

/** 실행 조건: prev_ok = 앞 단계가 끝났고 실패·거절·"겹침"이 아님, prev_alert = 앞 단계가 확인 필요를 냈음 */
export function conditionMet(step: StepRow, prev: StepRow | undefined): boolean {
  if (step.run_if === 'always' || !prev) return true;
  if (prev.status !== 'done') return false;
  const { facts, alert } = outputFacts(prev);
  if (step.run_if === 'prev_alert') return alert;
  return facts.ok !== false && facts.free !== false && facts.refused !== true && facts.connected !== false && facts.available !== false;
}

function toolCtx(env: Env, deps: AppDeps, settings: SettingsDto, task: TaskRow, step: StepRow): ToolContext {
  // 기억 찾기·실행 결과처럼 "사용자가 한 말"로 거르는 도구는 원래 요청을 받는다. 단계에 query 가 있으면 그것을 쓴다
  const args = JSON.parse(step.args_json) as Record<string, unknown>;
  return { env, deps, settings, userText: typeof args.query === 'string' && args.query ? args.query : task.description };
}

/** 단계 하나: 입력 검증 → 정책(A0~A4 + 권한 허브) → 바로 실행 | 승인 카드 | 차단 */
async function executeStep(env: Env, deps: AppDeps, settings: SettingsDto, task: TaskRow, step: StepRow): Promise<Outcome> {
  const tool = getTool(step.tool);
  if (!tool) return { kind: 'blocked', reason: `등록되지 않은 도구(${step.tool})라 실행하지 않았어요.` };
  const parsed = tool.input.safeParse(JSON.parse(step.args_json));
  if (!parsed.success) return { kind: 'blocked', reason: '단계 입력값이 맞지 않아 실행하지 않았어요.' };
  const args = parsed.data as Record<string, unknown>;
  const now = deps.now();
  const ctx = toolCtx(env, deps, settings, task, step);
  const autoAllowed = await getSetting<string[]>(env.DB, AUTO_ALLOWED_KEY, []);
  const base = approvalPolicyFor({ tool: tool.name, allowKey: `${tool.name}:${String(args.key ?? '')}`, risk: tool.risk, external: tool.external, autoAllowed });
  const hub = await hubPolicy(env, now, tool.name, tool.risk, base);
  if (hub.policy === 'blocked') return { kind: 'blocked', reason: hub.reason ?? '차단 등급이라 실행하지 않았어요.' };
  if (hub.policy === 'required') {
    const plan: ApprovalPlan = tool.plan ? await tool.plan(ctx, args) : { title: tool.label, what: tool.label, where: '-', reversible: '확인 필요' };
    if (plan.refuse) return { kind: 'done', output: { facts: { ok: false, refused: true }, sensitive: [], text: plan.refuse, sources: plan.refuseSources ?? [], events: plan.refuseEvents } };
    const stored = (plan.resolvedArgs ? tool.input.parse(plan.resolvedArgs) : args) as Record<string, unknown>;
    // 승인 카드(기존 tasks 표·기존 승인 API). 카드에 보인 값 = 저장한 인자 = 실행 인자. 해시로 묶어 둔다
    const approvalTaskId = await createTask(env.DB, now, { title: plan.title, status: 'awaiting_approval', risk: tool.risk, tool: tool.name, args: stored, what: plan.what, where: `${plan.where} · 작업: ${task.title}`.slice(0, 200), reversible: plan.reversible, dueAt: plan.dueAt ?? null });
    await setStep(env.DB, step.id, { status: 'waiting_approval', approval_task_id: approvalTaskId, args_json: JSON.stringify(stored), args_hash: await argsHash(stored) }, ['running']);
    return { kind: 'approval', approvalTaskId };
  }
  try {
    const output = await tool.run(ctx, args);
    await consumeOnce(env, hub);
    await scheduleReminderIfNeeded(ctx, tool.name, output);
    await noteConnectorResult(env, deps.now(), tool.name, true);
    if (HANDOFF_TOOLS.has(tool.name)) return { kind: 'handoff', output };
    return { kind: 'done', output };
  } catch (err) {
    const msg = redact((err as Error)?.message ?? String(err), 160);
    await noteConnectorResult(env, deps.now(), tool.name, false, msg);
    return { kind: 'error', error: msg };
  }
}

export interface SliceResult {
  ran: number;
  status: TaskRow['status'] | 'not_claimed';
}

/**
 * 작업 한 조각 실행. 잠금(lease)을 잡은 쪽만 돈다(알람과 대화가 같은 작업을 동시에 돌리지 않게).
 * interactive: 사용자가 대화창에서 보고 있음(확인 필요 알림을 따로 보내지 않음)
 */
export async function runTaskSlice(env: Env, deps: AppDeps, taskId: string, opts: { maxSteps?: number; interactive?: boolean } = {}): Promise<SliceResult> {
  const now = deps.now();
  const at = now.toISOString();
  const claimed = await run(
    env.DB,
    `UPDATE agent_tasks SET status = 'running', lease_until = ?, started_at = COALESCE(started_at, ?), next_run_at = NULL, updated_at = ?, last_activity_at = ?
     WHERE id = ? AND (status = 'queued' OR (status = 'running' AND (lease_until IS NULL OR lease_until < ?)))`,
    new Date(now.getTime() + LEASE_MS).toISOString(),
    at,
    at,
    at,
    taskId,
    at,
  );
  if (claimed.meta.changes === 0) return { ran: 0, status: (await getTaskRow(env.DB, taskId))?.status ?? 'not_claimed' };
  const settings = await loadSettings(env);
  const maxSteps = Math.min(opts.maxSteps ?? MAX_STEPS_PER_RUN, MAX_STEPS_PER_RUN);
  let ran = 0;

  // 장애 복구: 이전 실행이 단계 도중에 끊겼다(running 으로 남음)
  for (const s of (await getSteps(env.DB, taskId)).filter((x) => x.status === 'running')) {
    if (s.resumable === 1) await setStep(env.DB, s.id, { status: 'pending' }, ['running']);
    else {
      // 외부 쓰기가 실제로 됐는지 알 수 없다 → 추측하지 않고 사용자에게 묻는다(§2-7)
      await setStep(env.DB, s.id, { status: 'waiting_user', error: '실행 도중 끊겨 외부에서 실제로 처리됐는지 확인할 수 없어요. 직접 확인한 뒤 “건너뛰기” 또는 “다시 시도”를 골라 주세요.' }, ['running']);
      await transition(env.DB, deps.now(), taskId, ['running'], 'waiting_user', { waiting_reason: 'confirm', lease_until: null });
      await recordActivity(env.DB, deps.now(), { kind: 'user_intervention', actor: 'system', taskId, stepId: s.id, tool: s.tool, summary: `“${s.title}” 실행 여부 확인 필요(끊김)` });
      await notifyTask(env, deps, taskId, 'waiting', opts.interactive);
      return { ran, status: 'waiting_user' };
    }
  }

  while (ran < maxSteps) {
    const task = await getTaskRow(env.DB, taskId);
    // 멈춤·취소는 단계 사이에서 바로 반영된다
    if (!task || task.status !== 'running') return { ran, status: task?.status ?? 'not_claimed' };
    const steps = await getSteps(env.DB, taskId);
    const graphMode = steps.some((s) => s.depends_on != null);
    let next = steps.find((s) => s.status === 'pending');
    if (graphMode) {
      // 랭 4.1: 의존성 방식 — 작업을 멈춰야 하는 실패·거절이 있으면 남은 단계를 모두 막는다
      const rs = steps.map(runStepOf);
      const stopper = rs.find(stopsTask);
      if (stopper) {
        for (const p of steps.filter((x) => x.status === 'pending')) {
          await setStep(env.DB, p.id, { status: 'skipped', error: `${BLOCKED_MARK} ${stopper.seq}의 실패·거절로 작업을 멈춰 실행하지 않음`, finished_at: deps.now().toISOString() }, ['pending']);
          await setVerify(env, p.id, 'blocked', `선행 ${stopper.seq} 중단`);
        }
        next = undefined;
      } else {
        // 선행이 끝난(성공 또는 막힘) 첫 단계. 선행을 기다리는 단계는 건너뛰고 독립 단계를 먼저
        next = steps.find((x) => x.status === 'pending' && readiness(runStepOf(x), rs).state !== 'wait');
        if (next) {
          const r = readiness(runStepOf(next), rs);
          if (r.state === 'blocked') {
            await setStep(env.DB, next.id, { status: 'skipped', error: r.reason, finished_at: deps.now().toISOString() }, ['pending']);
            await setVerify(env, next.id, 'blocked', r.reason);
            await recordActivity(env.DB, deps.now(), { kind: 'step_blocked', actor: 'rang', taskId, stepId: next.id, tool: next.tool, summary: `“${next.title}” ${r.reason}` });
            await saveCheckpoint(env.DB, deps.now(), taskId);
            ran++;
            continue;
          }
        }
      }
    }
    if (!next) {
      const waitingApproval = steps.some((s) => s.status === 'waiting_approval');
      const waitingUser = steps.some((s) => s.status === 'waiting_user');
      if (waitingApproval || waitingUser) {
        const to = waitingApproval ? 'pending_approval' : 'waiting_user';
        await transition(env.DB, deps.now(), taskId, ['running'], to, { waiting_reason: waitingApproval ? 'approval' : 'handoff', approval_state: waitingApproval ? 'waiting' : task.approval_state, lease_until: null });
        return { ran, status: to };
      }
      await finish(env, deps, task, steps, opts.interactive);
      return { ran, status: (await getTaskRow(env.DB, taskId))?.status ?? 'completed' };
    }
    const prev = steps.filter((s) => s.seq < next.seq).at(-1);
    if (!graphMode && !conditionMet(next, prev)) {
      await setStep(env.DB, next.id, { status: 'skipped', error: '앞 단계 결과로 조건이 맞지 않아 건너뜀', finished_at: deps.now().toISOString() }, ['pending']);
      await recordActivity(env.DB, deps.now(), { kind: 'step_skipped', actor: 'rang', taskId, stepId: next.id, tool: next.tool, summary: `“${next.title}” 건너뜀(조건 안 맞음)` });
      await saveCheckpoint(env.DB, deps.now(), taskId);
      ran++;
      continue;
    }
    // 단계 차지: 이미 다른 실행이 가져갔으면 넘어간다(같은 단계 중복 실행 방지)
    const got = await run(env.DB, `UPDATE agent_task_steps SET status = 'running', started_at = ?, attempts = attempts + 1 WHERE id = ? AND status = 'pending'`, deps.now().toISOString(), next.id);
    if (got.meta.changes === 0) continue;
    const cur = next;
    await recordActivity(env.DB, deps.now(), { kind: 'step_started', actor: 'rang', taskId, stepId: next.id, tool: next.tool, summary: `${next.seq}단계 “${next.title}” 시작` });
    const out = await executeStep(env, deps, settings, task, { ...next, status: 'running', attempts: next.attempts + 1 });
    ran++;
    const t2 = deps.now();
    switch (out.kind) {
      case 'done': {
        await setStep(env.DB, next.id, { status: 'done', output_text: redact(out.output.text, 1500), output_json: JSON.stringify(slimOutput(out.output)), error: null, finished_at: t2.toISOString() }, ['running']);
        // 랭 4.1: 내부·외부 쓰기는 다시 읽어 확인(읽기 단계는 not_needed)
        const v = await verifyAfterRun(env, deps, cur.tool, JSON.parse(cur.args_json) as Record<string, unknown>, out.output).catch((e) => ({ status: 'unknown' as const, detail: (e as Error).message }));
        await setVerify(env, cur.id, v.status, v.detail);
        await saveCheckpoint(env.DB, t2, taskId);
        await recordActivity(env.DB, t2, { kind: 'step_done', actor: 'rang', taskId, stepId: next.id, tool: next.tool, summary: `${next.seq}단계 “${next.title}” 완료` });
        break;
      }
      case 'blocked':
        await setStep(env.DB, next.id, { status: 'skipped', error: out.reason, finished_at: t2.toISOString() }, ['running']);
        await saveCheckpoint(env.DB, t2, taskId);
        await recordActivity(env.DB, t2, { kind: 'step_skipped', actor: 'rang', taskId, stepId: next.id, tool: next.tool, summary: `“${next.title}” 실행 안 함: ${out.reason}` });
        break;
      case 'approval':
        await transition(env.DB, t2, taskId, ['running'], 'pending_approval', { waiting_reason: 'approval', approval_state: 'waiting', lease_until: null });
        await recordActivity(env.DB, t2, { kind: 'approval_requested', actor: 'rang', taskId, stepId: next.id, tool: next.tool, summary: `“${next.title}” 승인 요청(카드 ${out.approvalTaskId})` });
        await notifyTask(env, deps, taskId, 'waiting', opts.interactive);
        return { ran, status: 'pending_approval' };
      case 'handoff':
        await setStep(env.DB, next.id, { status: 'waiting_user', output_text: redact(out.output.text, 1500), output_json: JSON.stringify(slimOutput(out.output)), finished_at: null }, ['running']);
        await transition(env.DB, t2, taskId, ['running'], 'waiting_user', { waiting_reason: 'handoff', lease_until: null });
        await recordActivity(env.DB, t2, { kind: 'user_intervention', actor: 'rang', taskId, stepId: next.id, tool: next.tool, summary: `“${next.title}” 사용자에게 넘김` });
        await notifyTask(env, deps, taskId, 'waiting', opts.interactive);
        return { ran, status: 'waiting_user' };
      case 'error': {
        const attempts = next.attempts + 1;
        if (attempts < MAX_ATTEMPTS && next.resumable === 1) {
          // 읽기 단계: 제한된 재시도 + 백오프. 다음 알람에서 이 단계부터 다시
          await setStep(env.DB, next.id, { status: 'pending', error: out.error }, ['running']);
          const delay = RETRY_DELAYS_MS[Math.min(attempts - 1, RETRY_DELAYS_MS.length - 1)]!;
          await run(env.DB, `UPDATE agent_tasks SET retry_count = retry_count + 1 WHERE id = ?`, taskId);
          await transition(env.DB, t2, taskId, ['running'], 'queued', { next_run_at: new Date(t2.getTime() + delay).toISOString(), lease_until: null, error_message: out.error });
          await recordActivity(env.DB, t2, { kind: 'step_retry', actor: 'system', taskId, stepId: next.id, tool: next.tool, summary: `“${next.title}” 실패, ${Math.round(delay / 60_000)}분 뒤 다시(${attempts}/${MAX_ATTEMPTS}): ${out.error}` });
          await pokeAgenda(env).catch(() => undefined);
          return { ran, status: 'queued' };
        }
        await setStep(env.DB, next.id, { status: 'failed', error: out.error, finished_at: t2.toISOString() }, ['running']);
        await saveCheckpoint(env.DB, t2, taskId);
        if (graphMode && cur.on_failure !== 'stop') {
          // 랭 4.1: 이 단계에 기대는 단계만 막고 독립 단계는 계속(다음 반복에서 막힘 처리)
          await recordActivity(env.DB, t2, { kind: 'step_failed', actor: 'system', taskId, stepId: next.id, tool: next.tool, summary: `“${next.title}” 실패(의존 단계만 막음): ${out.error}` });
          break;
        }
        await transition(env.DB, t2, taskId, ['running'], 'failed', { error_message: `${next.seq}단계 “${next.title}” 실패: ${out.error}`, lease_until: null });
        await recordActivity(env.DB, t2, { kind: 'task_failed', actor: 'system', taskId, stepId: next.id, tool: next.tool, summary: `“${task.title}” 실패: ${next.title} — ${out.error}` });
        await notifyTask(env, deps, taskId, 'failed', opts.interactive);
        return { ran, status: 'failed' };
      }
    }
  }
  // 이번 조각 한도(4단계)를 다 썼다 → 남은 단계는 다음 알람에서 이어서
  const remaining = (await getSteps(env.DB, taskId)).some((s) => s.status === 'pending');
  const now2 = deps.now();
  if (remaining) {
    await transition(env.DB, now2, taskId, ['running'], 'queued', { next_run_at: new Date(now2.getTime() + CONTINUE_DELAY_MS).toISOString(), lease_until: null });
    await pokeAgenda(env).catch(() => undefined);
    return { ran, status: 'queued' };
  }
  const task = await getTaskRow(env.DB, taskId);
  if (task?.status === 'running') {
    const steps = await getSteps(env.DB, taskId);
    const waitingApproval = steps.some((s) => s.status === 'waiting_approval');
    const waitingUser = steps.some((s) => s.status === 'waiting_user');
    if (waitingApproval || waitingUser) {
      const to = waitingApproval ? 'pending_approval' : 'waiting_user';
      await transition(env.DB, now2, taskId, ['running'], to, { waiting_reason: waitingApproval ? 'approval' : 'handoff', lease_until: null });
      return { ran, status: to };
    }
    await finish(env, deps, task, steps, opts.interactive);
  }
  return { ran, status: (await getTaskRow(env.DB, taskId))?.status ?? 'not_claimed' };
}

/** 모든 단계가 끝났다: 결과 검증(실패 단계가 있으면 완료라고 하지 않음) → 보고서 → 완료 */
async function finish(env: Env, deps: AppDeps, task: TaskRow, steps: StepRow[], interactive?: boolean) {
  const now = deps.now();
  const summary = buildReport(task, steps);
  // 랭 4.1: 최종 결과(부분 완료·거절·확인 불가는 성공이 아님). 의존성 방식에서 필수 단계가 하나도 성공 못 했으면 실패
  const graphMode = steps.some((s) => s.depends_on != null);
  const { outcome } = computeOutcome(steps.map(runStepOf));
  const to = graphMode && outcome === 'failed' ? 'failed' : 'completed';
  const ok = await transition(env.DB, now, task.id, ['running'], to, { execution_summary: `${summary}\n결과: ${OUTCOME_LABEL[outcome]}`, completed_at: now.toISOString(), lease_until: null, waiting_reason: null, error_message: to === 'failed' ? '필수 단계가 하나도 성공하지 못했어요.' : null });
  if (!ok) return;
  if (await featureOn(env.DB, 'verify')) await run(env.DB, `UPDATE agent_tasks SET outcome = ? WHERE id = ?`, outcome, task.id);
  if (to === 'failed') {
    await notifyTask(env, deps, task.id, 'failed', interactive);
    return;
  }
  await saveCheckpoint(env.DB, now, task.id);
  await recordActivity(env.DB, now, { kind: 'task_completed', actor: 'rang', taskId: task.id, goalId: task.goal_id, summary: `“${task.title}” 완료(${steps.filter((s) => s.status === 'done').length}/${steps.length}단계)` });
  await onTaskCompleted(env, now, task.id).catch((err) => console.error('goal_link_failed', logSafe((err as Error)?.message ?? String(err))));
  await notifyTask(env, deps, task.id, 'completed', interactive);
}

/** 의미 있는 변화(확인 필요·실패·완료)만 나에게 알린다. 조용한 시간·설정을 따른다. 대화 중이면 보내지 않는다 */
export async function notifyTask(env: Env, deps: AppDeps, taskId: string, kind: 'waiting' | 'failed' | 'completed', interactive?: boolean): Promise<boolean> {
  if (interactive) return false;
  const prefs = { ...DEFAULT_TASK_NOTIFY_PREFS, ...(await getSetting<Partial<TaskNotifyPrefsDto>>(env.DB, TASK_NOTIFY_KEY, {})) };
  if (!prefs[kind]) return false;
  const t = await getTaskRow(env.DB, taskId);
  if (!t) return false;
  const body = kind === 'waiting' ? `작업 “${t.title}”: 확인이 필요해요.` : kind === 'failed' ? `작업 “${t.title}”이(가) 실패했어요.` : `작업 “${t.title}”을(를) 끝냈어요.`;
  // R45-04: 공통 정책(조용한 시간엔 버리지 않고 기다렸다가). 기능이 꺼져 있으면 예전처럼 조용한 시간엔 보내지 않음
  const r = await sendAlert(env, deps, { kind: kind === 'waiting' ? 'task_waiting' : kind === 'failed' ? 'task_failed' : 'task_done', causeKey: `task:${taskId}:${kind}`, title: body }, async () => {
    if (isQuietHour(deps.now(), await getNotifyPrefs(env))) return false;
    await notifyMe(env, deps, body, '/tasks');
  });
  return r !== 'legacy' || !isQuietHour(deps.now(), await getNotifyPrefs(env));
}

// ---------------- Agenda 연결(작업마다 DO 를 만들지 않는다) ----------------
/** 다음에 이어서 돌릴 시각: queued 의 next_run_at, 끊긴 running 의 lease 만료 중 가장 이른 것 */
export async function nextAgentTaskAt(env: Env): Promise<string | null> {
  const q = await first<{ t: string | null }>(env.DB, `SELECT MIN(next_run_at) AS t FROM agent_tasks WHERE status = 'queued' AND next_run_at IS NOT NULL`);
  const l = await first<{ t: string | null }>(env.DB, `SELECT MIN(lease_until) AS t FROM agent_tasks WHERE status = 'running' AND lease_until IS NOT NULL`);
  const xs = [q?.t, l?.t].filter((x): x is string => !!x).sort();
  return xs[0] ?? null;
}

/** 알람 한 번에 최대 3개 작업 × 4단계. 완료된 작업은 조회하지 않는다 */
export async function runDueAgentTasks(env: Env, deps: AppDeps, limit = 3): Promise<{ id: string; status: string; ran: number }[]> {
  const at = deps.now().toISOString();
  const due = await all<{ id: string }>(
    env.DB,
    `SELECT id FROM agent_tasks WHERE (status = 'queued' AND next_run_at <= ?) OR (status = 'running' AND lease_until < ?) ORDER BY priority, next_run_at LIMIT ?`,
    at,
    at,
    limit,
  );
  const out: { id: string; status: string; ran: number }[] = [];
  for (const d of due) {
    try {
      const r = await runTaskSlice(env, deps, d.id);
      out.push({ id: d.id, status: r.status, ran: r.ran });
    } catch (err) {
      console.error('agent_task_slice_failed', logSafe((err as Error)?.message ?? String(err)));
      // 잠금은 LEASE_MS 뒤 풀린다 → 다음 알람에서 마지막 체크포인트부터 복구
      out.push({ id: d.id, status: 'error', ran: 0 });
    }
  }
  return out;
}

/** 오래 손대지 않은 대기 작업(14일)은 만료한다. 연결된 승인 카드도 함께 닫는다 */
export const STALE_MS = 14 * 86400_000;
export async function expireStaleTasks(env: Env, deps: AppDeps): Promise<number> {
  const now = deps.now();
  const rows = await all<{ id: string; title: string }>(env.DB, `SELECT id, title FROM agent_tasks WHERE status IN ('waiting_user','pending_approval','paused','queued') AND last_activity_at < ?`, new Date(now.getTime() - STALE_MS).toISOString());
  let n = 0;
  for (const r of rows) {
    if (!(await transition(env.DB, now, r.id, ['waiting_user', 'pending_approval', 'paused', 'queued'], 'expired', { lease_until: null, next_run_at: null }))) continue;
    await closeLinkedApprovals(env, now, r.id, '작업이 만료되어 닫음');
    await run(env.DB, `UPDATE agent_task_steps SET status = 'cancelled' WHERE task_id = ? AND status IN ('pending','waiting_approval','waiting_user')`, r.id);
    await recordActivity(env.DB, now, { kind: 'task_expired', actor: 'system', taskId: r.id, summary: `“${r.title}” 14일 동안 진행이 없어 만료` });
    n++;
  }
  return n;
}

/** 작업에 연결된, 아직 결정 안 된 승인 카드를 닫는다(취소·만료 뒤 외부 실행 금지) */
export async function closeLinkedApprovals(env: Env, now: Date, taskId: string, why: string): Promise<number> {
  const cards = await all<{ approval_task_id: string }>(env.DB, `SELECT approval_task_id FROM agent_task_steps WHERE task_id = ? AND approval_task_id IS NOT NULL`, taskId);
  let n = 0;
  for (const c of cards) {
    const r = await run(env.DB, `UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'awaiting_approval'`, now.toISOString(), c.approval_task_id);
    if (r.meta.changes) {
      await run(env.DB, `INSERT INTO task_events (task_id, at, kind, text) VALUES (?,?,?,?)`, c.approval_task_id, now.toISOString(), 'cancelled', why);
      n++;
    }
  }
  return n;
}
