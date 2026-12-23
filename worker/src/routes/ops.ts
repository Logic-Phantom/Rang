// 개인 운영 레이어 API(D-67): 액션 인박스 · 자동화 건강검진 · 결정과 약속. 모두 로그인과 CSRF 검사 뒤에 온다.
import type { Hono } from 'hono';
import { z } from 'zod';
import { COMMITMENT_STATUS_LABEL, DECISION_STATUS_LABEL, IMPORTANCES, INBOX_ACTIONS, INBOX_TABS, type RecordStatus } from '../../../shared/ops';
import { AlertActionError } from '../alerts/store';
import type { AppDeps, Env } from '../env';
import { featureState } from '../lib/features';
import { badRequest, conflict, notFound } from '../lib/http';
import { actOnInbox, listInbox } from '../ops/inbox';
import { getHealth, runHealthCheck } from '../ops/health';
import { createRecord, deleteRecord, draftRecord, getRecord, listRecords, RecordError, updateRecord } from '../ops/records';
import type { AppVars } from '../security/session';

const text = (max: number) => z.string().max(max);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();
const statuses = [...Object.keys(DECISION_STATUS_LABEL), ...Object.keys(COMMITMENT_STATUS_LABEL)] as [RecordStatus, ...RecordStatus[]];
const kindParam = z.enum(['decision', 'commitment']);
const fields = {
  title: text(160).optional(),
  content: text(2000).optional(),
  reason: text(1000).optional(),
  project: text(120).optional(),
  reviewCondition: text(500).optional(),
  result: text(1000).optional(),
  status: z.enum(statuses).optional(),
  dueDate: day.optional(),
  reviewDate: day.optional(),
  sensitivity: z.enum(['normal', 'private']).optional(),
};
// 확인 화면을 거친 저장만 받는다
const createBody = z.object({ kind: kindParam, confirmed: z.literal(true), replaces: text(60).optional(), ...fields }).strict();
const updateBody = z.object({ updatedAt: z.string().datetime(), ...fields }).strict();

export function opsRoutes(app: Hono<{ Bindings: Env; Variables: AppVars }>, deps: AppDeps) {
  app.use('/api/ops/*', async (c, next) => {
    const f = await featureState(c.env.DB, 'ops');
    if (!f.on) throw notFound(f.reason ?? '개인 운영 기능이 꺼져 있어요.');
    await next();
  });

  app.get('/api/ops/inbox', async (c) => c.json({ ok: true, data: await listInbox(c.env, deps.now(), z.enum(INBOX_TABS).catch('action').parse(c.req.query('tab'))) }));
  app.post('/api/ops/inbox/:id', async (c) => {
    const b = z.object({ action: z.enum(INBOX_ACTIONS), until: z.string().datetime().optional(), importance: z.enum(IMPORTANCES).nullable().optional() }).strict().parse(await c.req.json());
    try {
      return c.json({ ok: true, data: await actOnInbox(c.env, deps, c.req.param('id'), b) });
    } catch (e) {
      if (e instanceof AlertActionError) throw conflict(e.message);
      throw e;
    }
  });

  app.get('/api/ops/health', async (c) => c.json({ ok: true, data: await getHealth(c.env) }));
  app.post('/api/ops/health/check', async (c) => {
    // 연달아 눌러도 GitHub 를 계속 부르지 않는다
    const last = await getHealth(c.env);
    if (last.checkedAt && deps.now().getTime() - Date.parse(last.checkedAt) < 60_000) return c.json({ ok: true, data: last });
    return c.json({ ok: true, data: await runHealthCheck(c.env, deps) });
  });

  const guard = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof RecordError) throw e.code === 'not_found' ? notFound(e.message) : e.code === 'invalid' ? badRequest(e.message) : conflict(e.message);
      throw e;
    }
  };
  app.get('/api/ops/records', async (c) => c.json({ ok: true, data: await listRecords(c.env, deps.now()) }));
  app.post('/api/ops/records/draft', async (c) => c.json({ ok: true, data: draftRecord(z.object({ text: z.string().min(2).max(500) }).parse(await c.req.json()).text, deps.now()) }));
  app.post('/api/ops/records', async (c) => {
    const { kind, confirmed: _, replaces, ...input } = createBody.parse(await c.req.json());
    return c.json({ ok: true, data: await guard(() => createRecord(c.env, deps.now(), kind, input, replaces)) });
  });
  app.get('/api/ops/records/:kind/:id', async (c) => c.json({ ok: true, data: await guard(() => getRecord(c.env, deps.now(), kindParam.parse(c.req.param('kind')), c.req.param('id'))) }));
  app.patch('/api/ops/records/:kind/:id', async (c) => {
    const { updatedAt, ...input } = updateBody.parse(await c.req.json());
    return c.json({ ok: true, data: await guard(() => updateRecord(c.env, deps.now(), kindParam.parse(c.req.param('kind')), c.req.param('id'), updatedAt, input)) });
  });
  app.delete('/api/ops/records/:kind/:id', async (c) => {
    await guard(() => deleteRecord(c.env, kindParam.parse(c.req.param('kind')), c.req.param('id')));
    return c.json({ ok: true, data: null });
  });
}
