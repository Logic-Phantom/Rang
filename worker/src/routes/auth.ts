// 로그인·세션. AutoMateHQ 와 같은 방식(PBKDF2 + HttpOnly 세션 쿠키 + CSRF + 90일 sliding).
import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { DEFAULT_SETTINGS, type SettingsDto } from '../../../shared/types';
import { countPendingApprovals } from '../agent/repo';
import { loadHq } from '../connectors/hq';
import { countUnackedCritical } from '../watch/store';
import type { AppDeps, Env } from '../env';
import { first, run } from '../lib/db';
import { tooMany, unauthorized } from '../lib/http';
import { audit, getSetting } from '../lib/kv';
import { verifyPassword } from '../security/crypto';
import { expireOpenPairings } from './pair';
import { SESSION_COOKIE, clientKey, cookieOptions, createSession, destroyAllSessions, destroySession, isLocalRequest, loadSession, renewPersistentSession, sessionTtlSeconds, type AppContext, type AppVars } from '../security/session';

export const SETTINGS_KEY = 'user.settings';
const loginSchema = z.object({ password: z.string().min(1).max(200), remember: z.boolean().optional() });

export async function rateLimited(c: AppContext, key: string, limit: number, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - 15 * 60_000).toISOString();
  await run(c.env.DB, `DELETE FROM login_attempts WHERE at < ?`, since);
  const n = (await first<{ n: number }>(c.env.DB, `SELECT COUNT(*) AS n FROM login_attempts WHERE client_key = ? AND at >= ?`, key, since))?.n ?? 0;
  if (n >= limit) return true;
  await run(c.env.DB, `INSERT INTO login_attempts (client_key, at) VALUES (?,?)`, key, now.toISOString());
  return false;
}

export function authRoutes(deps: AppDeps) {
  const app = new Hono<{ Bindings: Env; Variables: AppVars }>();

  app.post('/api/auth/login', async (c) => {
    const now = deps.now();
    const key = await clientKey(c as AppContext);
    const demoLocal = c.env.APP_MODE === 'demo' && isLocalRequest(c.req.url);
    if (await rateLimited(c as AppContext, key, demoLocal ? 200 : 5, now)) throw tooMany('로그인 시도가 너무 많습니다. 15분 후 다시 시도하세요.');
    const { password, remember } = loginSchema.parse(await c.req.json());
    // 데모 모드 + 로컬 접속에서만 개발용 비밀번호 'demo'. 운영은 ADMIN_PASSWORD_HASH 필수.
    const valid = c.env.ADMIN_PASSWORD_HASH ? await verifyPassword(password, c.env.ADMIN_PASSWORD_HASH) : demoLocal && password === 'demo';
    if (!valid) {
      await audit(c.env.DB, now, 'auth.login_failed', null);
      throw unauthorized('비밀번호가 맞지 않습니다.');
    }
    const s = await createSession(c.env.DB, now, key, remember ?? false);
    setCookie(c, SESSION_COOKIE, s.token, cookieOptions(c.req.url, sessionTtlSeconds(s.persistent)));
    await audit(c.env.DB, now, 'auth.login', null, s.persistent ? 'persistent' : '');
    return c.json({ ok: true, data: { csrfToken: s.csrfToken } });
  });

  app.get('/api/auth/session', async (c) => {
    const now = deps.now();
    const token = getCookie(c, SESSION_COOKIE);
    let session = await loadSession(c.env.DB, token, now);
    if (!session || !token) throw unauthorized();
    session = await renewPersistentSession(c as AppContext, token, session, now);
    const settings = { ...DEFAULT_SETTINGS, ...(await getSetting<Partial<SettingsDto>>(c.env.DB, SETTINGS_KEY, {})) };
    const hq = await loadHq(c.env, deps);
    // 확인 안 한 중요 변화(자동화 실패·연결 만료 등, 48시간 안)도 얼굴 alert 로 올린다
    const critical = await countUnackedCritical(c.env.DB, new Date(deps.now().getTime() - 48 * 3600_000).toISOString()).catch(() => []);
    const alerts = [...hq.openIncidents.map((i) => `HQ 장애: ${i.title}`), ...hq.expiringTokens.map((t) => `토큰 만료 임박: ${t.name}`), ...critical.slice(0, 3).map((x) => x.title)];
    return c.json({ ok: true, data: { authenticated: true, csrfToken: session.csrfToken, mode: c.env.APP_MODE, settings, pendingApprovals: await countPendingApprovals(c.env.DB), alerts } });
  });

  app.post('/api/auth/logout', async (c) => {
    await destroySession(c.env.DB, getCookie(c, SESSION_COOKIE));
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.json({ ok: true, data: null });
  });

  return app;
}

export async function logoutAll(c: AppContext) {
  const n = await destroyAllSessions(c.env.DB);
  // 아직 쓰이지 않은 QR 로그인·이어받기 요청도 막는다(승인만 받고 기다리는 기기가 나중에 세션을 받지 못하게)
  await expireOpenPairings(c.env.DB);
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
  return n;
}
