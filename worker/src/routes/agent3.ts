// 랭 3.0 API(추가만): 작업함(Task Engine)·커넥터 허브·목표·제안·활동 기록·자기 진단·콘솔 요약.
// 기존 /api/* 세션 검사 미들웨어 뒤에 같은 앱에 붙는다. 기존 경로·응답 형식은 바꾸지 않는다.
import type { Hono } from 'hono';
import { z } from 'zod';
import { AGENT_TASK_STATUSES, DEFAULT_TASK_NOTIFY_PREFS, GOAL_CATEGORIES, type AgentOverviewDto, type AgentTaskStatus, type TaskNotifyPrefsDto } from '../../../shared/types';
import { listActivity } from '../activity/log';
import { pokeAgenda } from '../agenda/Agenda';
import { lastDiagnostics, runDiagnostics } from '../diag/selfcheck';
import type { AppDeps, Env } from '../env';
import { listConnectors, PermissionError, setConnectorEnabled, setPermission } from '../hub/registry';
import { badRequest, conflict, notFound } from '../lib/http';
import { audit, getSetting, putSetting } from '../lib/kv';
import { addGoalStep, createGoal, deleteGoal, getGoal, GoalError, listGoals, setGoalStep, updateGoal } from '../proactive/goals';
import { acceptSuggestion, decideSuggestion, getProactivePrefs, listSuggestions, putProactivePrefs, SuggestionError } from '../proactive/suggestions';
import type { AppVars } from '../security/session';
import { advanceTask, cancelTask, completeHandoff, pauseTask, resumeTask, retryTask, skipStep, TaskControlError } from '../taskengine/control';
import { TASK_NOTIFY_KEY } from '../taskengine/runner';
import { getAgentTask, listAgentTasks } from '../taskengine/store';
import { OPEN_STATUSES } from '../taskengine/states';

const FILTERS: Record<string, AgentTaskStatus[]> = {
  open: OPEN_STATUSES,
  running: ['planning', 'queued', 'running'],
  waiting: ['pending_approval', 'waiting_user'],
  paused: ['paused'],
  failed: ['failed', 'expired'],
  completed: ['completed'],
  cancelled: ['cancelled'],
};

const permInput = z.object({ mode: z.enum(['allow', 'ask', 'deny']).nullable(), expiresAt: z.string().datetime().nullable().optional(), once: z.boolean().optional() });
const goalInput = z.object({ title: z.string().min(1).max(60), description: z.string().max(300).optional(), category: z.enum(GOAL_CATEGORIES).optional(), targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), priority: z.number().int().min(1).max(3).optional(), steps: z.array(z.string().min(1).max(60)).max(12).optional() });
const goalPatch = z.object({ title: z.string().min(1).max(60).optional(), status: z.enum(['active', 'paused', 'done', 'dropped']).optional(), targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), priority: z.number().int().min(1).max(3).optional(), description: z.string().max(300).optional() });
const proactiveInput = z.object({ enabled: z.boolean().optional(), kinds: z.record(z.string(), z.boolean()).optional(), maxPerDay: z.number().int().min(0).max(10).optional() });
const taskNotifyInput = z.object({ waiting: z.boolean().optional(), completed: z.boolean().optional(), failed: z.boolean().optional() });

/** 모듈별 오류 → 표준 응답(404/409/400) */
function mapError(err: unknown): never {
  if (err instanceof TaskControlError) throw err.code === 'not_found' ? notFound(err.message) : err.code === 'invalid' ? badRequest(err.message) : conflict(err.message);
  if (err instanceof GoalError || err instanceof PermissionError) throw badRequest(err.message);
  if (err instanceof SuggestionError) throw conflict(err.message);
  throw err;
}
async function guard<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    return mapError(err);
  }
}

export function agent3Routes(app: Hono<{ Bindings: Env; Variables: AppVars }>, deps: AppDeps) {
  // ---------------- 작업함(Task Engine) ----------------
  app.get('/api/agent-tasks', async (c) => {
    const f = c.req.query('filter') ?? c.req.query('status') ?? 'all';
    const statuses = FILTERS[f] ?? ((AGENT_TASK_STATUSES as readonly string[]).includes(f) ? [f as AgentTaskStatus] : undefined);
    return c.json({ ok: true, data: await listAgentTasks(c.env.DB, { statuses, limit: Math.min(Number(c.req.query('limit') ?? 50) || 50, 100) }) });
  });
  app.get('/api/agent-tasks/:id', async (c) => {
    const t = await getAgentTask(c.env.DB, c.req.param('id'));
    if (!t) throw notFound();
    return c.json({ ok: true, data: { task: t, activity: await listActivity(c.env.DB, { taskId: t.id, limit: 50 }) } });
  });
  const ctl = (name: string, fn: (env: Env, id: string) => Promise<unknown>) =>
    app.post(`/api/agent-tasks/:id/${name}`, async (c) => {
      const out = await guard(fn(c.env, c.req.param('id')));
      await audit(c.env.DB, deps.now(), `agent_task.${name}`, c.req.param('id'), undefined);
      await pokeAgenda(c.env).catch(() => undefined);
      return c.json({ ok: true, data: out });
    });
  ctl('pause', (env, id) => pauseTask(env, deps, id));
  ctl('resume', (env, id) => resumeTask(env, deps, id));
  ctl('cancel', (env, id) => cancelTask(env, deps, id));
  ctl('retry', (env, id) => retryTask(env, deps, id));
  ctl('skip', (env, id) => skipStep(env, deps, id));
  ctl('advance', async (env, id) => (await advanceTask(env, deps, id)).task);
  app.post('/api/agent-tasks/:id/handoff', async (c) => {
    const { note } = z.object({ note: z.string().max(300).default('') }).parse(await c.req.json().catch(() => ({})));
    const t = await guard(completeHandoff(c.env, deps, c.req.param('id'), note));
    await audit(c.env.DB, deps.now(), 'agent_task.handoff_done', t.id, undefined);
    return c.json({ ok: true, data: t });
  });

  // ---------------- 커넥터 허브 · 권한 ----------------
  app.get('/api/connectors', async (c) => c.json({ ok: true, data: await listConnectors(c.env, deps.now()) }));
  app.put('/api/connectors/:id/actions/:action', async (c) => {
    const body = permInput.parse(await c.req.json());
    await guard(setPermission(c.env, deps.now(), c.req.param('id'), c.req.param('action'), body));
    await audit(c.env.DB, deps.now(), body.mode ? 'permission.set' : 'permission.revoke', `${c.req.param('id')}.${c.req.param('action')}`, body.mode ?? 'default');
    return c.json({ ok: true, data: await listConnectors(c.env, deps.now()) });
  });
  app.put('/api/connectors/:id/enabled', async (c) => {
    const { enabled } = z.object({ enabled: z.boolean() }).parse(await c.req.json());
    await guard(setConnectorEnabled(c.env, deps.now(), c.req.param('id'), enabled));
    await audit(c.env.DB, deps.now(), enabled ? 'connector.enable' : 'connector.disable', c.req.param('id'), undefined);
    return c.json({ ok: true, data: await listConnectors(c.env, deps.now()) });
  });

  // ---------------- 목표 ----------------
  app.get('/api/goals', async (c) => c.json({ ok: true, data: await listGoals(c.env.DB) }));
  app.post('/api/goals', async (c) => c.json({ ok: true, data: await guard(createGoal(c.env.DB, deps.now(), goalInput.parse(await c.req.json()))) }));
  app.patch('/api/goals/:id', async (c) => {
    const g = await guard(updateGoal(c.env.DB, deps.now(), c.req.param('id'), goalPatch.parse(await c.req.json())));
    if (!g) throw notFound();
    return c.json({ ok: true, data: g });
  });
  app.delete('/api/goals/:id', async (c) => {
    if (!(await deleteGoal(c.env.DB, c.req.param('id')))) throw notFound();
    return c.json({ ok: true, data: { deleted: true } });
  });
  app.post('/api/goals/:id/steps', async (c) => {
    const { title } = z.object({ title: z.string().min(1).max(60) }).parse(await c.req.json());
    const g = await guard(addGoalStep(c.env.DB, c.req.param('id'), title));
    if (!g) throw notFound();
    return c.json({ ok: true, data: g });
  });
  app.put('/api/goals/:id/steps/:step', async (c) => {
    const { status } = z.object({ status: z.enum(['todo', 'done', 'skipped']) }).parse(await c.req.json());
    const g = await guard(setGoalStep(c.env.DB, deps.now(), c.req.param('id'), c.req.param('step'), status, 'user'));
    if (!g) throw notFound();
    return c.json({ ok: true, data: g });
  });
  app.get('/api/goals/:id', async (c) => {
    const g = await getGoal(c.env.DB, c.req.param('id'));
    if (!g) throw notFound();
    return c.json({ ok: true, data: g });
  });

  // ---------------- 제안 ----------------
  app.get('/api/suggestions', async (c) => c.json({ ok: true, data: await listSuggestions(c.env.DB, { open: c.req.query('all') !== '1', limit: 30 }) }));
  app.post('/api/suggestions/:id/accept', async (c) => {
    const out = await guard(acceptSuggestion(c.env, deps, c.req.param('id')));
    await pokeAgenda(c.env).catch(() => undefined);
    return c.json({ ok: true, data: out });
  });
  app.post('/api/suggestions/:id/dismiss', async (c) => c.json({ ok: true, data: await guard(decideSuggestion(c.env, deps.now(), c.req.param('id'), 'dismissed')) }));
  app.post('/api/suggestions/:id/snooze', async (c) => {
    const { hours } = z.object({ hours: z.number().int().min(1).max(24 * 14).default(24) }).parse(await c.req.json().catch(() => ({})));
    return c.json({ ok: true, data: await guard(decideSuggestion(c.env, deps.now(), c.req.param('id'), 'snoozed', hours)) });
  });

  // ---------------- 설정: 선제적 제안 · 작업 알림 ----------------
  app.get('/api/proactive/prefs', async (c) => c.json({ ok: true, data: await getProactivePrefs(c.env) }));
  app.put('/api/proactive/prefs', async (c) => c.json({ ok: true, data: await putProactivePrefs(c.env, deps.now(), proactiveInput.parse(await c.req.json())) }));
  app.get('/api/agent-tasks-notify', async (c) => c.json({ ok: true, data: { ...DEFAULT_TASK_NOTIFY_PREFS, ...(await getSetting<Partial<TaskNotifyPrefsDto>>(c.env.DB, TASK_NOTIFY_KEY, {})) } }));
  app.put('/api/agent-tasks-notify', async (c) => {
    const patch = taskNotifyInput.parse(await c.req.json());
    const next: TaskNotifyPrefsDto = { ...DEFAULT_TASK_NOTIFY_PREFS, ...(await getSetting<Partial<TaskNotifyPrefsDto>>(c.env.DB, TASK_NOTIFY_KEY, {})), ...patch };
    await putSetting(c.env.DB, TASK_NOTIFY_KEY, next, deps.now());
    return c.json({ ok: true, data: next });
  });

  // ---------------- 활동 기록 · 자기 진단 ----------------
  app.get('/api/activity', async (c) => {
    const kinds = c.req.query('kinds')?.split(',').filter(Boolean);
    return c.json({ ok: true, data: await listActivity(c.env.DB, { since: c.req.query('since'), kinds, taskId: c.req.query('task'), limit: Math.min(Number(c.req.query('limit') ?? 50) || 50, 200) }) });
  });
  app.get('/api/diagnostics', async (c) => c.json({ ok: true, data: await lastDiagnostics(c.env) }));
  app.post('/api/diagnostics/run', async (c) => {
    const { mode } = z.object({ mode: z.enum(['quick', 'full']).default('full') }).parse(await c.req.json().catch(() => ({})));
    return c.json({ ok: true, data: await runDiagnostics(c.env, deps, mode) });
  });

  // 콘솔 요약(외부 호출 없이 DB 만)
  app.get('/api/agent/overview', async (c) => {
    const open = await listAgentTasks(c.env.DB, { statuses: OPEN_STATUSES, limit: 20 });
    const [sug] = await listSuggestions(c.env.DB, { open: true, limit: 1 });
    const d = await lastDiagnostics(c.env);
    const data: AgentOverviewDto = {
      running: open.filter((t) => ['planning', 'queued', 'running'].includes(t.status)).map((t) => ({ id: t.id, title: t.title, status: t.status, currentStep: t.currentStep, totalSteps: t.totalSteps })),
      waiting: open.filter((t) => ['pending_approval', 'waiting_user', 'paused'].includes(t.status)).map((t) => ({ id: t.id, title: t.title, reason: t.waitingReason })),
      suggestion: sug ? { id: sug.id, title: sug.title, reason: sug.reason } : null,
      system: { overall: d?.overall ?? 'unknown', at: d?.at ?? null, issues: (d?.checks ?? []).filter((x) => x.state === 'error' || x.state === 'disconnected' || x.state === 'degraded').map((x) => `${x.label} ${x.detail}`).slice(0, 3) },
    };
    return c.json({ ok: true, data });
  });
}
