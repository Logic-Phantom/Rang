// 랭 4.1 API(추가만): 스케줄 감시·작업 상태·기능 플래그. 기존 /api/* 세션·CSRF 검사 뒤에 붙는다.
// 예외 하나: POST /api/agenda/watch/external 은 세션 대신 RANG_WATCH_SECRET(Bearer)로만 받는다(외부 무료 스케줄러용).
import type { Hono } from 'hono';
import { z } from 'zod';
import type { AppDeps, Env } from '../env';
import type { AppVars } from '../security/session';
import { watchAgenda, ensureAgenda } from '../agenda/Agenda';
import { watchHealth } from '../schedule/watch';
import { listJobs, releaseJob } from '../schedule/jobs';
import { allFeatures, FEATURES, setFeature, type FeatureName } from '../lib/features';
import { audit } from '../lib/kv';
import { badRequest, forbidden, notFound } from '../lib/http';
import { timingSafeEqual } from '../security/crypto';

export const WATCH_EXTERNAL_PATH = '/api/agenda/watch/external';

export function rang41PublicRoutes(app: Hono<{ Bindings: Env; Variables: AppVars }>, deps: AppDeps) {
  app.post(WATCH_EXTERNAL_PATH, async (c) => {
    const secret = c.env.RANG_WATCH_SECRET;
    const header = c.req.header('authorization') ?? '';
    // 비밀이 없으면 이 경로는 없는 것처럼(404). 틀리면 403(무엇이 틀렸는지 말하지 않음)
    if (!secret) throw notFound();
    if (!header.startsWith('Bearer ') || !timingSafeEqual(header.slice(7).trim(), secret)) throw forbidden();
    const r = await watchAgenda(c.env, deps, 'external');
    return c.json({ ok: true, data: { ran: r.ran, late: r.late, recovered: r.recovered, skipped: r.skipped ?? null } });
  });
}

export function rang41Routes(app: Hono<{ Bindings: Env; Variables: AppVars }>, deps: AppDeps) {
  // 진단 화면: 감시 마지막 성공·가장 오래 늦은 일·일별 상태
  app.get('/api/agenda/health', async (c) => c.json({ ok: true, data: await watchHealth(c.env, deps.now()) }));
  app.get('/api/agenda/jobs', async (c) => c.json({ ok: true, data: await listJobs(c.env) }));
  // 지금 점검(설정의 버튼): 늦은 일을 찾아 돌리고 알람을 다시 건다
  app.post('/api/agenda/watch', async (c) => {
    const r = await watchAgenda(c.env, deps, 'app');
    await audit(c.env.DB, deps.now(), 'agenda.watch', null, `late=${r.late} recovered=${r.recovered}`);
    return c.json({ ok: true, data: r });
  });
  app.post('/api/agenda/jobs/:job/release', async (c) => {
    const ok = await releaseJob(c.env, deps.now(), c.req.param('job'));
    if (!ok) throw notFound();
    await ensureAgenda(c.env).catch(() => undefined);
    return c.json({ ok: true, data: { released: true } });
  });
  // 기능 플래그(롤백): 새 쓰기를 멈추고 기존 경로로
  app.get('/api/features', async (c) => c.json({ ok: true, data: await allFeatures(c.env.DB) }));
  app.put('/api/features/:name', async (c) => {
    const name = c.req.param('name');
    if (!(name in FEATURES)) throw badRequest('없는 기능입니다.');
    const body = z.object({ on: z.boolean() }).parse(await c.req.json());
    await setFeature(c.env.DB, deps.now(), name as FeatureName, body.on);
    await audit(c.env.DB, deps.now(), 'feature.set', name, String(body.on));
    return c.json({ ok: true, data: await allFeatures(c.env.DB) });
  });
}
