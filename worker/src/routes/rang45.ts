// 랭 4.5 API: 통합 타임라인·검색(R45-02). 연속 대화·알림(R45-03·04)은 같은 파일에 이어 붙인다.
import type { Hono } from 'hono';
import { z } from 'zod';
import { TIMELINE_CATEGORIES, TIMELINE_PHASES } from '../../../shared/timeline';
import type { AppDeps, Env } from '../env';
import { featureOn } from '../lib/features';
import { conflict, notFound } from '../lib/http';
import { SETTINGS_KEY } from './auth';
import { ALERT_ACTIONS, ALERT_PRIORITIES } from '../../../shared/alerts';
import { DEFAULT_SETTINGS, type SettingsDto } from '../../../shared/types';
import { actOnAlert, AlertActionError, listAlerts, listKindPrefs, setKindPref } from '../alerts/store';
import { generateEvening, getEvening, getEveningPrefs, putEveningPrefs, replanEvening, ReplanError } from '../evening/review';
import { dailyPlan } from '../plan/dailyPlan';
import { getSetting } from '../lib/kv';
import { kstDay } from '../lib/time';
import { computeInsights } from '../insight/engine';
import { sessionKeyOf, type AppVars } from '../security/session';
import { clearDialog, loadDialog } from '../dialog/store';
import { getTaskRow, setTaskStatus } from '../agent/repo';
import { searchAll } from '../search/search';
import { timelinePage } from '../search/timeline';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const list = <T extends readonly [string, ...string[]]>(vals: T) =>
  z
    .string()
    .max(200)
    .optional()
    .transform((s) => (s ? s.split(',').filter(Boolean) : []))
    .pipe(z.array(z.enum(vals)).max(vals.length));

export function rang45Routes(app: Hono<{ Bindings: Env; Variables: AppVars }>, deps: AppDeps) {
  app.get('/api/timeline', async (c) => {
    if (!(await featureOn(c.env.DB, 'timeline'))) throw notFound('통합 타임라인이 꺼져 있어요(마이그레이션 0010 또는 설정의 롤백 플래그).');
    const q = z
      .object({ from: day.optional(), to: day.optional(), categories: list(TIMELINE_CATEGORIES), phases: list(TIMELINE_PHASES), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(100).optional() })
      .refine((v) => !v.from || !v.to || v.from <= v.to, '시작일이 끝일보다 늦어요.')
      .refine((v) => !v.from || !v.to || (new Date(v.to).getTime() - new Date(v.from).getTime()) / 86400_000 <= 400, '기간은 400일 이하로 골라 주세요.')
      .parse(c.req.query());
    return c.json({ ok: true, data: await timelinePage(c.env, deps, q) });
  });
  app.get('/api/search', async (c) => {
    if (!(await featureOn(c.env.DB, 'timeline'))) throw notFound('통합 검색이 꺼져 있어요(마이그레이션 0010 또는 설정의 롤백 플래그).');
    const { q } = z.object({ q: z.string().trim().min(1).max(200) }).parse(c.req.query());
    return c.json({ ok: true, data: await searchAll(c.env, deps, q) });
  });

  // ---------------- R45-03 연속 대화: 화면과 음성이 같은 초안을 본다 ----------------
  app.get('/api/dialog', async (c) => {
    if (!(await featureOn(c.env.DB, 'dialog'))) return c.json({ ok: true, data: null });
    const key = await sessionKeyOf(c);
    const cur = key ? await loadDialog(c.env.DB, key, deps.now()) : null;
    if (!cur || cur.expired) return c.json({ ok: true, data: null });
    // 카드가 이미 승인·거절됐으면 '승인 대기' 초안으로 보이지 않게 한다
    const t = cur.state.draft?.taskId ? await getTaskRow(c.env.DB, cur.state.draft.taskId) : null;
    return c.json({ ok: true, data: t && t.status !== 'awaiting_approval' ? { ...cur.state, draft: null } : cur.state });
  });
  // 초안 버리기: 미실행 승인 카드는 취소, 실행된 것은 그대로(결과는 작업함)
  app.delete('/api/dialog', async (c) => {
    const key = await sessionKeyOf(c);
    if (!key || !(await featureOn(c.env.DB, 'dialog'))) return c.json({ ok: true, data: { cancelled: false } });
    const cur = await loadDialog(c.env.DB, key, deps.now());
    let cancelled = false;
    const tid = cur?.state.draft?.taskId;
    if (tid) {
      const t = await getTaskRow(c.env.DB, tid);
      if (t?.status === 'awaiting_approval') {
        await setTaskStatus(c.env.DB, deps.now(), tid, 'cancelled');
        cancelled = true;
      }
    }
    await clearDialog(c.env.DB, key);
    return c.json({ ok: true, data: { cancelled } });
  });

  // ---------------- R45-04 통합 알림 ----------------
  const alertsGate = async (env: Env) => {
    if (!(await featureOn(env.DB, 'alerts'))) throw notFound('통합 알림이 꺼져 있어요(마이그레이션 0010 또는 설정의 롤백 플래그).');
  };
  app.get('/api/alerts', async (c) => {
    await alertsGate(c.env);
    const q = z.object({ all: z.enum(['1', '0']).optional() }).parse(c.req.query());
    return c.json({ ok: true, data: await listAlerts(c.env, { all: q.all === '1' }) });
  });
  app.post('/api/alerts/:id/action', async (c) => {
    await alertsGate(c.env);
    const b = z.object({ action: z.enum(ALERT_ACTIONS), priority: z.enum(ALERT_PRIORITIES).optional() }).parse(await c.req.json());
    try {
      return c.json({ ok: true, data: await actOnAlert(c.env, deps, c.req.param('id'), b.action, { priority: b.priority }) });
    } catch (e) {
      if (e instanceof AlertActionError) throw conflict(e.message);
      throw e;
    }
  });
  app.get('/api/alerts/prefs', async (c) => {
    await alertsGate(c.env);
    return c.json({ ok: true, data: await listKindPrefs(c.env) });
  });
  app.put('/api/alerts/prefs/:kind', async (c) => {
    await alertsGate(c.env);
    const kind = z.string().regex(/^[a-z_]{2,40}$/).parse(c.req.param('kind'));
    const b = z.object({ muted: z.boolean().optional(), priority: z.enum(ALERT_PRIORITIES).nullable().optional() }).parse(await c.req.json());
    await setKindPref(c.env, deps.now(), kind, b);
    return c.json({ ok: true, data: await listKindPrefs(c.env) });
  });

  // ---------------- R45-04 TODAY: 아침 계획·알림·저녁 정리 ----------------
  app.get('/api/today', async (c) => {
    const now = deps.now();
    const [plan, alerts, evening, eveningPrefs] = await Promise.all([
      dailyPlan(c.env, deps, 'today'),
      (await featureOn(c.env.DB, 'alerts')) ? listAlerts(c.env) : Promise.resolve(null),
      (await featureOn(c.env.DB, 'evening')) ? getEvening(c.env, kstDay(now)) : Promise.resolve(null),
      getEveningPrefs(c.env),
    ]);
    // 랭 5.0: 상황 판단 상위 3개(데이터가 바뀌었으면 여기서 다시 계산). 꺼져 있으면 null
    const insights = (await featureOn(c.env.DB, 'insight')) ? await computeInsights(c.env, deps).catch(() => null) : null;
    return c.json({ ok: true, data: { plan, alerts, evening, eveningPrefs, eveningOn: await featureOn(c.env.DB, 'evening'), insights } });
  });
  const eveningGate = async (env: Env) => {
    if (!(await featureOn(env.DB, 'evening'))) throw notFound('저녁 정리가 꺼져 있어요(마이그레이션 0010 또는 설정의 롤백 플래그).');
  };
  app.post('/api/evening/generate', async (c) => {
    await eveningGate(c.env);
    return c.json({ ok: true, data: (await generateEvening(c.env, deps)).review });
  });
  app.put('/api/evening/prefs', async (c) => {
    const b = z.object({ on: z.boolean().optional(), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional() }).parse(await c.req.json());
    return c.json({ ok: true, data: await putEveningPrefs(c.env, deps.now(), b) });
  });
  app.post('/api/evening/:day/replan', async (c) => {
    await eveningGate(c.env);
    const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).parse(c.req.param('day'));
    const b = z.object({ keys: z.array(z.string().max(220)).min(1).max(30) }).parse(await c.req.json());
    const settings: SettingsDto = { ...DEFAULT_SETTINGS, ...(await getSetting<Partial<SettingsDto>>(c.env.DB, SETTINGS_KEY, {})) };
    try {
      return c.json({ ok: true, data: await replanEvening(c.env, deps, settings, day, b.keys) });
    } catch (e) {
      if (e instanceof ReplanError) throw conflict(e.message);
      throw e;
    }
  });
}
