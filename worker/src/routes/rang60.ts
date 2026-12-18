// 랭 6.0 API. 각 기능은 표가 없거나 롤백 플래그가 꺼져 있으면 404 와 이유를 돌려준다.
import { z } from 'zod';
import type { AppDeps } from '../env';
import { audit } from '../lib/kv';
import { all } from '../lib/db';
import { buildReport, ReportError } from '../report/report';
import { deleteRollups, getReportPrefs, putReportPrefs, reportState, reportTick } from '../report/rollup';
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
