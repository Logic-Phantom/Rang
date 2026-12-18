// 랭 6.0 API. 각 기능은 표가 없거나 롤백 플래그가 꺼져 있으면 404 와 이유를 돌려준다.
import { z } from 'zod';
import type { AppDeps } from '../env';
import { audit } from '../lib/kv';
import { all } from '../lib/db';
import { notFound } from '../lib/http';
import { buildReport, ReportError } from '../report/report';
import { deleteRollups, getReportPrefs, putReportPrefs, reportState, reportTick } from '../report/rollup';
import { decideConflict, getPatterns } from '../goaltrack/patterns';
import { acceptBlock, GoalTrackError, reviewGoals, setStepMeta } from '../goaltrack/track';
import { isValidDate } from '../life/dates';
import { HANDOFF_NOTES, NODE_TYPES, REL_LABEL, type RelType } from '../../../shared/relations';
import { ProjectError } from '../projects/engine';
import { addHandoffNote, buildHandoff, scrub } from '../projects/handoff';
import { cutRelation, linkRelation, relationCandidates, relationGraph, RelationError, restoreRelation } from '../relations/graph';
import { asConflict, gate, type App50 } from './rang50';

const monthZ = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/);

// ---------------- R60-01 월간·연간 보고서 ----------------
export function rang60ReportRoutes(app: App50, deps: AppDeps) {
  app.get('/api/reports', async (c) => {
    await gate(c.env, 'reports');
    const q = z.discriminatedUnion('kind', [z.object({ kind: z.literal('month'), period: monthZ }), z.object({ kind: z.literal('year'), period: z.string().regex(/^20\d{2}$/) })]).parse(c.req.query());
    return c.json({ ok: true, data: await asConflict(buildReport(c.env, deps, q.kind, q.period), ReportError) });
  });
  const status = async (env: Parameters<typeof getReportPrefs>[0]) => ({
    prefs: await getReportPrefs(env),
    start: (await reportState(env, deps.now())).start,
    stored: await all<{ month: string; sections: number; updated_at: string }>(env.DB, `SELECT month, COUNT(*) AS sections, MAX(updated_at) AS updated_at FROM monthly_rollups GROUP BY month ORDER BY month DESC`),
  });
  app.get('/api/reports/status', async (c) => {
    await gate(c.env, 'reports');
    return c.json({ ok: true, data: await status(c.env) });
  });
  app.put('/api/reports/prefs', async (c) => {
    await gate(c.env, 'reports');
    const b = z.object({ on: z.boolean().optional(), keepMonths: z.number().int().min(13).max(120).optional() }).strict().parse(await c.req.json());
    await putReportPrefs(c.env, deps.now(), b);
    return c.json({ ok: true, data: await status(c.env) });
  });
  app.post('/api/reports/rebuild', async (c) => {
    await gate(c.env, 'reports');
    const r = await reportTick(c.env, deps, true);
    return c.json({ ok: true, data: { result: r, ...(await status(c.env)) } });
  });
  // 집계를 지우면 다시 만들지 않도록 사전 계산도 끈다(원문은 그대로)
  app.delete('/api/reports/stored', async (c) => {
    await gate(c.env, 'reports');
    const q = z.object({ month: monthZ.optional() }).parse(c.req.query());
    const n = await deleteRollups(c.env, q.month);
    if (!q.month) await putReportPrefs(c.env, deps.now(), { on: false });
    await audit(c.env.DB, deps.now(), 'reports.delete', q.month ?? 'all', String(n));
    return c.json({ ok: true, data: await status(c.env) });
  });
}

// ---------------- R60-02 목표 추적과 반복 문제 ----------------
const dateZ = z.string().refine(isValidDate, '없는 날짜예요');
export function rang60GoalRoutes(app: App50, deps: AppDeps) {
  app.get('/api/goal-review', async (c) => {
    await gate(c.env, 'goaltrack');
    return c.json({ ok: true, data: await reviewGoals(c.env, deps, { fresh: c.req.query('fresh') === '1' }) });
  });
  app.put('/api/goal-review/:goal/steps/:step', async (c) => {
    await gate(c.env, 'goaltrack');
    const b = z
      .object({ estimateMin: z.number().int().min(10).max(60_000).nullable(), dueDate: dateZ.nullable(), evidence: z.string().max(300).nullable(), taskId: z.string().max(60).nullable() })
      .partial()
      .strict()
      .parse(await c.req.json());
    if (!(await asConflict(setStepMeta(c.env, deps.now(), c.req.param('goal'), c.req.param('step'), b), GoalTrackError))) throw notFound('없는 단계예요.');
    return c.json({ ok: true, data: await reviewGoals(c.env, deps) });
  });
  // 수락 = 작업 만들기. 캘린더 쓰기는 작업의 승인 카드(A3)를 승인해야 한다
  app.post('/api/goal-review/accept', async (c) => {
    await gate(c.env, 'goaltrack');
    const b = z.object({ goalId: z.string().max(60), stepId: z.string().max(60), start: z.string().datetime(), end: z.string().datetime() }).strict().parse(await c.req.json());
    return c.json({ ok: true, data: await asConflict(acceptBlock(c.env, deps, b), GoalTrackError) });
  });
  app.get('/api/patterns', async (c) => {
    await gate(c.env, 'goaltrack');
    return c.json({ ok: true, data: await getPatterns(c.env, deps) });
  });
  app.post('/api/patterns/conflict', async (c) => {
    await gate(c.env, 'goaltrack');
    const b = z.object({ key: z.string().max(200), choice: z.enum(['change', 'keep']) }).strict().parse(await c.req.json());
    const r = await asConflict(decideConflict(c.env, deps, b.key, b.choice), GoalTrackError);
    await audit(c.env.DB, deps.now(), 'patterns.conflict', b.key, b.choice);
    return c.json({ ok: true, data: r });
  });
}

// ---------------- R60-03 관계 조회와 인수인계 ----------------
const refZ = z.object({ type: z.enum(NODE_TYPES), id: z.string().min(1).max(80) }).strict();
const edgeZ = z.object({ relType: z.enum(Object.keys(REL_LABEL) as [RelType, ...RelType[]]), a: refZ, b: refZ }).strict();
export function rang60RelationRoutes(app: App50, deps: AppDeps) {
  app.get('/api/relations', async (c) => {
    await gate(c.env, 'relations');
    const q = z.object({ type: z.enum(NODE_TYPES), id: z.string().min(1).max(80), depth: z.coerce.number().int().min(1).max(2).optional() }).parse(c.req.query());
    return c.json({ ok: true, data: await asConflict(relationGraph(c.env, deps, { type: q.type, id: q.id }, q.depth), RelationError) });
  });
  app.get('/api/relations/candidates', async (c) => {
    await gate(c.env, 'relations');
    const q = z.object({ type: z.enum(NODE_TYPES) }).parse(c.req.query());
    return c.json({ ok: true, data: await relationCandidates(c.env, deps, q.type) });
  });
  // 직접 잇기: 근거를 꼭 적는다
  app.post('/api/relations', async (c) => {
    await gate(c.env, 'relations');
    const b = z.object({ a: refZ, b: refZ, evidence: z.string().trim().min(2).max(200), validUntil: dateZ.nullable().optional() }).strict().parse(await c.req.json());
    await asConflict(linkRelation(c.env, deps, b.a, b.b, scrub(b.evidence).text, b.validUntil ? new Date(`${b.validUntil}T23:59:59+09:00`).toISOString() : null), RelationError);
    return c.json({ ok: true, data: await relationGraph(c.env, deps, b.a) });
  });
  for (const [path, fn] of [
    ['cut', cutRelation],
    ['restore', restoreRelation],
  ] as const)
    app.post(`/api/relations/${path}`, async (c) => {
      await gate(c.env, 'relations');
      const b = z.object({ edge: edgeZ, root: refZ }).strict().parse(await c.req.json());
      await asConflict(fn(c.env, deps, b.edge.relType, b.edge.a, b.edge.b), RelationError);
      await audit(c.env.DB, deps.now(), `relations.${path}`, b.edge.relType, `${b.edge.a.type}:${b.edge.a.id} ${b.edge.b.type}:${b.edge.b.id}`);
      return c.json({ ok: true, data: await relationGraph(c.env, deps, b.root) });
    });

  // 인수인계는 만들어 보여 주기만 한다(보내는 길 없음)
  app.get('/api/projects/:id/handoff', async (c) => {
    await gate(c.env, 'projects');
    return c.json({ ok: true, data: await asConflict(buildHandoff(c.env, deps, c.req.param('id')), ProjectError) });
  });
  app.post('/api/projects/:id/handoff/notes', async (c) => {
    await gate(c.env, 'projects');
    const b = z.object({ kind: z.enum(HANDOFF_NOTES), text: z.string().trim().min(1).max(300) }).strict().parse(await c.req.json());
    return c.json({ ok: true, data: await asConflict(addHandoffNote(c.env, deps, c.req.param('id'), b.kind, b.text), ProjectError) });
  });
}
