// 로그인 뒤 API: 대화(SSE)·판독값·작업·기억·설정·보유 종목·푸시·음성·카카오 연결
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { chatInput, memoryInput, settingsInput } from '../../../shared/schemas';
import { DEFAULT_SETTINGS, type Readout, type SettingsDto } from '../../../shared/types';
import { pokeAgenda } from '../agenda/Agenda';
import { addHolding, deleteHolding, holdingInput, listHoldings } from '../agent/holdings';
import { executeApproved, runAgent } from '../agent/loop';
import { addTaskEvent, addUsage, createMemory, deleteMemory, getTask, getTaskRow, listMemories, listTasks, memoryRejectReason, setTaskStatus, updateMemory } from '../agent/repo';
import { hqLink, loadHq } from '../connectors/hq';
import { kakaoAuthorizeUrl, kakaoCallback, kakaoConnected } from '../connectors/kakao';
import { loadBrief, metric, won } from '../connectors/morningbrief';
import type { AppDeps, Env } from '../env';
import { all, run } from '../lib/db';
import { badRequest, conflict, notFound } from '../lib/http';
import { audit, getSetting, putSetting } from '../lib/kv';
import { redact } from '../security/redact';
import { requireSession, type AppContext, type AppVars } from '../security/session';
import { SETTINGS_KEY, logoutAll } from './auth';

async function settingsOf(env: Env): Promise<SettingsDto> {
  return { ...DEFAULT_SETTINGS, ...(await getSetting<Partial<SettingsDto>>(env.DB, SETTINGS_KEY, {})) };
}

export function apiRoutes(deps: AppDeps) {
  const app = new Hono<{ Bindings: Env; Variables: AppVars }>();

  // 카카오 콜백은 카카오에서 돌아오는 교차 사이트 GET 이라 SameSite=Strict 세션 쿠키가 실리지 않는다.
  // 그래서 세션 대신 state 로 검증한다: state 는 로그인한 사용자만 /api/kakao/connect 로 만들 수 있고, 10분·1회용이다.
  app.use('/api/*', async (c, next) => {
    const p = new URL(c.req.url).pathname;
    if (p.startsWith('/api/auth/login') || p === '/api/auth/session' || p === '/api/auth/logout' || p === '/api/health' || p === '/api/kakao/callback') return next();
    return requireSession(deps.now)(c, next);
  });

  // ---------------- 대화 ----------------
  app.post('/api/chat', async (c) => {
    const input = chatInput.parse(await c.req.json());
    const settings = await settingsOf(c.env);
    return streamSSE(c, async (stream) => {
      try {
        for await (const ev of runAgent(c.env, deps, { text: input.text, voice: input.voice ?? false, settings })) {
          await stream.writeSSE({ data: JSON.stringify(ev) });
        }
      } catch (err) {
        console.error('chat_failed', redact((err as Error).message));
        await stream.writeSSE({ data: JSON.stringify({ type: 'state', state: 'alert' }) });
        await stream.writeSSE({ data: JSON.stringify({ type: 'delta', text: '처리 중 오류가 났어요. 잠시 후 다시 물어봐 주세요.' }) });
        await stream.writeSSE({ data: JSON.stringify({ type: 'done', provider: 'error' }) });
      }
    });
  });

  // ---------------- 판독값 ----------------
  app.get('/api/readouts', async (c) => {
    const [brief, hq] = await Promise.all([loadBrief(c.env, deps), loadHq(c.env, deps)]);
    const s = brief.services;
    const out: Readout[] = [];
    const jd = s.jarvis?.digest;
    const lo = metric(jd, '최저');
    const hi = metric(jd, '최고');
    out.push({ key: 'weather', label: '날씨', value: jd && lo !== null && hi !== null ? `${lo}°/${hi}°${/우산/.test(jd.headline) ? ' 우산' : ''}` : '확인 필요', state: jd ? 'ok' : 'missing', href: jd?.report_url ?? null });
    const fm = metric(s.fixedcost?.digest, '이번 달 예상');
    out.push({ key: 'fixedcost', label: '고정비', value: fm !== null ? won(fm) : '확인 필요', state: fm !== null ? 'ok' : 'missing', href: s.fixedcost?.digest?.report_url ?? null });
    const sox = metric(s.chiply?.digest, 'SOX');
    out.push({ key: 'sox', label: 'SOX', value: sox !== null ? `${sox < 0 ? '▼' : '▲'}${Math.abs(sox).toFixed(2)}%` : '확인 필요', state: sox !== null ? 'ok' : 'missing', href: s.chiply?.digest?.report_url ?? null });
    const cy = s.cheongyak?.digest;
    out.push({ key: 'cheongyak', label: '청약', value: cy ? cy.headline.replace('청약 ', '') : '확인 필요', state: cy ? 'ok' : 'missing', href: cy?.report_url ?? null });
    out.push({ key: 'hq', label: 'HQ', value: hq.available ? (hq.openIncidents.length ? `장애 ${hq.openIncidents.length}` : '정상') : '확인 필요', state: hq.available ? 'ok' : 'missing', href: hq.available ? hqLink('/') : null });
    return c.json({ ok: true, data: out });
  });

  // ---------------- 작업 ----------------
  app.get('/api/tasks', async (c) => c.json({ ok: true, data: await listTasks(c.env.DB) }));

  app.post('/api/tasks/:id/approve', async (c) => {
    const now = deps.now();
    const row = await getTaskRow(c.env.DB, c.req.param('id'));
    if (!row) throw notFound();
    if (row.status !== 'awaiting_approval') throw conflict('이미 처리된 작업입니다.');
    await setTaskStatus(c.env.DB, now, row.id, 'running');
    await addTaskEvent(c.env.DB, now, row.id, 'approved', '승인함');
    await audit(c.env.DB, now, 'task.approve', row.id, row.tool);
    try {
      const out = await executeApproved(c.env, deps, await settingsOf(c.env), row.tool, JSON.parse(row.plan_json));
      const ok = (out.facts as { ok?: boolean }).ok !== false;
      await addTaskEvent(c.env.DB, deps.now(), row.id, ok ? 'done' : 'failed', out.text);
      await setTaskStatus(c.env.DB, deps.now(), row.id, ok ? 'done' : 'failed', out.facts);
    } catch (err) {
      await addTaskEvent(c.env.DB, deps.now(), row.id, 'failed', `실행 실패: ${redact((err as Error).message, 120)}`);
      await setTaskStatus(c.env.DB, deps.now(), row.id, 'failed');
    }
    return c.json({ ok: true, data: await getTask(c.env.DB, row.id) });
  });

  app.post('/api/tasks/:id/reject', async (c) => {
    const now = deps.now();
    const row = await getTaskRow(c.env.DB, c.req.param('id'));
    if (!row) throw notFound();
    if (row.status !== 'awaiting_approval') throw conflict('이미 처리된 작업입니다.');
    await setTaskStatus(c.env.DB, now, row.id, 'cancelled');
    await addTaskEvent(c.env.DB, now, row.id, 'rejected', '거절함');
    await audit(c.env.DB, now, 'task.reject', row.id, row.tool);
    return c.json({ ok: true, data: await getTask(c.env.DB, row.id) });
  });

  app.post('/api/tasks/:id/cancel', async (c) => {
    const now = deps.now();
    const row = await getTaskRow(c.env.DB, c.req.param('id'));
    if (!row) throw notFound();
    if (!['planned', 'running', 'awaiting_approval'].includes(row.status)) throw conflict('이미 끝난 작업입니다.');
    await setTaskStatus(c.env.DB, now, row.id, 'cancelled');
    await addTaskEvent(c.env.DB, now, row.id, 'cancelled', '취소함');
    await audit(c.env.DB, now, 'task.cancel', row.id, row.tool);
    await pokeAgenda(c.env).catch(() => undefined);
    return c.json({ ok: true, data: await getTask(c.env.DB, row.id) });
  });

  // ---------------- 기억 ----------------
  app.get('/api/memory', async (c) => c.json({ ok: true, data: await listMemories(c.env.DB) }));
  app.post('/api/memory', async (c) => {
    const body = memoryInput.extend({ source: z.enum(['user_said', 'user_confirmed']).optional() }).parse(await c.req.json());
    const reject = memoryRejectReason(body.text);
    if (reject) throw badRequest(reject);
    return c.json({ ok: true, data: await createMemory(c.env.DB, deps.now(), body.kind, body.text, body.source ?? 'user_said', body.pinned ?? false) });
  });
  app.patch('/api/memory/:id', async (c) => {
    const body = memoryInput.parse(await c.req.json());
    const reject = memoryRejectReason(body.text);
    if (reject) throw badRequest(reject);
    const m = await updateMemory(c.env.DB, deps.now(), c.req.param('id'), { kind: body.kind, text: body.text, pinned: body.pinned ?? false });
    if (!m) throw notFound();
    return c.json({ ok: true, data: m });
  });
  app.delete('/api/memory/:id', async (c) => {
    if (!(await deleteMemory(c.env.DB, c.req.param('id')))) throw notFound();
    return c.json({ ok: true, data: null });
  });

  // ---------------- 설정 ----------------
  app.put('/api/settings', async (c) => {
    const patch = settingsInput.parse(await c.req.json());
    const next = { ...(await settingsOf(c.env)), ...patch };
    await putSetting(c.env.DB, SETTINGS_KEY, next, deps.now());
    return c.json({ ok: true, data: next });
  });

  // ---------------- 보유 종목(암호화) ----------------
  app.get('/api/holdings', async (c) => c.json({ ok: true, data: await listHoldings(c.env) }));
  app.post('/api/holdings', async (c) => c.json({ ok: true, data: await addHolding(c.env, deps.now(), holdingInput.parse(await c.req.json())) }));
  app.delete('/api/holdings/:id', async (c) => {
    if (!(await deleteHolding(c.env, c.req.param('id')))) throw notFound();
    return c.json({ ok: true, data: null });
  });

  // ---------------- 웹 푸시 ----------------
  app.get('/api/push/key', (c) => c.json({ ok: true, data: { publicKey: c.env.VAPID_PUBLIC_KEY ?? '' } }));
  app.post('/api/push/subscribe', async (c) => {
    const sub = z.object({ endpoint: z.string().url().startsWith('https://'), keys: z.object({ p256dh: z.string(), auth: z.string() }).partial().optional() }).parse(await c.req.json());
    await run(c.env.DB, `INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at) VALUES (?,?,?,?) ON CONFLICT(endpoint) DO NOTHING`, sub.endpoint, sub.keys?.p256dh ?? null, sub.keys?.auth ?? null, deps.now().toISOString());
    return c.json({ ok: true, data: null });
  });
  app.post('/api/push/unsubscribe', async (c) => {
    const { endpoint } = z.object({ endpoint: z.string() }).parse(await c.req.json());
    await run(c.env.DB, `DELETE FROM push_subscriptions WHERE endpoint = ?`, endpoint);
    return c.json({ ok: true, data: null });
  });
  /** 서비스 워커가 내용 없는 푸시를 받은 뒤 가져간다 */
  app.get('/api/push/pending', async (c) => {
    const now = deps.now();
    const since = new Date(now.getTime() - 24 * 3600_000).toISOString();
    const rows = await all<{ id: string; body: string; url: string | null }>(c.env.DB, `SELECT id, body, url FROM notifications WHERE delivered_at IS NULL AND created_at >= ? ORDER BY created_at LIMIT 5`, since);
    for (const r of rows) await run(c.env.DB, `UPDATE notifications SET delivered_at = ? WHERE id = ?`, now.toISOString(), r.id);
    return c.json({ ok: true, data: rows });
  });

  // ---------------- 음성 인식 대체 경로(Workers AI Whisper) ----------------
  app.post('/api/voice/stt', async (c) => {
    if (!c.env.AI) throw badRequest('서버 음성 인식을 쓸 수 없습니다(AI 바인딩 없음).');
    const buf = new Uint8Array(await c.req.arrayBuffer());
    if (buf.byteLength === 0 || buf.byteLength > 2_000_000) throw badRequest('녹음은 1~60초 사이여야 합니다.');
    let bin = '';
    for (const b of buf) bin += String.fromCharCode(b);
    const out = (await c.env.AI.run('@cf/openai/whisper-large-v3-turbo', { audio: btoa(bin), language: 'ko' })) as { text?: string };
    await addUsage(c.env.DB, deps.now(), { neurons: Math.ceil(buf.byteLength / 16000) * 10 });
    return c.json({ ok: true, data: { text: (out.text ?? '').trim() } });
  });

  // ---------------- 카카오 나에게 보내기 연결 ----------------
  app.get('/api/kakao/status', async (c) => c.json({ ok: true, data: await kakaoConnected(c.env) }));
  app.get('/api/kakao/connect', async (c) => c.redirect(await kakaoAuthorizeUrl(c.env, deps)));
  app.get('/api/kakao/callback', async (c) => {
    const code = c.req.query('code');
    const state = c.req.query('state');
    if (!code || !state) throw badRequest('카카오 응답이 올바르지 않습니다.');
    await kakaoCallback(c.env, deps, code, state);
    await audit(c.env.DB, deps.now(), 'kakao.connect', null);
    return c.redirect('/settings');
  });

  app.post('/api/auth/logout-all', async (c) => c.json({ ok: true, data: { ended: await logoutAll(c as AppContext) } }));

  return app;
}
