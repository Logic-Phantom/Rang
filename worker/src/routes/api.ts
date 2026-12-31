// 로그인 뒤 API: 대화(SSE)·판독값·작업·기억·설정·보유 종목·푸시·음성·카카오 연결
import { deviceOf } from '../../../shared/openApp';
import { voiceApprovalCheck, VOICE_REFUSAL_TEXT, VOICE_WINDOW_MS } from '../../../shared/voice';
import { logSafe } from '../privacy/policy';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { chatInput, claudeCapture, memoryInput, notifyPrefsInput, routineInput, routinePatchInput, settingsInput } from '../../../shared/schemas';
import { MEMORY_CATEGORIES, MEMORY_IMPORTANCE } from '../../../shared/types';
import { DEFAULT_SETTINGS, type Readout, type SettingsDto } from '../../../shared/types';
import { ensureAgenda, pokeAgenda, watchAgenda } from '../agenda/Agenda';
import { addHolding, deleteHolding, holdingInput, listHoldings } from '../agent/holdings';
import { executeApproved, runAgent } from '../agent/loop';
import { addTaskEvent, addUsage, checkMemory, createMemory, createTask, deleteMemory, getMemory, getTask, getTaskRow, listMemories, listTasks, memoryRejectReason, searchMemories, setTaskStatus, updateMemory } from '../agent/repo';
import { calendarAuthorizeUrl, calendarCallback, calendarDisconnect, calendarStatus, CalendarNotConnected, listEvents, notConnectedText } from '../connectors/gcal';
import { DUPLICATE_THRESHOLD, similarity } from '../memory/memory2';
import { getNotifyPrefs, putNotifyPrefs } from '../notify/notify';
import { dailyPlan } from '../plan/dailyPlan';
import { createRoutine, deleteRoutine, listRoutineRuns, listRoutines, RoutineError, updateRoutine } from '../routines/engine';
import { ackAllChanges, ackChange, countUnackedCritical, listChanges } from '../watch/store';
import { getExecution, listExecutions, workflowList } from '../workflows/tracker';
import { hqLink, loadHq } from '../connectors/hq';
import { kakaoAuthorizeUrl, kakaoCallback, kakaoConnected } from '../connectors/kakao';
import { loadBrief, metric, needsUmbrella, won } from '../connectors/morningbrief';
import type { AppDeps, Env } from '../env';
import { all, first, run } from '../lib/db';
import { badRequest, conflict, notFound } from '../lib/http';
import { audit, getSetting, putSetting } from '../lib/kv';
import { redact } from '../security/redact';
import { requireSession, sessionKeyOf, type AppContext, type AppVars } from '../security/session';

/** 음성 승인 한계: 위험도 A1~A3, 카드를 만든 지 2분 이내(src/voice/spoken.ts 와 같은 값) */
/** 러너가 돌려주는 결과(길이는 finishJob 이 다시 자른다) */
const knowledgeSources = z.object({ portfolio: z.array(z.string().max(500)).max(5), blog: z.array(z.string().max(500)).max(5), github: z.array(z.string().max(200)).max(3) });
const runnerResult = z.object({
  ok: z.boolean(),
  text: z.string().max(20_000).optional(),
  sources: z.array(z.object({ label: z.string().max(200).optional(), href: z.string().max(2000) })).max(30).optional(),
  error: z.string().max(1000).optional(),
});
async function viaVoice(req: Request): Promise<boolean> {
  return (await voiceBody(req)).voice;
}
async function voiceBody(req: Request): Promise<{ voice: boolean; transcript: string }> {
  try {
    const body = (await req.clone().json()) as { via?: unknown; transcript?: unknown };
    return { voice: body?.via === 'voice', transcript: typeof body?.transcript === 'string' ? body.transcript.slice(0, 200) : '' };
  } catch {
    return { voice: false, transcript: '' };
  }
}
/** 로그인 세션 쿠키의 해시(원문은 저장하지 않는다) */
async function sessionKey(c: AppContext): Promise<string | null> {
  return sessionKeyOf(c);
}
import { mcpDisconnect, mcpStatus } from '../mcp/server';
import { callbackAuthorized, readLimited, routineStatus } from '../claude/routine';
import { cancelCapture, captureJob, CaptureRejected, RoutineUnavailable, RunnerPrivacyBlocked } from '../claude/capture';
import { cancelJobForTask, claimNextJobWaiting, finishJob, getJob, listJobs, notifyIfUnread, runnerAuthorized, runnerOnline, setRunnerProblem } from '../claude/jobs';
import { recentTurns, withContext } from '../agent/ask';
import { knowledgeStatus, putSources, syncKnowledge } from '../knowledge/knowledge';
import { SETTINGS_KEY, logoutAll } from './auth';
import { agent3Routes } from './agent3';
import { lifeRoutes } from './life';
import { modePolicy } from '../personal/modes';
import { FRESH_POLICY, freshnessOf, type Freshness } from '../../../shared/freshness';
import { rang41PublicRoutes, rang41Routes, WATCH_EXTERNAL_PATH } from './rang41';
import { opsRoutes } from './ops';
import { rang45Routes } from './rang45';
import { rang60GoalRoutes, rang60RelationRoutes, rang60ReportRoutes } from './rang60';
import { rang50AutomationRoutes, rang50PersonalRoutes, rang50ProjectRoutes, rang50Routes } from './rang50';
import { pairSessionRoutes } from './pair';
import { guardApproval, onApprovalResolved } from '../taskengine/control';
import { checkCard, recordCardVerification, reissueCalendarCard } from '../verify/card';
import { VERIFY_LABEL, verifyAfterRun } from '../verify/check';

async function settingsOf(env: Env): Promise<SettingsDto> {
  return { ...DEFAULT_SETTINGS, ...(await getSetting<Partial<SettingsDto>>(env.DB, SETTINGS_KEY, {})) };
}

/** isolate 마다 첫 판독값 요청에서 한 번 감시(배포 직후 점검) */
const bootWatched = new WeakSet<object>();

export function apiRoutes(deps: AppDeps) {
  const app = new Hono<{ Bindings: Env; Variables: AppVars }>();

  // 카카오 콜백은 카카오에서 돌아오는 교차 사이트 GET 이라 SameSite=Strict 세션 쿠키가 실리지 않는다.
  // 그래서 세션 대신 state 로 검증한다: state 는 로그인한 사용자만 /api/kakao/connect 로 만들 수 있고, 10분·1회용이다.
  app.use('/api/*', async (c, next) => {
    const p = new URL(c.req.url).pathname;
    // QR 로그인 시작·확인·이어받기 받기는 로그인 전 경로(routes/pair.ts 가 비밀·1회용·만료로 검증한다)
    if (p.startsWith('/api/auth/pair/')) return next();
    if (p.startsWith('/api/auth/login') || p === '/api/auth/session' || p === '/api/auth/logout' || p === '/api/health' || p === '/api/kakao/callback' || p === '/api/calendar/callback') return next();
    // PC 러너: 로그인 세션 대신 RANG_RUNNER_TOKEN 으로만 들어온다(아래 각 경로에서 검사)
    if (p.startsWith('/api/claude/runner/')) return next();
    // Claude 루틴 회신: 작업마다 만든 1회용 토큰으로만(아래 경로에서 검사)
    if (/^\/api\/claude\/routine\/[^/]+\/result$/.test(p)) return next();
    // 랭 4.1 외부 감시: RANG_WATCH_SECRET 으로만(routes/rang41.ts)
    if (p === WATCH_EXTERNAL_PATH) return next();
    return requireSession(deps.now)(c, next);
  });
  rang41PublicRoutes(app, deps);

  // ---------------- 대화 ----------------
  app.post('/api/chat', async (c) => {
    const input = chatInput.parse(await c.req.json());
    const settings = await settingsOf(c.env);
    const chatStarted = deps.now().toISOString();
    const origin = await sessionKey(c as unknown as AppContext);
    return streamSSE(c, async (stream) => {
      // 랭 4.1: 이 대화에서 만든 승인 카드에 만든 세션을 적는다(다른 기기·세션의 음성 승인 차단)
      const stamp = () =>
        origin ? run(c.env.DB, `UPDATE tasks SET origin_session = ? WHERE origin_session IS NULL AND status = 'awaiting_approval' AND created_at >= ?`, origin, chatStarted).catch(() => undefined) : undefined;
      try {
        for await (const ev of runAgent(c.env, deps, { text: input.text, voice: input.voice ?? false, settings, session: origin, device: deviceOf(c.req.header('user-agent')) })) {
          if (ev.type === 'approval') await stamp();
          const mute = ev.type === 'done' && !(await modePolicy(c.env, deps.now())).tts;
          await stream.writeSSE({ data: JSON.stringify(mute ? { ...ev, mute } : ev) });
          // 화면이 끊기면 멈춘다. 답을 보여 준 것으로 적지 않아야 결과가 알림으로 간다
          if (stream.aborted) break;
        }
        await stamp();
      } catch (err) {
        console.error('chat_failed', logSafe((err as Error).message));
        await stream.writeSSE({ data: JSON.stringify({ type: 'state', state: 'alert' }) });
        await stream.writeSSE({ data: JSON.stringify({ type: 'delta', text: '처리 중 오류가 났어요. 잠시 후 다시 물어봐 주세요.' }) });
        await stream.writeSSE({ data: JSON.stringify({ type: 'done', provider: 'error' }) });
      }
    });
  });

  // ---------------- 판독값 ----------------
  app.get('/api/readouts', async (c) => {
    // 알람이 비어 있으면 건다(변화 감지·실행 추적·정리가 배포 뒤에도 스스로 돌기 시작하도록)
    await ensureAgenda(c.env).catch(() => undefined);
    // 랭 4.1: isolate 첫 요청(배포 직후 포함)에 한 번 감시 — 늦은 알람·만료된 잠금 복구
    if (!bootWatched.has(c.env.DB)) {
      bootWatched.add(c.env.DB);
      await watchAgenda(c.env, deps, 'boot').catch((err) => console.error('boot_watch_failed', logSafe((err as Error)?.message ?? String(err))));
    }
    const [brief, hq] = await Promise.all([loadBrief(c.env, deps), loadHq(c.env, deps)]);
    const s = brief.services;
    const out: Readout[] = [];
    const nowR = deps.now();
    // 랭 4.1: 판독값마다 출처·관측 시각·최신성. 최신이 아니면 값은 보이되 state 를 stale 로(현재 상태의 근거로 쓰지 않음)
    const fr = (key: 'jarvis' | 'fixedcost' | 'chiply' | 'cheongyak', policy: keyof typeof FRESH_POLICY) => freshnessOf(`MorningBrief · ${s[key]?.name ?? key}`, s[key]?.fetchedAt ?? brief.generatedAt, nowR, FRESH_POLICY[policy]!, { fetchedAt: brief.generatedAt, error: brief.available ? null : brief.reason });
    const st = (has: boolean, f: Freshness): Readout['state'] => (!has ? 'missing' : f.state === 'fresh' ? 'ok' : 'stale');
    const jd = s.jarvis?.digest;
    const lo = metric(jd, '최저');
    const hi = metric(jd, '최고');
    const fW = fr('jarvis', 'brief');
    out.push({ key: 'weather', label: '날씨', value: jd && lo !== null && hi !== null ? `${lo}°/${hi}°${needsUmbrella(s.jarvis) ? ' 우산' : ''}` : '확인 필요', state: st(!!jd && lo !== null, fW), href: jd?.report_url ?? null, freshness: fW });
    const fm = metric(s.fixedcost?.digest, '이번 달 예상');
    const fF = fr('fixedcost', 'fixedcost');
    out.push({ key: 'fixedcost', label: '고정비', value: fm !== null ? won(fm) : '확인 필요', state: st(fm !== null, fF), href: s.fixedcost?.digest?.report_url ?? null, freshness: fF });
    const sox = metric(s.chiply?.digest, 'SOX');
    const fS = fr('chiply', 'quote');
    out.push({ key: 'sox', label: 'SOX', value: sox !== null ? `${sox < 0 ? '▼' : '▲'}${Math.abs(sox).toFixed(2)}%` : '확인 필요', state: st(sox !== null, fS), href: s.chiply?.digest?.report_url ?? null, freshness: fS });
    const cy = s.cheongyak?.digest;
    const fC = fr('cheongyak', 'cheongyak');
    out.push({ key: 'cheongyak', label: '청약', value: cy?.headline ? cy.headline.replace('청약 ', '') : '확인 필요', state: st(!!cy?.headline, fC), href: cy?.report_url ?? null, freshness: fC });
    // 오늘 확인할 것: 확인 안 한 중요 변화 + 승인 대기 + 진행 중 실행(계산은 DB 만, 외부 호출 없음)
    const since = new Date(deps.now().getTime() - 48 * 3600_000).toISOString();
    const [crit, waiting, running] = await Promise.all([
      countUnackedCritical(c.env.DB, since),
      first<{ n: number }>(c.env.DB, `SELECT COUNT(*) AS n FROM tasks WHERE status = 'awaiting_approval'`),
      first<{ n: number }>(c.env.DB, `SELECT COUNT(*) AS n FROM workflow_executions WHERE status IN ('dispatching','accepted','queued','in_progress')`),
    ]);
    const todo = crit.length + (waiting?.n ?? 0);
    out.push({ key: 'today', label: '확인', value: todo ? `${todo}건${running?.n ? ` · 실행 ${running.n}` : ''}` : running?.n ? `실행 ${running.n}` : '없음', state: crit.length ? 'missing' : 'ok', href: '/tasks' });
    const fH = freshnessOf('AutoMateHQ', hq.available ? hq.generatedAt : null, nowR, FRESH_POLICY.hq!, { fetchedAt: hq.available ? hq.generatedAt : null, error: hq.available ? null : hq.reason });
    // 오래된 스냅샷으로 "정상"이라고 하지 않는다(장애는 지연돼도 보여 줌)
    const hqValue = !hq.available ? '확인 필요' : hq.openIncidents.length ? `장애 ${hq.openIncidents.length}${fH.state === 'fresh' ? '' : '(지연)'}` : fH.state === 'fresh' ? '정상' : '확인 필요';
    out.push({ key: 'hq', label: 'HQ', value: hqValue, state: !hq.available ? 'missing' : fH.state === 'fresh' ? 'ok' : 'stale', href: hq.available ? hqLink('/') : null, freshness: fH });
    return c.json({ ok: true, data: out });
  });

  // ---------------- 작업 ----------------
  app.get('/api/tasks', async (c) => c.json({ ok: true, data: await listTasks(c.env.DB) }));

  app.post('/api/tasks/:id/approve', async (c) => {
    const now = deps.now();
    const row = await getTaskRow(c.env.DB, c.req.param('id'));
    if (!row) throw notFound();
    const { voice, transcript } = await voiceBody(c.req.raw);
    // 랭 4.1 음성 승인: A1·A2 만, 2분 안, 부정 없음, 대기 카드 하나, 같은 로그인 세션, A2 는 대상 이름까지. 화면 버튼 승인은 그대로
    if (voice) {
      const since = new Date(now.getTime() - VOICE_WINDOW_MS).toISOString();
      const pending = (await first<{ n: number }>(c.env.DB, `SELECT COUNT(*) AS n FROM tasks WHERE status = 'awaiting_approval' AND created_at >= ?`, since))?.n ?? 0;
      const origin = (await first<{ origin_session: string | null }>(c.env.DB, `SELECT origin_session FROM tasks WHERE id = ?`, row.id).catch(() => null))?.origin_session ?? null;
      const mine = await sessionKey(c as unknown as AppContext);
      const refusal = voiceApprovalCheck({
        transcript: transcript || '승인',
        card: { risk: row.risk, createdAt: row.created_at, title: row.title, what: row.what },
        now: now.getTime(),
        pendingCards: Math.max(1, pending),
        sameSession: !origin || !mine || origin === mine,
      });
      if (refusal) {
        await audit(c.env.DB, now, 'task.voice_refused', row.id, refusal);
        throw conflict(VOICE_REFUSAL_TEXT[refusal], { code: `voice_${refusal}` });
      }
    }
    // 랭 3.0: 작업 단계 카드면 작업이 멈춤·취소·만료됐는지, 카드 내용이 실행할 내용과 같은지 먼저 본다
    const refused = await guardApproval(c.env, now, row);
    if (refused) throw conflict(refused);
    // 랭 4.1: 만료·내용 변조·대상 변경을 캐시 없이 다시 확인한다. 대상이 바뀌었으면 새 카드로 다시 보여 준다
    const card = await checkCard(c.env, deps, row.id);
    if (!card.ok) {
      const newCardId = card.reissue ? await reissueCalendarCard(c.env, deps, row.id).catch(() => null) : null;
      await audit(c.env.DB, now, 'task.approve.refused', row.id, card.code);
      throw conflict(card.reason, { code: card.code, newCardId });
    }
    // 원자적으로 차지한다: 승인 버튼을 두 번 눌러도(두 탭·재전송) 실행은 한 번만
    const claimed = (await run(c.env.DB, `UPDATE tasks SET status = 'running', updated_at = ? WHERE id = ? AND status = 'awaiting_approval'`, now.toISOString(), row.id)).meta.changes > 0;
    if (!claimed) throw conflict('이미 처리된 작업입니다.');
    await addTaskEvent(c.env.DB, now, row.id, 'approved', voice ? '승인함(음성)' : '승인함');
    await audit(c.env.DB, now, voice ? 'task.approve.voice' : 'task.approve', row.id, row.tool);
    let verified: string | null = null; // 화면의 성공 연출은 이 값이 verified 일 때만
    try {
      const args = JSON.parse(row.plan_json) as Record<string, unknown>;
      const out = await executeApproved(c.env, deps, await settingsOf(c.env), row.tool, args, row.id);
      const f = out.facts as { ok?: boolean; pending?: boolean };
      // 랭 4.1: 실행 결과를 캐시 없이 다시 읽어 확인한다(성공이라 말하기 전에)
      const verify = await verifyAfterRun(c.env, deps, row.tool, args, out);
      await recordCardVerification(c.env, row.id, verify.status, verify.detail);
      verified = verify.status;
      if (verify.status === 'mismatch' || verify.status === 'unknown') {
        out.text = `${out.text}\n확인 결과: ${VERIFY_LABEL[verify.status]} — ${verify.detail}`.trim();
        out.alert = true;
      }
      const ok = f.ok !== false && verify.status !== 'mismatch';
      if (ok && f.pending) {
        // 외부 실행이 접수만 됐다: 작업은 running 으로 두고 실행 추적기가 끝날 때 done/failed 로 닫는다
        await setTaskStatus(c.env.DB, deps.now(), row.id, 'running', out.facts);
        await pokeAgenda(c.env).catch(() => undefined);
      } else {
        await addTaskEvent(c.env.DB, deps.now(), row.id, ok ? 'done' : 'failed', out.text);
        await setTaskStatus(c.env.DB, deps.now(), row.id, ok ? 'done' : 'failed', out.facts);
      }
      // 랭 3.0: 작업 단계 카드였다면 단계 결과를 남기고 작업을 이어 간다(아니면 아무 일도 하지 않음)
      await onApprovalResolved(c.env, deps, row.id, { decision: 'approved', ok, pending: ok && !!f.pending, text: out.text, voice, verify }).catch(() => undefined);
    } catch (err) {
      await addTaskEvent(c.env.DB, deps.now(), row.id, 'failed', `실행 실패: ${redact((err as Error).message, 120)}`);
      await setTaskStatus(c.env.DB, deps.now(), row.id, 'failed');
      await onApprovalResolved(c.env, deps, row.id, { decision: 'approved', ok: false, text: `실행 실패: ${redact((err as Error).message, 120)}`, voice }).catch(() => undefined);
    }
    return c.json({ ok: true, data: { ...(await getTask(c.env.DB, row.id)), verify: verified } });
  });

  app.post('/api/tasks/:id/reject', async (c) => {
    const now = deps.now();
    const row = await getTaskRow(c.env.DB, c.req.param('id'));
    if (!row) throw notFound();
    if (row.status !== 'awaiting_approval') throw conflict('이미 처리된 작업입니다.');
    await setTaskStatus(c.env.DB, now, row.id, 'cancelled');
    const voice = await viaVoice(c.req.raw);
    await addTaskEvent(c.env.DB, now, row.id, 'rejected', voice ? '거절함(음성)' : '거절함');
    await audit(c.env.DB, now, voice ? 'task.reject.voice' : 'task.reject', row.id, row.tool);
    await onApprovalResolved(c.env, deps, row.id, { decision: 'rejected', voice }).catch(() => undefined);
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
    await cancelJobForTask(c.env, now, row.id);
    await pokeAgenda(c.env).catch(() => undefined);
    return c.json({ ok: true, data: await getTask(c.env.DB, row.id) });
  });

  // ---------------- Claude 맡기기(D-28) ----------------
  /** 결과가 온 뒤 대화창이 답을 보여 줬는지 잠시 뒤 확인하고, 끊겼으면 알림으로 보낸다 */
  const checkRead = (c: { env: Env; executionCtx: unknown }, id: string) => {
    let ctx: { waitUntil(p: Promise<unknown>): void };
    try {
      ctx = c.executionCtx as typeof ctx; // 시험처럼 실행 컨텍스트가 없으면 던진다
    } catch {
      return;
    }
    ctx.waitUntil(
      new Promise((r) => setTimeout(r, 10_000)).then(() => notifyIfUnread(c.env, deps, id)).catch((err) => console.error('claude_unread_failed', logSafe((err as Error).message))),
    );
  };
  // 러너(PC)가 다음 일을 가져간다. 30초마다 묻는 것이 곧 "켜져 있음" 신호
  app.post('/api/claude/runner/next', async (c) => {
    if (!runnerAuthorized(c.env, c.req.header('authorization'))) return c.json({ ok: false, error: { code: 'UNAUTHORIZED', message: '러너 토큰이 맞지 않습니다.' } }, 401);
    const body = (await c.req.json().catch(() => ({}))) as { wait?: unknown; ready?: unknown };
    // 러너가 로그인 만료를 알리면 일을 주지 않고 "꺼짐"으로 본다 → 질문은 클라우드로 간다(D-77)
    if (body.ready === false) {
      await setRunnerProblem(c.env, deps, 'report');
      return c.json({ ok: true, data: null });
    }
    if (body.ready === true) await setRunnerProblem(c.env, deps, null);
    const wait = typeof body.wait === 'number' && Number.isFinite(body.wait) ? body.wait : 0;
    const job = await claimNextJobWaiting(c.env, deps, wait, (ms) => new Promise((r) => setTimeout(r, ms)));
    if (!job) return c.json({ ok: true, data: null });
    // 대화에서 바로 물은 것에는 지금 시각과 앞 대화를 붙인다
    const chat = job.origin === 'chat' && !job.task_id;
    const prompt = chat ? withContext(deps.now(), await recentTurns(c.env.DB, new Date(job.created_at)), 'pc_runner', job.prompt) : job.prompt;
    return c.json({ ok: true, data: { id: job.id, mode: job.mode, prompt, deep: job.origin === 'capture' } });
  });
  app.post('/api/claude/runner/:id/result', async (c) => {
    if (!runnerAuthorized(c.env, c.req.header('authorization'))) return c.json({ ok: false, error: { code: 'UNAUTHORIZED', message: '러너 토큰이 맞지 않습니다.' } }, 401);
    const body = runnerResult.parse(await c.req.json());
    const r = await finishJob(c.env, deps, c.req.param('id'), body);
    if (r === 'not_found') throw notFound();
    if (r === 'conflict') throw conflict('이미 끝났거나 취소된 작업입니다.');
    checkRead(c, c.req.param('id'));
    return c.json({ ok: true, data: null });
  });
  // 루틴(클라우드)의 결과 회신. 본문은 신뢰할 수 없는 자료로만 저장한다(finishJob·cleanSources)
  app.post('/api/claude/routine/:id/result', async (c) => {
    const id = c.req.param('id');
    if (!(await callbackAuthorized(c.env, deps.now(), id, c.req.header('authorization')))) return c.json({ ok: false, error: { code: 'UNAUTHORIZED', message: '회신 토큰이 맞지 않습니다.' } }, 401);
    const raw = await readLimited(c.req.raw);
    if (raw === null) return c.json({ ok: false, error: { code: 'TOO_LARGE', message: '회신이 너무 큽니다.' } }, 413);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw badRequest('JSON 이 아닙니다.');
    }
    const r = await finishJob(c.env, deps, id, runnerResult.parse(parsed), 'cloud');
    if (r !== 'ok') throw conflict('이미 끝났거나 취소된 작업입니다.');
    checkRead(c, id);
    await audit(c.env.DB, deps.now(), 'claude.routine_result', id);
    return c.json({ ok: true, data: null });
  });
  app.get('/api/claude/status', async (c) => {
    const now = deps.now();
    return c.json({ ok: true, data: { ...(await runnerOnline(c.env, now)), cloud: await routineStatus(c.env, now) } });
  });
  // ---------------- MCP 연결(D-63) ----------------
  app.get('/api/mcp/status', async (c) => c.json({ ok: true, data: await mcpStatus(c.env) }));
  app.post('/api/mcp/connections/:id/disconnect', async (c) => {
    await mcpDisconnect(c.env, deps, z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).parse(c.req.param('id')));
    return c.json({ ok: true, data: await mcpStatus(c.env) });
  });
  app.get('/api/claude/jobs', async (c) => c.json({ ok: true, data: await listJobs(c.env, 20) }));
  // 작업함에서 바로 맡기기(D-66)
  app.post('/api/claude/jobs', async (c) => {
    const body = claudeCapture.parse(await c.req.json());
    try {
      const job = await captureJob(c.env, deps, body);
      await audit(c.env.DB, deps.now(), 'claude.capture', job.id, body.how);
      await pokeAgenda(c.env).catch(() => undefined);
      return c.json({ ok: true, data: job });
    } catch (err) {
      if (err instanceof RunnerPrivacyBlocked || err instanceof RoutineUnavailable || err instanceof CaptureRejected) throw conflict(err.message);
      throw err;
    }
  });
  app.post('/api/claude/jobs/:id/cancel', async (c) => {
    const r = await cancelCapture(c.env, deps.now(), c.req.param('id'));
    if (r === 'not_found') throw notFound();
    if (r === 'conflict') throw conflict('이미 끝난 작업입니다.');
    return c.json({ ok: true, data: await getJob(c.env, c.req.param('id')) });
  });

  // ---------------- 내 정보(D-29) ----------------
  app.get('/api/knowledge', async (c) => c.json({ ok: true, data: await knowledgeStatus(c.env) }));
  app.put('/api/knowledge/sources', async (c) => {
    const body = knowledgeSources.parse(await c.req.json());
    await putSources(c.env, deps.now(), body);
    await audit(c.env.DB, deps.now(), 'knowledge.sources', null, `${body.portfolio.length}/${body.blog.length}/${body.github.length}`);
    return c.json({ ok: true, data: await knowledgeStatus(c.env) });
  });
  /** 지금 동기화: 목록을 새로 고치고 남은 본문을 한 번(예산만큼) 읽는다. 나머지는 Agenda 가 5분 간격으로 */
  app.post('/api/knowledge/sync', async (c) => {
    const st = await knowledgeStatus(c.env);
    if (st.lastSyncAt && deps.now().getTime() - Date.parse(st.lastSyncAt) < 30_000) throw conflict('방금 동기화했어요. 잠시 뒤에 다시 눌러 주세요.');
    await syncKnowledge(c.env, deps, { force: true });
    await pokeAgenda(c.env);
    return c.json({ ok: true, data: await knowledgeStatus(c.env) });
  });

  // ---------------- 기억 ----------------
  app.get('/api/memory', async (c) => c.json({ ok: true, data: await listMemories(c.env.DB) }));
  /** 검색: 분류·중요도 거르기 + 관련도 점수(만료된 것은 기본 제외) */
  app.get('/api/memory/search', async (c) => {
    const q = z
      .object({ q: z.string().max(100).optional(), category: z.enum(MEMORY_CATEGORIES).optional(), importance: z.enum(MEMORY_IMPORTANCE).optional(), expired: z.enum(['0', '1']).optional() })
      .parse(Object.fromEntries(new URL(c.req.url).searchParams));
    return c.json({ ok: true, data: await searchMemories(c.env.DB, deps.now(), { q: q.q, category: q.category, importance: q.importance, includeExpired: q.expired === '1', limit: 100 }) });
  });
  /** 비슷한 기억 묶음(정리용). 일반 코드 바이그램 유사도 */
  app.get('/api/memory/duplicates', async (c) => {
    const list = await listMemories(c.env.DB);
    const groups: string[][] = [];
    const seen = new Set<string>();
    for (let i = 0; i < list.length; i++) {
      if (seen.has(list[i]!.id)) continue;
      const g = [list[i]!.id];
      for (let j = i + 1; j < list.length; j++) if (!seen.has(list[j]!.id) && similarity(list[i]!.text, list[j]!.text) >= DUPLICATE_THRESHOLD) g.push(list[j]!.id);
      if (g.length > 1) {
        g.forEach((id) => seen.add(id));
        groups.push(g);
      }
    }
    return c.json({ ok: true, data: groups.slice(0, 20) });
  });
  /** 저장 전 확인: 중복·충돌·제안값 */
  app.post('/api/memory/check', async (c) => {
    const body = memoryInput.pick({ kind: true, text: true }).parse(await c.req.json());
    return c.json({ ok: true, data: await checkMemory(c.env.DB, deps.now(), body.kind, body.text) });
  });
  app.post('/api/memory', async (c) => {
    const body = memoryInput.extend({ source: z.enum(['user_said', 'user_confirmed']).optional() }).parse(await c.req.json());
    const reject = memoryRejectReason(body.text);
    if (reject) throw badRequest(reject);
    const meta = { category: body.category, importance: body.importance, expiresAt: body.expiresAt };
    // 충돌 카드에서 "바꾸기"를 고르면 기존 기억을 고친다(새로 하나 더 만들지 않음)
    if (body.replaceId) {
      const cur = await getMemory(c.env.DB, body.replaceId);
      if (!cur) throw notFound('바꿀 기억을 찾을 수 없습니다.');
      const m = await updateMemory(c.env.DB, deps.now(), cur.id, { kind: body.kind, text: body.text, pinned: body.pinned ?? cur.pinned, ...meta });
      await audit(c.env.DB, deps.now(), 'memory.replace', cur.id);
      return c.json({ ok: true, data: m });
    }
    // 같은 내용이 이미 있으면 새로 만들지 않고 기존 것을 돌려준다
    const check = await checkMemory(c.env.DB, deps.now(), body.kind, body.text);
    if (check.duplicate) return c.json({ ok: true, data: check.duplicate, duplicate: true });
    return c.json({ ok: true, data: await createMemory(c.env.DB, deps.now(), body.kind, body.text, body.source ?? 'user_said', body.pinned ?? false, meta) });
  });
  app.patch('/api/memory/:id', async (c) => {
    const body = memoryInput.parse(await c.req.json());
    const reject = memoryRejectReason(body.text);
    if (reject) throw badRequest(reject);
    const m = await updateMemory(c.env.DB, deps.now(), c.req.param('id'), { kind: body.kind, text: body.text, pinned: body.pinned ?? false, category: body.category, importance: body.importance, expiresAt: body.expiresAt });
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

  // ================= Rang 2.0 =================
  // ---------------- 오늘의 실행 계획 ----------------
  app.get('/api/plan', async (c) => {
    const range = c.req.query('range') === 'week' ? 'week' : 'today';
    return c.json({ ok: true, data: await dailyPlan(c.env, deps, range) });
  });

  // ---------------- 워크플로 실행 추적 ----------------
  app.get('/api/workflows/executions', async (c) => c.json({ ok: true, data: await listExecutions(c.env, Math.min(Number(c.req.query('limit') ?? 30) || 30, 100)) }));
  app.get('/api/workflows/executions/:id', async (c) => {
    const e = await getExecution(c.env, c.req.param('id'));
    if (!e) throw notFound();
    return c.json({ ok: true, data: e });
  });
  /** 실패한 실행 다시 시도: 자동 재시도는 없다. 승인 카드(작업)를 만들어 돌려준다 */
  app.post('/api/workflows/executions/:id/retry', async (c) => {
    const e = await getExecution(c.env, c.req.param('id'));
    if (!e) throw notFound();
    if (!e.retryable) throw conflict('다시 시도할 수 없는 실행입니다(허용 목록에 없거나, 실패가 아니거나, 같은 자동화가 실행 중).');
    const existing = await first<{ id: string }>(c.env.DB, `SELECT id FROM tasks WHERE status = 'awaiting_approval' AND tool = 'workflow_rerun' AND plan_json LIKE ?`, `%"retryOf":${JSON.stringify(e.id)}%`);
    if (existing) return c.json({ ok: true, data: await getTask(c.env.DB, existing.id) });
    const w = workflowList(c.env).find((x) => x.key === e.workflowId)!;
    const id = await createTask(c.env.DB, deps.now(), { title: `${w.label} 다시 돌리기`, status: 'awaiting_approval', risk: 'A2', tool: 'workflow_rerun', args: { key: w.key, retryOf: e.id }, what: `${w.label} 실패한 실행 재시도 · 결과는 작업함에서 추적`, where: `GitHub ${w.repo} · ${w.workflow}`, reversible: '실행 자체는 되돌릴 수 없음' });
    await audit(c.env.DB, deps.now(), 'workflow.retry_requested', e.id, w.key);
    return c.json({ ok: true, data: await getTask(c.env.DB, id) });
  });

  // ---------------- 변화 감지 ----------------
  app.get('/api/changes', async (c) => c.json({ ok: true, data: await listChanges(c.env.DB, { limit: Math.min(Number(c.req.query('limit') ?? 50) || 50, 200), unackedOnly: c.req.query('unacked') === '1' }) }));
  app.post('/api/changes/ack-all', async (c) => c.json({ ok: true, data: { acknowledged: await ackAllChanges(c.env.DB, deps.now()) } }));
  app.post('/api/changes/:id/ack', async (c) => {
    if (!(await ackChange(c.env.DB, deps.now(), c.req.param('id')))) throw notFound();
    return c.json({ ok: true, data: null });
  });
  app.get('/api/notify/prefs', async (c) => c.json({ ok: true, data: await getNotifyPrefs(c.env) }));
  app.put('/api/notify/prefs', async (c) => {
    const patch = notifyPrefsInput.parse(await c.req.json());
    const next = await putNotifyPrefs(c.env, deps.now(), patch);
    await audit(c.env.DB, deps.now(), 'notify.prefs', null);
    await pokeAgenda(c.env).catch(() => undefined);
    return c.json({ ok: true, data: next });
  });

  // ---------------- 반복 루틴 ----------------
  app.get('/api/routines', async (c) => c.json({ ok: true, data: await listRoutines(c.env.DB) }));
  app.get('/api/routines/runs', async (c) => c.json({ ok: true, data: await listRoutineRuns(c.env.DB, Math.min(Number(c.req.query('limit') ?? 30) || 30, 100)) }));
  app.post('/api/routines', async (c) => {
    const body = routineInput.parse(await c.req.json());
    try {
      const r = await createRoutine(c.env.DB, deps.now(), body);
      await audit(c.env.DB, deps.now(), 'routine.create', r.id);
      await pokeAgenda(c.env).catch(() => undefined);
      return c.json({ ok: true, data: r });
    } catch (err) {
      if (err instanceof RoutineError) throw badRequest(err.message);
      throw err;
    }
  });
  app.patch('/api/routines/:id', async (c) => {
    const patch = routinePatchInput.parse(await c.req.json());
    try {
      const r = await updateRoutine(c.env.DB, deps.now(), c.req.param('id'), patch);
      if (!r) throw notFound();
      await pokeAgenda(c.env).catch(() => undefined);
      return c.json({ ok: true, data: r });
    } catch (err) {
      if (err instanceof RoutineError) throw badRequest(err.message);
      throw err;
    }
  });
  app.delete('/api/routines/:id', async (c) => {
    if (!(await deleteRoutine(c.env.DB, c.req.param('id')))) throw notFound();
    await audit(c.env.DB, deps.now(), 'routine.delete', c.req.param('id'));
    await pokeAgenda(c.env).catch(() => undefined);
    return c.json({ ok: true, data: null });
  });

  // ---------------- 구글 캘린더 ----------------
  app.get('/api/calendar/status', async (c) => c.json({ ok: true, data: await calendarStatus(c.env) }));
  app.get('/api/calendar/connect', async (c) => {
    try {
      return c.redirect(await calendarAuthorizeUrl(c.env, deps));
    } catch (err) {
      if (err instanceof CalendarNotConnected) throw badRequest(notConnectedText(err.reason));
      throw err;
    }
  });
  // 구글에서 돌아오는 교차 사이트 GET → 세션 쿠키 대신 1회용 state(10분)로 검증한다(카카오와 같은 방식)
  app.get('/api/calendar/callback', async (c) => {
    try {
      await calendarCallback(c.env, deps, { code: c.req.query('code'), state: c.req.query('state'), error: c.req.query('error') });
      await audit(c.env.DB, deps.now(), 'calendar.connect', null);
      return c.redirect('/settings?calendar=connected');
    } catch (err) {
      console.error('calendar_callback_failed', logSafe((err as Error).message, 120));
      return c.redirect('/settings?calendar=error');
    }
  });
  app.post('/api/calendar/disconnect', async (c) => {
    await calendarDisconnect(c.env, deps);
    await audit(c.env.DB, deps.now(), 'calendar.disconnect', null);
    return c.json({ ok: true, data: await calendarStatus(c.env) });
  });
  app.get('/api/calendar/events', async (c) => {
    const now = deps.now();
    const from = c.req.query('from') ? new Date(c.req.query('from')!) : now;
    const to = c.req.query('to') ? new Date(c.req.query('to')!) : new Date(now.getTime() + 7 * 86400_000);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from || to.getTime() - from.getTime() > 62 * 86400_000) throw badRequest('조회 기간이 올바르지 않습니다(최대 62일).');
    try {
      return c.json({ ok: true, data: (await listEvents(c.env, deps, from, to)).map(({ etag: _etag, ...e }) => e) });
    } catch (err) {
      if (err instanceof CalendarNotConnected) throw conflict(notConnectedText(err.reason), { reason: err.reason });
      throw err;
    }
  });

  // ---------------- 랭 3.0 ----------------
  agent3Routes(app, deps);
  lifeRoutes(app, deps);
  rang41Routes(app, deps);
  rang45Routes(app, deps);
  opsRoutes(app, deps);
  rang50Routes(app, deps);
  rang50AutomationRoutes(app, deps);
  rang50PersonalRoutes(app, deps);
  rang50ProjectRoutes(app, deps);
  rang60ReportRoutes(app, deps);
  rang60GoalRoutes(app, deps);
  rang60RelationRoutes(app, deps);

  // ---------------- 기기 연결(QR) ----------------
  pairSessionRoutes(app, deps);

  app.post('/api/auth/logout-all', async (c) => c.json({ ok: true, data: { ended: await logoutAll(c as AppContext) } }));

  return app;
}
