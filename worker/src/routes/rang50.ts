// 랭 5.0 API. 각 기능은 표가 없거나 롤백 플래그가 꺼져 있으면 404 와 이유를 돌려준다.
import type { Hono } from 'hono';
import { z } from 'zod';
import { INSIGHT_RULES } from '../../../shared/insight';
import type { AppDeps, Env } from '../env';
import { featureState, type FeatureName } from '../lib/features';
import { conflict, notFound } from '../lib/http';
import type { AppVars } from '../security/session';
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
}
