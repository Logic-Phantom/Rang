// 워크플로 실행 추적. GitHub workflow_dispatch 의 204/200 은 "요청 접수"일 뿐 작업 완료가 아니다.
// 1) 실행 기록(workflow_executions)을 먼저 남기고(멱등 키) 2) dispatch 3) 실제 run 을 찾아 연결 4) 끝날 때까지 지수 백오프로 확인.
// - run ID: dispatch 에 return_run_details=true 를 보내 200 응답에 run 정보가 오면 그것을 쓴다(2026-02 GitHub 기능).
//   204 만 오거나 형식이 다르면 저장소·워크플로·브랜치·이벤트·요청 시각 창으로 찾고, 후보가 정확히 하나일 때만 연결한다.
//   여러 개면 잘못 연결하지 않고 기다렸다가 끝내 모르면 unknown 으로 남긴다.
// - 타이머를 따로 만들지 않는다. Agenda DO 알람 하나가 가장 이른 next_check_at 에 깨어나 pollExecutions 를 부른다.
// - 자동 재시도는 하지 않는다. 재실행은 항상 승인 카드(A2)를 거친다.
import { EXECUTION_ACTIVE, type ExecutionStatus, type WorkflowExecutionDto } from '../../../shared/types';
import type { AppDeps, Env } from '../env';
import { all, first, run } from '../lib/db';
import { noteConnector } from '../hub/note';
import { newId } from '../lib/time';
import { redact } from '../security/redact';
import { recordChange } from '../watch/store';

export interface WorkflowEntry {
  key: string;
  label: string;
  repo: string;
  workflow: string;
  ref?: string;
  /** 대상 워크플로가 이 이름의 workflow_dispatch input 을 선언하고 run-name 에 넣을 때만 설정(선택) */
  correlationInput?: string;
}

export function workflowList(env: Pick<Env, 'RANG_WORKFLOWS'>): WorkflowEntry[] {
  try {
    const list = JSON.parse(env.RANG_WORKFLOWS ?? '[]') as WorkflowEntry[];
    return Array.isArray(list) ? list.filter((w) => w && w.key && w.repo && w.workflow) : [];
  } catch {
    return [];
  }
}

// ---------------- 백오프·한도 ----------------
/** check_count 번째 확인까지 기다리는 초 */
const DELAYS_S = [15, 30, 60, 120, 240, 480, 900];
export const MAX_CHECKS = 30;
/** dispatch 뒤 이 시간 안에 run 을 못 찾으면 unknown */
export const MATCH_WINDOW_MS = 15 * 60_000;
/** 연결된 run 이 이 시간 안에 안 끝나면 timed_out(추적 중단) */
export const TRACK_DEADLINE_MS = 6 * 3600_000;
/** 같은 워크플로가 이 시간 안에 이미 돌고 있으면 새 실행을 막는다 */
export const DUPLICATE_WINDOW_MS = 60 * 60_000;

export const backoffMs = (checkCount: number) => (DELAYS_S[Math.min(checkCount, DELAYS_S.length - 1)] ?? 900) * 1000;

// ---------------- GitHub ----------------
export const GH = 'https://api.github.com';
const ghHeaders = (env: Env) => ({
  authorization: `Bearer ${env.RANG_DISPATCH_TOKEN}`,
  accept: 'application/vnd.github+json',
  'user-agent': 'rang-worker',
  'x-github-api-version': '2022-11-28',
});

export interface GhRun {
  id: number;
  status: string;
  conclusion: string | null;
  event?: string;
  head_branch?: string | null;
  created_at: string;
  run_started_at?: string | null;
  updated_at?: string | null;
  html_url: string;
  display_title?: string;
  name?: string;
}

/** GitHub run → 랭 상태 */
export function mapRunStatus(r: Pick<GhRun, 'status' | 'conclusion'>): ExecutionStatus {
  if (r.status !== 'completed') return r.status === 'in_progress' ? 'in_progress' : 'queued';
  switch (r.conclusion) {
    case 'success':
    case 'neutral':
    case 'skipped':
      return 'completed';
    case 'cancelled':
      return 'cancelled';
    default:
      return 'failed'; // failure · timed_out · startup_failure · action_required · stale
  }
}

/**
 * 실행 기록에 맞는 run 을 고른다(순수 함수, 테스트 대상).
 * - correlationId 가 있으면 display_title/name 에 그 값이 들어 있는 run 만 인정한다.
 * - 없으면 event=workflow_dispatch, 같은 브랜치, dispatch 시각 -30초 ~ +10분 안, 다른 기록에 아직 연결되지 않은 run 이 정확히 하나일 때만.
 */
export function matchRun(
  runs: GhRun[],
  exec: { branch: string; dispatchedAt: string; correlationId?: string | null },
  linkedRunIds: Set<number>,
): { run: GhRun | null; ambiguous: boolean; method: 'correlation' | 'window' | null } {
  const free = runs.filter((r) => !linkedRunIds.has(r.id));
  if (exec.correlationId) {
    const hit = free.filter((r) => `${r.display_title ?? ''} ${r.name ?? ''}`.includes(exec.correlationId!));
    if (hit.length === 1) return { run: hit[0]!, ambiguous: false, method: 'correlation' };
    if (hit.length > 1) return { run: null, ambiguous: true, method: null };
  }
  const t0 = new Date(exec.dispatchedAt).getTime();
  const cands = free.filter((r) => {
    if (r.event && r.event !== 'workflow_dispatch') return false;
    if (r.head_branch && r.head_branch !== exec.branch) return false;
    const t = new Date(r.created_at).getTime();
    return t >= t0 - 30_000 && t <= t0 + 10 * 60_000;
  });
  if (cands.length === 1) return { run: cands[0]!, ambiguous: false, method: 'window' };
  return { run: null, ambiguous: cands.length > 1, method: null };
}

/** dispatch 200 응답 본문에서 run id·주소를 꺼낸다. 필드 이름이 달라도 URL 에서 찾는다. */
export function runFromDispatchResponse(body: unknown): { id: number; url: string | null } | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const idField = [b.workflow_run_id, b.run_id, b.id].find((v) => typeof v === 'number' && Number.isFinite(v)) as number | undefined;
  const html = typeof b.html_url === 'string' ? b.html_url : null;
  const api = typeof b.run_url === 'string' ? b.run_url : typeof b.url === 'string' ? b.url : null;
  const fromUrl = [html, api].map((u) => (u ? /\/runs\/(\d+)/.exec(u)?.[1] : undefined)).find(Boolean);
  const id = idField ?? (fromUrl ? Number(fromUrl) : undefined);
  if (!id) return null;
  return { id, url: html && html.startsWith('https://github.com/') ? html : null };
}

// ---------------- 저장소 ----------------
interface ExecRow {
  execution_id: string;
  task_id: string | null;
  workflow_id: string;
  workflow_name: string;
  workflow_file: string;
  repository: string;
  branch: string;
  status: ExecutionStatus;
  requested_at: string;
  dispatched_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  github_run_id: number | null;
  github_run_url: string | null;
  conclusion: string | null;
  error_message: string | null;
  retry_count: number;
  retry_of: string | null;
  initiated_by: WorkflowExecutionDto['initiatedBy'];
  idempotency_key: string;
  match_method: string | null;
  check_count: number;
  next_check_at: string | null;
}

const ACTIVE_SQL = `('dispatching','accepted','queued','in_progress')`;

function toDto(r: ExecRow, env: Env, activeKeys: Set<string>): WorkflowExecutionDto {
  const allowed = workflowList(env).some((w) => w.key === r.workflow_id);
  const settledBad = ['failed', 'cancelled', 'timed_out', 'unknown'].includes(r.status);
  return {
    id: r.execution_id,
    taskId: r.task_id,
    workflowId: r.workflow_id,
    workflowName: r.workflow_name,
    repository: r.repository,
    branch: r.branch,
    status: r.status,
    requestedAt: r.requested_at,
    dispatchedAt: r.dispatched_at,
    startedAt: r.started_at,
    completedAt: r.completed_at,
    runId: r.github_run_id,
    runUrl: r.github_run_url ?? (r.repository ? `https://github.com/${r.repository}/actions` : null),
    conclusion: r.conclusion,
    error: r.error_message,
    retryCount: r.retry_count,
    retryOf: r.retry_of,
    initiatedBy: r.initiated_by,
    retryable: settledBad && allowed && !activeKeys.has(r.workflow_id),
  };
}

export async function listExecutions(env: Env, limit = 30): Promise<WorkflowExecutionDto[]> {
  const rows = await all<ExecRow>(env.DB, `SELECT * FROM workflow_executions ORDER BY requested_at DESC LIMIT ?`, limit);
  const active = new Set((await all<{ workflow_id: string }>(env.DB, `SELECT DISTINCT workflow_id FROM workflow_executions WHERE status IN ${ACTIVE_SQL}`)).map((r) => r.workflow_id));
  return rows.map((r) => toDto(r, env, active));
}

export async function getExecution(env: Env, id: string): Promise<WorkflowExecutionDto | null> {
  const r = await first<ExecRow>(env.DB, `SELECT * FROM workflow_executions WHERE execution_id = ?`, id);
  if (!r) return null;
  const active = new Set((await all<{ workflow_id: string }>(env.DB, `SELECT DISTINCT workflow_id FROM workflow_executions WHERE status IN ${ACTIVE_SQL}`)).map((x) => x.workflow_id));
  return toDto(r, env, active);
}

/** 같은 워크플로의 진행 중 실행(최근 1시간) */
export async function activeExecutionFor(env: Env, workflowId: string, now: Date): Promise<ExecRow | null> {
  return first<ExecRow>(
    env.DB,
    `SELECT * FROM workflow_executions WHERE workflow_id = ? AND status IN ${ACTIVE_SQL} AND requested_at >= ? ORDER BY requested_at DESC LIMIT 1`,
    workflowId,
    new Date(now.getTime() - DUPLICATE_WINDOW_MS).toISOString(),
  );
}

export async function nextExecutionCheckAt(env: Env): Promise<string | null> {
  return (await first<{ t: string }>(env.DB, `SELECT next_check_at AS t FROM workflow_executions WHERE status IN ${ACTIVE_SQL} AND next_check_at IS NOT NULL ORDER BY next_check_at LIMIT 1`))?.t ?? null;
}

async function update(env: Env, now: Date, id: string, patch: Partial<ExecRow>) {
  const keys = Object.keys(patch) as (keyof ExecRow)[];
  if (!keys.length) return;
  await run(env.DB, `UPDATE workflow_executions SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE execution_id = ?`, ...keys.map((k) => patch[k] ?? null), now.toISOString(), id);
}

async function taskEvent(env: Env, now: Date, taskId: string | null, kind: string, text: string, status?: 'done' | 'failed') {
  if (!taskId) return;
  await run(env.DB, `INSERT INTO task_events (task_id, at, kind, text) VALUES (?,?,?,?)`, taskId, now.toISOString(), kind, text.slice(0, 300));
  if (status) await run(env.DB, `UPDATE tasks SET status = ?, updated_at = ? WHERE id = ? AND status = 'running'`, status, now.toISOString(), taskId);
}

// ---------------- dispatch ----------------
export interface DispatchResult {
  ok: boolean;
  /** 이미 같은 키/같은 워크플로가 진행 중이라 새로 보내지 않았음 */
  duplicate: boolean;
  execution: WorkflowExecutionDto | null;
  message: string;
}

export async function dispatchWorkflow(
  env: Env,
  deps: AppDeps,
  w: WorkflowEntry,
  opts: { taskId?: string | null; initiatedBy: WorkflowExecutionDto['initiatedBy']; idempotencyKey: string; retryOf?: string | null },
): Promise<DispatchResult> {
  const now = deps.now();
  // 1) 멱등: 같은 키로 이미 만든 기록이 있으면 다시 보내지 않는다(승인 버튼 두 번, 재전송 등)
  const same = await first<ExecRow>(env.DB, `SELECT * FROM workflow_executions WHERE idempotency_key = ?`, opts.idempotencyKey);
  if (same) return { ok: true, duplicate: true, execution: await getExecution(env, same.execution_id), message: '같은 요청이 이미 처리됐어요.' };
  // 2) 같은 워크플로가 이미 돌고 있으면 막는다
  const active = await activeExecutionFor(env, w.key, now);
  if (active) return { ok: false, duplicate: true, execution: await getExecution(env, active.execution_id), message: `${w.label}은(는) 이미 실행 중이에요. 끝난 뒤에 다시 요청해 주세요.` };

  const id = newId('wfx');
  const ref = w.ref ?? 'main';
  const retryCount = opts.retryOf ? ((await first<{ n: number }>(env.DB, `SELECT retry_count AS n FROM workflow_executions WHERE execution_id = ?`, opts.retryOf))?.n ?? 0) + 1 : 0;
  try {
    await run(
      env.DB,
      `INSERT INTO workflow_executions (execution_id, task_id, workflow_id, workflow_name, workflow_file, repository, branch, status, requested_at, retry_count, retry_of, initiated_by, idempotency_key, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,'dispatching',?,?,?,?,?,?,?)`,
      id,
      opts.taskId ?? null,
      w.key,
      w.label,
      w.workflow,
      w.repo,
      ref,
      now.toISOString(),
      retryCount,
      opts.retryOf ?? null,
      opts.initiatedBy,
      opts.idempotencyKey,
      now.toISOString(),
      now.toISOString(),
    );
  } catch {
    // UNIQUE(idempotency_key) 경합 — 다른 요청이 먼저 넣었다
    const again = await first<ExecRow>(env.DB, `SELECT * FROM workflow_executions WHERE idempotency_key = ?`, opts.idempotencyKey);
    return { ok: true, duplicate: true, execution: again ? await getExecution(env, again.execution_id) : null, message: '같은 요청이 이미 처리됐어요.' };
  }

  if (env.APP_MODE === 'demo' || !env.RANG_DISPATCH_TOKEN) {
    await update(env, now, id, { status: 'failed', error_message: '실행 토큰(RANG_DISPATCH_TOKEN)이 없어 보내지 않음', completed_at: now.toISOString() });
    return { ok: false, duplicate: false, execution: await getExecution(env, id), message: `${w.label} 재실행은 토큰(RANG_DISPATCH_TOKEN)이 없어 실행하지 않았어요.` };
  }

  const url = `${GH}/repos/${w.repo}/actions/workflows/${encodeURIComponent(w.workflow)}/dispatches`;
  const body: Record<string, unknown> = { ref, return_run_details: true };
  if (w.correlationInput) body.inputs = { [w.correlationInput]: id };
  const send = (b: Record<string, unknown>) => deps.fetch(url, { method: 'POST', headers: { ...ghHeaders(env), 'content-type': 'application/json' }, body: JSON.stringify(b) });
  let res: Response;
  try {
    res = await send(body);
    // return_run_details 를 모르는 환경이면 422 → 실행되지 않았으므로 그 매개변수 없이 한 번만 다시 보낸다
    if (res.status === 422) {
      const text = await res.text();
      if (/return_run_details/i.test(text)) {
        delete body.return_run_details;
        res = await send(body);
      } else res = new Response(text, { status: 422 });
    }
  } catch (err) {
    // 네트워크 오류: GitHub 가 받았는지 알 수 없다 → 기록을 보존하고 run 이 나타나는지 확인한다
    const t = deps.now();
    await update(env, t, id, { error_message: `요청 중 연결 오류: ${redact((err as Error).message, 120)}`, dispatched_at: t.toISOString(), next_check_at: new Date(t.getTime() + backoffMs(0)).toISOString() });
    return { ok: true, duplicate: false, execution: await getExecution(env, id), message: `${w.label} 실행 요청 중 연결이 끊겼어요. 실제로 시작됐는지 GitHub에서 확인하고 있어요.` };
  }

  const t = deps.now();
  if (res.status === 204 || res.status === 200) {
    let linked: { id: number; url: string | null } | null = null;
    if (res.status === 200) linked = runFromDispatchResponse(await res.json().catch(() => null));
    await update(env, t, id, {
      status: 'accepted',
      dispatched_at: t.toISOString(),
      next_check_at: new Date(t.getTime() + backoffMs(0)).toISOString(),
      ...(linked ? { github_run_id: linked.id, github_run_url: linked.url ?? `https://github.com/${w.repo}/actions/runs/${linked.id}`, match_method: 'dispatch_response' } : {}),
    });
    await taskEvent(env, t, opts.taskId ?? null, 'dispatched', linked ? `실행 요청 접수 · GitHub 실행 #${linked.id}` : '실행 요청 접수(GitHub run 찾는 중)');
    return { ok: true, duplicate: false, execution: await getExecution(env, id), message: `${w.label} 실행을 요청했어요. 요청 접수일 뿐이라 실제 결과는 끝날 때까지 추적해서 알려 드릴게요.` };
  }
  const detail = redact((await res.text().catch(() => '')).slice(0, 200), 200);
  await update(env, t, id, { status: 'failed', error_message: `실행 요청 거절(HTTP ${res.status})${detail ? ` ${detail}` : ''}`.slice(0, 300), completed_at: t.toISOString() });
  return { ok: false, duplicate: false, execution: await getExecution(env, id), message: `${w.label} 실행 요청이 실패했어요(HTTP ${res.status}).` };
}

// ---------------- 상태 확인(Agenda 알람) ----------------
export async function ghJson<T>(env: Env, deps: AppDeps, url: string): Promise<{ ok: boolean; status: number; body: T | null }> {
  const res = await deps.fetch(url, { headers: ghHeaders(env) });
  // 401 은 토큰 자체의 문제라 남긴다. 403·404 는 저장소마다 다를 수 있어 전체 점검이 따로 본다
  if (res.ok) await noteConnector(env, deps.now(), 'github_actions', true);
  else if (res.status === 401) await noteConnector(env, deps.now(), 'github_actions', false, '토큰이 거부됨(HTTP 401)');
  if (!res.ok) return { ok: false, status: res.status, body: null };
  return { ok: true, status: res.status, body: (await res.json()) as T };
}

/** 실패한 run 의 첫 실패 작업·단계 이름(로그 본문은 내려받지 않는다) */
async function failureSummary(env: Env, deps: AppDeps, repo: string, runId: number): Promise<string | null> {
  try {
    const r = await ghJson<{ jobs: { name: string; conclusion: string | null; steps?: { name: string; conclusion: string | null }[] }[] }>(env, deps, `${GH}/repos/${repo}/actions/runs/${runId}/jobs?per_page=20`);
    const job = r.body?.jobs.find((j) => j.conclusion && j.conclusion !== 'success' && j.conclusion !== 'skipped');
    if (!job) return null;
    const step = job.steps?.find((s) => s.conclusion === 'failure' || s.conclusion === 'timed_out');
    return `작업 “${job.name}”${step ? ` · 단계 “${step.name}”` : ''} ${job.conclusion}`.slice(0, 200);
  } catch {
    return null;
  }
}

export interface Transition {
  executionId: string;
  workflowName: string;
  from: ExecutionStatus;
  to: ExecutionStatus;
}

const TERMINAL: ExecutionStatus[] = ['completed', 'failed', 'cancelled', 'timed_out', 'unknown'];

/** 확인할 때가 된 실행만 본다(최대 5개/회). 끝난 실행은 다시 조회하지 않는다. */
export async function pollExecutions(env: Env, deps: AppDeps, limit = 5): Promise<Transition[]> {
  const now = deps.now();
  const due = await all<ExecRow>(env.DB, `SELECT * FROM workflow_executions WHERE status IN ${ACTIVE_SQL} AND next_check_at IS NOT NULL AND next_check_at <= ? ORDER BY next_check_at LIMIT ?`, now.toISOString(), limit);
  const out: Transition[] = [];
  for (const e of due) {
    try {
      const t = await checkOne(env, deps, e);
      if (t) out.push(t);
    } catch (err) {
      // GitHub 장애: 기록은 그대로 두고 다음 확인을 미룬다(횟수는 센다 → 끝없이 돌지 않음)
      const t = deps.now();
      const count = e.check_count + 1;
      await update(env, t, e.execution_id, { check_count: count, error_message: `상태 확인 실패: ${redact((err as Error).message, 100)}`, next_check_at: count >= MAX_CHECKS ? null : new Date(t.getTime() + backoffMs(count)).toISOString() });
      if (count >= MAX_CHECKS) out.push(await settle(env, deps, e, 'unknown', { error_message: '상태 확인을 여러 번 실패해 추적을 멈춤' }));
    }
  }
  return out;
}

async function settle(env: Env, deps: AppDeps, e: ExecRow, to: ExecutionStatus, patch: Partial<ExecRow>): Promise<Transition> {
  const t = deps.now();
  await update(env, t, e.execution_id, { ...patch, status: to, next_check_at: null, completed_at: patch.completed_at ?? t.toISOString() });
  const link = patch.github_run_url ?? e.github_run_url;
  const err = patch.error_message ?? e.error_message;
  const text: Record<string, string> = {
    completed: `완료 · 결과 ${patch.conclusion ?? e.conclusion ?? 'success'}`,
    failed: `실패${err ? ` · ${err}` : ''}`,
    cancelled: '취소됨(GitHub)',
    timed_out: '추적 시간 초과 · GitHub에서 직접 확인 필요',
    unknown: `결과 확인 불가${err ? ` · ${err}` : ''}`,
  };
  await taskEvent(env, t, e.task_id, to, text[to] ?? to, to === 'completed' ? 'done' : 'failed');
  await recordWorkflowChange(env, t, e, to, err, link ?? null);
  return { executionId: e.execution_id, workflowName: e.workflow_name, from: e.status, to };
}

/** 실행 결과를 변화 감지 엔진에 남긴다(실패=중요, 완료=보통). 알림 발송은 watch/deliver 가 한다. */
async function recordWorkflowChange(env: Env, now: Date, e: ExecRow, to: ExecutionStatus, err: string | null, link: string | null) {
  if (!TERMINAL.includes(to)) return;
  const ok = to === 'completed';
  await recordChange(env.DB, now, {
    source: `workflow:${e.workflow_id}`,
    category: 'workflow',
    kind: ok ? 'run_completed' : `run_${to}`,
    severity: ok ? 'normal' : 'critical',
    title: ok ? `${e.workflow_name} 자동화 실행 완료` : to === 'failed' ? `${e.workflow_name} 자동화 실행 실패` : `${e.workflow_name} 자동화 결과 확인 필요(${to === 'cancelled' ? '취소됨' : to === 'timed_out' ? '추적 시간 초과' : '확인 불가'})`,
    detail: ok ? null : err,
    href: link,
    ref: e.execution_id,
    fingerprint: `workflow:${e.execution_id}:${to}`,
    previous: { status: e.status },
    current: { status: to },
  });
}

async function checkOne(env: Env, deps: AppDeps, e: ExecRow): Promise<Transition | null> {
  const now = deps.now();
  const count = e.check_count + 1;
  const dispatchedMs = new Date(e.dispatched_at ?? e.requested_at).getTime();

  // run 이 아직 연결되지 않았으면 찾는다
  let runId = e.github_run_id;
  let runUrl = e.github_run_url;
  if (!runId) {
    const since = new Date(dispatchedMs - 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const q = new URLSearchParams({ event: 'workflow_dispatch', branch: e.branch, per_page: '20', created: `>=${since}` });
    const r = await ghJson<{ workflow_runs: GhRun[] }>(env, deps, `${GH}/repos/${e.repository}/actions/workflows/${encodeURIComponent(e.workflow_file)}/runs?${q}`);
    if (!r.ok) throw new Error(`runs 조회 HTTP ${r.status}`);
    const linked = new Set((await all<{ id: number }>(env.DB, `SELECT github_run_id AS id FROM workflow_executions WHERE repository = ? AND github_run_id IS NOT NULL`, e.repository)).map((x) => x.id));
    const corr = workflowList(env).find((w) => w.key === e.workflow_id)?.correlationInput ? e.execution_id : null;
    const m = matchRun(r.body?.workflow_runs ?? [], { branch: e.branch, dispatchedAt: e.dispatched_at ?? e.requested_at, correlationId: corr }, linked);
    if (!m.run) {
      if (now.getTime() - dispatchedMs > MATCH_WINDOW_MS || count >= MAX_CHECKS) {
        return settle(env, deps, e, 'unknown', { check_count: count, error_message: m.ambiguous ? '비슷한 시각의 실행이 여러 개라 이 요청의 실행을 확정하지 못함' : '요청 뒤 15분 안에 해당 실행을 찾지 못함' });
      }
      await update(env, now, e.execution_id, { check_count: count, next_check_at: new Date(now.getTime() + backoffMs(count)).toISOString() });
      return null;
    }
    runId = m.run.id;
    runUrl = m.run.html_url;
    const method = m.method;
    try {
      await update(env, now, e.execution_id, { github_run_id: runId, github_run_url: runUrl, match_method: method });
    } catch {
      // 다른 기록이 같은 run 을 먼저 가져갔다(유일 인덱스) → 이번엔 연결하지 않는다
      await update(env, now, e.execution_id, { check_count: count, next_check_at: new Date(now.getTime() + backoffMs(count)).toISOString() });
      return null;
    }
    await taskEvent(env, now, e.task_id, 'linked', `GitHub 실행 #${runId} 연결`);
  }

  const r = await ghJson<GhRun>(env, deps, `${GH}/repos/${e.repository}/actions/runs/${runId}`);
  if (!r.ok || !r.body) throw new Error(`run 조회 HTTP ${r.status}`);
  const gh = r.body;
  const to = mapRunStatus(gh);
  const base: Partial<ExecRow> = { check_count: count, github_run_url: gh.html_url ?? runUrl, started_at: e.started_at ?? gh.run_started_at ?? null };
  if (to === 'completed' || to === 'failed' || to === 'cancelled') {
    const summary = to === 'failed' ? await failureSummary(env, deps, e.repository, runId) : null;
    return settle(env, deps, e, to, { ...base, conclusion: gh.conclusion, completed_at: gh.updated_at ?? now.toISOString(), error_message: summary ?? (to === 'failed' ? `결과 ${gh.conclusion}` : null) });
  }
  if (now.getTime() - dispatchedMs > TRACK_DEADLINE_MS || count >= MAX_CHECKS) {
    return settle(env, deps, e, 'timed_out', { ...base, error_message: `${Math.round(TRACK_DEADLINE_MS / 3600_000)}시간 안에 끝나지 않아 추적을 멈춤` });
  }
  await update(env, now, e.execution_id, { ...base, status: to, next_check_at: new Date(now.getTime() + backoffMs(count)).toISOString() });
  if (to !== e.status) {
    if (to === 'in_progress') await taskEvent(env, now, e.task_id, 'started', 'GitHub에서 실행 시작');
    return { executionId: e.execution_id, workflowName: e.workflow_name, from: e.status, to };
  }
  return null;
}

/** 오래된 기록 정리(90일). 진행 중 기록은 지우지 않는다. */
export async function pruneExecutions(env: Env, now: Date) {
  await run(env.DB, `DELETE FROM workflow_executions WHERE requested_at < ? AND status NOT IN ${ACTIVE_SQL}`, new Date(now.getTime() - 90 * 86400_000).toISOString());
}

export const isActive = (s: ExecutionStatus) => EXECUTION_ACTIVE.includes(s);
