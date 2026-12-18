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
import { all, run } from '../lib/db';
import { featureOn } from '../lib/features';
import { onScopeDeleted } from '../report/rollup';
import { recordActivity } from '../activity/log';
import { applyRestore, BACKUP_VERSION, BackupError, deleteConfirmFor, deleteScope, exportBackup, previewRestore, scopeCounts, SCOPE_ORDER, SCOPES, type Scope } from '../backup/backup';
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

  // ---------------- R41-04 백업·복원·삭제 ----------------
  const scopeEnum = z.enum(SCOPE_ORDER as [Scope, ...Scope[]]);
  const backupOn = async (env: Env) => {
    if (!(await featureOn(env.DB, 'backup'))) throw notFound('백업 기능이 꺼져 있어요(마이그레이션 0009 필요).');
  };
  const backupLog = (env: Env, kind: 'export' | 'restore_preview' | 'restore' | 'delete', scope: string, counts: unknown, ok: boolean, error: string | null = null) =>
    run(env.DB, `INSERT INTO backup_log (id, kind, scope, format_version, counts_json, ok, error, at) VALUES (?,?,?,?,?,?,?,?)`, crypto.randomUUID(), kind, scope, BACKUP_VERSION, JSON.stringify(counts ?? {}), ok ? 1 : 0, error, deps.now().toISOString()).catch(() => undefined);
  const total = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
  const asBad = (err: unknown): never => {
    if (err instanceof BackupError) throw badRequest(err.message, { code: err.code });
    throw err;
  };

  app.get('/api/backup', async (c) => {
    await backupOn(c.env);
    const last = await all<{ kind: string; scope: string; ok: number; error: string | null; at: string; counts_json: string }>(c.env.DB, `SELECT kind, scope, ok, error, at, counts_json FROM backup_log ORDER BY at DESC LIMIT 10`);
    return c.json({
      ok: true,
      data: {
        version: BACKUP_VERSION,
        scopes: SCOPE_ORDER.map((s) => ({ key: s, label: SCOPES[s].label, deleteConfirm: deleteConfirmFor(s) })),
        counts: await scopeCounts(c.env.DB),
        deleteAllConfirm: deleteConfirmFor('all'),
        log: last.map((r) => ({ kind: r.kind, scope: r.scope, ok: !!r.ok, error: r.error, at: r.at, counts: JSON.parse(r.counts_json) as Record<string, number> })),
      },
    });
  });

  app.post('/api/backup/export', async (c) => {
    await backupOn(c.env);
    const { scopes } = z.object({ scopes: z.array(scopeEnum).min(1) }).parse(await c.req.json());
    const payload = await exportBackup(c.env, deps.now(), scopes).catch(asBad);
    await backupLog(c.env, 'export', payload.scopes.join(','), payload.counts, true);
    await audit(c.env.DB, deps.now(), 'backup.export', payload.scopes.join(','), String(Object.values(payload.counts).reduce((a, b) => a + b, 0)));
    return c.json({ ok: true, data: payload });
  });

  const restoreBody = z.object({ payload: z.unknown(), choices: z.record(z.string().max(200), z.enum(['replace', 'skip'])).optional(), scopes: z.array(scopeEnum).optional() });
  app.post('/api/backup/restore/preview', async (c) => {
    await backupOn(c.env);
    const { payload } = restoreBody.parse(await c.req.json());
    try {
      const p = await previewRestore(c.env, payload);
      await backupLog(c.env, 'restore_preview', p.scopes.join(','), p.perTable, true);
      return c.json({ ok: true, data: p });
    } catch (err) {
      await backupLog(c.env, 'restore_preview', '-', {}, false, err instanceof BackupError ? err.code : 'error');
      return asBad(err);
    }
  });

  app.post('/api/backup/restore', async (c) => {
    await backupOn(c.env);
    const { payload, choices, scopes } = restoreBody.parse(await c.req.json());
    try {
      const r = await applyRestore(c.env, payload, choices ?? {}, scopes);
      await backupLog(c.env, 'restore', (scopes ?? []).join(',') || 'all', { ...r.applied, skipped: r.skipped }, true);
      await audit(c.env.DB, deps.now(), 'backup.restore', (scopes ?? []).join(',') || 'all', `applied ${Object.values(r.applied).reduce((a, b) => a + b, 0)}, skipped ${r.skipped}`);
      await recordActivity(c.env.DB, deps.now(), { kind: 'restore', actor: 'user', summary: `백업에서 ${Object.values(r.applied).reduce((a, b) => a + b, 0)}건 복원 · ${r.skipped}건 건너뜀(루틴은 멈춤, 작업은 일시정지로)` }).catch(() => undefined);
      return c.json({ ok: true, data: r });
    } catch (err) {
      await backupLog(c.env, 'restore', (scopes ?? []).join(',') || 'all', {}, false, err instanceof BackupError ? err.code : 'error');
      return asBad(err);
    }
  });

  app.post('/api/backup/delete', async (c) => {
    await backupOn(c.env);
    const { scope, confirm } = z.object({ scope: z.union([scopeEnum, z.literal('all')]), confirm: z.string().max(40) }).parse(await c.req.json());
    const counts: Record<string, number> = await deleteScope(c.env, scope, confirm).catch(asBad);
    if (await featureOn(c.env.DB, 'reports')) await onScopeDeleted(c.env, deps.now(), scope);
    await backupLog(c.env, 'delete', scope, counts, true);
    await audit(c.env.DB, deps.now(), 'data.delete', scope, String(total(counts)));
    await recordActivity(c.env.DB, deps.now(), { kind: 'data_deleted', actor: 'user', summary: `${scope === 'all' ? '전체 데이터' : SCOPES[scope].label} 삭제 · ${total(counts)}건` }).catch(() => undefined);
    return c.json({ ok: true, data: counts });
  });
}
