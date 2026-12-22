// 랭 5.0 API. 각 기능은 표가 없거나 롤백 플래그가 꺼져 있으면 404 와 이유를 돌려준다.
import type { Hono } from 'hono';
import { PROJECT_EVENT_KINDS } from '../../../shared/projects';
import { addProjectEvent, createProject, deleteProject, deleteProjectEvent, overviews, ProjectError, updateProject } from '../projects/engine';
import { listGoals } from '../proactive/goals';
import { MODES } from '../../../shared/personal';
import { endMode, ModeError, modeState, startMode } from '../personal/modes';
import { confirmObservation, deleteObservation, getObservePrefs, listObservations, ObserveError, putObservePrefs, rejectObservation, resetObservations } from '../personal/observe';
import { AUTOMATION_TEMPLATES, AUTOMATION_TEMPLATE_LABEL, AUTOMATION_TEMPLATE_TEXT, type AutomationSpec } from '../../../shared/automation';
import { AutomationError, createAutomation, deleteAutomation, dryRun, getAutomation, listAutomationRuns, listAutomations, updateAutomation } from '../automation/engine';
import { parseAutomationKo, specZ } from '../automation/spec';
import { workflowList } from '../workflows/tracker';
import { z } from 'zod';
import { INSIGHT_RULES } from '../../../shared/insight';
import type { AppDeps, Env } from '../env';
import { featureOn, featureState, type FeatureName } from '../lib/features';
import { purgeDeleted } from '../report/rollup';
import { conflict, notFound } from '../lib/http';
import type { AppVars } from '../security/session';
import { getBuffers, getProposal, parseReplan, propose, BUFFER_KEY } from '../replan/engine';
import { getSetting, putSetting } from '../lib/kv';
import { DEFAULT_SETTINGS, type SettingsDto } from '../../../shared/types';
import { SETTINGS_KEY } from './auth';
import { badRequest } from '../lib/http';
import { acceptInsight, computeInsights, dismissInsight, explainInsight, getInsight, getInsightPrefs, InsightError, putInsightPrefs } from '../insight/engine';

export type App50 = Hono<{ Bindings: Env; Variables: AppVars }>;

export async function gate(env: Env, name: FeatureName) {
  const s = await featureState(env.DB, name);
  if (!s.on) throw notFound(s.reason ?? '꺼져 있어요.');
}
export const asConflict = async <T>(p: Promise<T>, E: new (...a: never[]) => Error): Promise<T> => {
  try {
    return await p;
  } catch (e) {
    if (e instanceof E) throw conflict(e.message);
    throw e;
  }
};

export function rang50Routes(app: App50, deps: AppDeps) {
  // ---------------- R50-01 상황 판단 ----------------
  app.get('/api/insights', async (c) => {
    await gate(c.env, 'insight');
    const q = z.object({ rules: z.string().max(300).optional() }).parse(c.req.query());
    const rules = q.rules ? z.array(z.enum(INSIGHT_RULES)).parse(q.rules.split(',')) : undefined;
    return c.json({ ok: true, data: await computeInsights(c.env, deps, { rules }) });
  });
  app.get('/api/insights/prefs', async (c) => {
    await gate(c.env, 'insight');
    return c.json({ ok: true, data: await getInsightPrefs(c.env) });
  });
  app.put('/api/insights/prefs', async (c) => {
    await gate(c.env, 'insight');
    const b = z
      .object({
        on: z.boolean().optional(),
        maxPerDay: z.number().int().min(0).max(20).optional(),
        ruleOrder: z.array(z.enum(INSIGHT_RULES)).max(8).optional(),
        rules: z.partialRecord(z.enum(INSIGHT_RULES), z.boolean()).optional(),
        prepMinutes: z.number().int().min(0).max(240).nullable().optional(),
      })
      .strict()
      .parse(await c.req.json());
    return c.json({ ok: true, data: await putInsightPrefs(c.env, deps.now(), b) });
  });
  app.get('/api/insights/:id', async (c) => {
    await gate(c.env, 'insight');
    const d = await getInsight(c.env, c.req.param('id'));
    if (!d) throw notFound('없는 제안이에요.');
    return c.json({ ok: true, data: { insight: d, why: explainInsight(d) } });
  });
  app.post('/api/insights/:id/dismiss', async (c) => {
    await gate(c.env, 'insight');
    return c.json({ ok: true, data: await asConflict(dismissInsight(c.env, deps.now(), c.req.param('id')), InsightError) });
  });
  app.post('/api/insights/:id/accept', async (c) => {
    await gate(c.env, 'insight');
    return c.json({ ok: true, data: await asConflict(acceptInsight(c.env, deps.now(), c.req.param('id')), InsightError) });
  });

  // ---------------- R50-02 일정 재계획 ----------------
  app.post('/api/replan/propose', async (c) => {
    const b = z.object({ text: z.string().min(1).max(300) }).parse(await c.req.json());
    const r = parseReplan(b.text, deps.now(), await getBuffers(c.env), true);
    if (!r) throw badRequest('범위와 필요한 시간을 함께 말해 주세요. 예: 내일 13~18시에 3시간');
    if ('missing' in r) throw badRequest(`${r.missing}를 알려 주세요.`);
    return c.json({ ok: true, data: await propose(c.env, deps, r) });
  });
  app.get('/api/replan/:id', async (c) => {
    const p = await getProposal(c.env, c.req.param('id'));
    if (!p) throw notFound('없는 제안이에요.');
    return c.json({ ok: true, data: p });
  });
  app.post('/api/replan/:id/apply', async (c) => {
    const b = z.object({ no: z.number().int().min(1).max(3).optional(), option: z.enum(['extend', 'split', 'otherDay']).optional() }).strict().parse(await c.req.json());
    const settings: SettingsDto = { ...DEFAULT_SETTINGS, ...(await getSetting<Partial<SettingsDto>>(c.env.DB, SETTINGS_KEY, {})) };
    const { proposeApprovalOrText } = await import('../agent/loop');
    // 쓰기는 하지 않는다: 승인 카드만(캘린더 쓰기는 A3)
    const r = await proposeApprovalOrText(c.env, deps, settings, 'schedule_apply', { proposalId: c.req.param('id'), ...b });
    if (!r.taskId) throw conflict(r.text ?? '승인 카드를 만들지 못했어요.');
    return c.json({ ok: true, data: { taskId: r.taskId } });
  });
  app.get('/api/schedule/buffers', async (c) => c.json({ ok: true, data: await getBuffers(c.env) }));
  app.put('/api/schedule/buffers', async (c) => {
    const b = z.object({ beforeMin: z.number().int().min(0).max(180).optional(), afterMin: z.number().int().min(0).max(180).optional() }).strict().parse(await c.req.json());
    const next = { ...(await getBuffers(c.env)), ...b };
    await putSetting(c.env.DB, BUFFER_KEY, next, deps.now());
    return c.json({ ok: true, data: next });
  });
}

// ---------------- R50-03 조건부 자동화 ----------------

export function rang50AutomationRoutes(app: App50, deps: AppDeps) {
  app.get('/api/automations', async (c) => {
    await gate(c.env, 'automation');
    return c.json({ ok: true, data: { items: await listAutomations(c.env), templates: AUTOMATION_TEMPLATES.map((t) => ({ id: t, label: AUTOMATION_TEMPLATE_LABEL[t], text: AUTOMATION_TEMPLATE_TEXT[t] })) } });
  });
  app.get('/api/automations/runs', async (c) => {
    await gate(c.env, 'automation');
    return c.json({ ok: true, data: await listAutomationRuns(c.env, null, 50) });
  });
  app.post('/api/automations/preview', async (c) => {
    await gate(c.env, 'automation');
    const b = z.object({ text: z.string().min(1).max(300) }).strict().parse(await c.req.json());
    const d = parseAutomationKo(b.text, workflowList(c.env));
    if (!d) throw conflict('지원하는 조건으로 바꾸지 못했어요. 예제에서 골라 보세요.');
    if ('refuse' in d) throw conflict(d.refuse);
    return c.json({ ok: true, data: { draft: d, dry: await dryRun(c.env, deps, d) } });
  });
  const draftZ = z.object({ name: z.string().min(1).max(60), template: z.enum(AUTOMATION_TEMPLATES).nullable(), spec: specZ, cooldownMin: z.number().int().min(0).max(7 * 24 * 60), maxRuns: z.number().int().min(1).max(1000).nullable() }).strict();
  app.post('/api/automations', async (c) => {
    await gate(c.env, 'automation');
    const b = draftZ.parse(await c.req.json());
    return c.json({ ok: true, data: await asConflict(createAutomation(c.env, deps.now(), { ...b, spec: b.spec as AutomationSpec }), AutomationError) });
  });
  app.patch('/api/automations/:id', async (c) => {
    await gate(c.env, 'automation');
    const b = z.object({ name: z.string().min(1).max(60).optional(), enabled: z.boolean().optional(), cooldownMin: z.number().int().min(0).max(7 * 24 * 60).optional(), maxRuns: z.number().int().min(1).max(1000).nullable().optional(), spec: specZ.optional() }).strict().parse(await c.req.json());
    return c.json({ ok: true, data: await asConflict(updateAutomation(c.env, deps.now(), c.req.param('id'), { ...b, spec: b.spec as AutomationSpec | undefined }), AutomationError) });
  });
  app.delete('/api/automations/:id', async (c) => {
    await gate(c.env, 'automation');
    if (!(await deleteAutomation(c.env, c.req.param('id')))) throw notFound('없는 자동화예요.');
    if (await featureOn(c.env.DB, 'reports')) await purgeDeleted(c.env, deps.now());
    return c.json({ ok: true, data: { deleted: true } });
  });
  app.post('/api/automations/:id/dry-run', async (c) => {
    await gate(c.env, 'automation');
    const a = await getAutomation(c.env, c.req.param('id'));
    if (!a) throw notFound('없는 자동화예요.');
    return c.json({ ok: true, data: await dryRun(c.env, deps, a) });
  });
  app.get('/api/automations/:id/runs', async (c) => {
    await gate(c.env, 'automation');
    return c.json({ ok: true, data: await listAutomationRuns(c.env, c.req.param('id')) });
  });
}

// ---------------- R50-04 개인화와 모드 ----------------
export function rang50PersonalRoutes(app: App50, deps: AppDeps) {
  const modeZ = z.enum(MODES).exclude(['general']);
  app.get('/api/modes', async (c) => {
    // 모드 상태는 화면 전체가 읽는다: 기능이 꺼져 있으면 404 대신 on:false
    return c.json({ ok: true, data: await modeState(c.env, deps.now()) });
  });
  app.post('/api/modes', async (c) => {
    await gate(c.env, 'personal');
    const b = z.object({ mode: modeZ, minutes: z.number().int().min(5).max(24 * 60).nullable().optional(), until: z.string().datetime().nullable().optional() }).strict().parse(await c.req.json());
    const now = deps.now();
    const until = b.until ? new Date(b.until) : b.minutes ? new Date(now.getTime() + b.minutes * 60_000) : null;
    return c.json({ ok: true, data: await asConflict(startMode(c.env, deps, b.mode, until), ModeError) });
  });
  app.delete('/api/modes/:mode', async (c) => {
    await gate(c.env, 'personal');
    const m = c.req.param('mode');
    return c.json({ ok: true, data: await endMode(c.env, deps, m === 'all' ? null : modeZ.parse(m)) });
  });

  app.get('/api/observations', async (c) => {
    await gate(c.env, 'personal');
    return c.json({ ok: true, data: { prefs: await getObservePrefs(c.env), items: await listObservations(c.env) } });
  });
  app.put('/api/observations/prefs', async (c) => {
    await gate(c.env, 'personal');
    const b = z.object({ on: z.boolean().optional(), minDays: z.number().int().min(2).max(10).optional(), expireDays: z.number().int().min(7).max(180).optional() }).strict().parse(await c.req.json());
    return c.json({ ok: true, data: await putObservePrefs(c.env, deps.now(), b) });
  });
  app.post('/api/observations/reset', async (c) => {
    await gate(c.env, 'personal');
    return c.json({ ok: true, data: { deleted: await resetObservations(c.env) } });
  });
  app.post('/api/observations/:id/confirm', async (c) => {
    await gate(c.env, 'personal');
    const b = z.object({ label: z.string().min(1).max(120).optional() }).strict().parse(await c.req.json().catch(() => ({})));
    return c.json({ ok: true, data: await asConflict(confirmObservation(c.env, deps.now(), c.req.param('id'), b.label), ObserveError) });
  });
  app.post('/api/observations/:id/reject', async (c) => {
    await gate(c.env, 'personal');
    if (!(await rejectObservation(c.env, c.req.param('id')))) throw notFound('없는 관찰이에요.');
    return c.json({ ok: true, data: { rejected: true } });
  });
  app.delete('/api/observations/:id', async (c) => {
    await gate(c.env, 'personal');
    if (!(await deleteObservation(c.env, c.req.param('id')))) throw notFound('없는 관찰이에요.');
    return c.json({ ok: true, data: { deleted: true } });
  });
}

// ---------------- R50-05 프로젝트 관리 ----------------
export function rang50ProjectRoutes(app: App50, deps: AppDeps) {
  const docZ = z.object({ title: z.string().min(1).max(80), url: z.string().url().max(500) }).strict();
  const nullStr = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v === '' ? null : v));
  const projZ = z
    .object({
      name: z.string().trim().min(1).max(60),
      aliases: z.array(z.string().max(30)).max(8).optional(),
      goalId: nullStr(40),
      repo: nullStr(100),
      workflowKey: nullStr(40),
      hqKey: nullStr(60),
      deployUrl: nullStr(300),
      docs: z.array(docZ).max(10).optional(),
      nextAction: nullStr(200),
      status: z.enum(['active', 'paused', 'done']).optional(),
    })
    .strict();
  app.get('/api/projects', async (c) => {
    await gate(c.env, 'projects');
    return c.json({ ok: true, data: { items: await overviews(c.env, deps), workflows: workflowList(c.env).map((w) => ({ key: w.key, label: w.label })), goals: (await listGoals(c.env.DB)).map((g) => ({ id: g.id, title: g.title })) } });
  });
  app.post('/api/projects', async (c) => {
    await gate(c.env, 'projects');
    const b = projZ.parse(await c.req.json());
    return c.json({ ok: true, data: await asConflict(createProject(c.env, deps.now(), b), ProjectError) });
  });
  app.patch('/api/projects/:id', async (c) => {
    await gate(c.env, 'projects');
    const b = projZ.partial().parse(await c.req.json());
    return c.json({ ok: true, data: await asConflict(updateProject(c.env, deps.now(), c.req.param('id'), b), ProjectError) });
  });
  app.delete('/api/projects/:id', async (c) => {
    await gate(c.env, 'projects');
    if (!(await deleteProject(c.env, c.req.param('id')))) throw notFound('없는 프로젝트예요.');
    return c.json({ ok: true, data: { deleted: true } });
  });
  app.post('/api/projects/:id/events', async (c) => {
    await gate(c.env, 'projects');
    const b = z.object({ kind: z.enum(PROJECT_EVENT_KINDS), status: z.enum(['ok', 'failed', 'pending', 'unknown']), ref: nullStr(120), detail: nullStr(300), at: z.string().datetime().nullable().optional() }).strict().parse(await c.req.json());
    return c.json({ ok: true, data: await asConflict(addProjectEvent(c.env, deps.now(), c.req.param('id'), b), ProjectError) });
  });
  app.delete('/api/projects/:id/events/:eid', async (c) => {
    await gate(c.env, 'projects');
    if (!(await deleteProjectEvent(c.env, c.req.param('id'), c.req.param('eid')))) throw notFound('없는 기록이에요.');
    return c.json({ ok: true, data: { deleted: true } });
  });
}
