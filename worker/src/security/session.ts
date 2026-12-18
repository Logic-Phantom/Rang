// AutoMateHQ worker/src/security/session.ts 이식(테이블·쿠키 이름만 바꿈). PBKDF2 해시 + HttpOnly 쿠키 + 세션별 CSRF + 90일 sliding.
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import type { Env } from '../env';
import { first, run, type Db } from '../lib/db';
import { forbidden, unauthorized } from '../lib/http';
import { randomToken, sha256Hex, timingSafeEqual } from './crypto';
import { sha256hex } from '../lib/hash';

export const SESSION_COOKIE = 'rang_session';
export const SESSION_TTL_HOURS = 12;
/** "이 기기에서 로그인 유지"를 고른 세션의 수명. 사용할 때마다 이 길이로 연장(sliding)한다. */
export const PERSISTENT_SESSION_DAYS = 90;
/** 남은 수명이 이보다 짧아지면 연장한다(매 요청 DB 쓰기를 피하려고 하루 단위로만) */
const RENEW_WHEN_REMAINING_DAYS = PERSISTENT_SESSION_DAYS - 1;

export interface SessionInfo {
  csrfToken: string;
  expiresAt: string;
  persistent: boolean;
}

export type AppVars = { session: SessionInfo | null; actor: string };
export type AppContext = Context<{ Bindings: Env; Variables: AppVars }>;

export function isLocalRequest(url: string): boolean {
  const host = new URL(url).hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

export function cookieOptions(url: string, maxAgeSeconds: number) {
  return {
    httpOnly: true,
    // 로컬 http 개발 환경에서만 Secure를 끈다
    secure: !isLocalRequest(url) || new URL(url).protocol === 'https:',
    sameSite: 'Strict' as const,
    path: '/',
    maxAge: maxAgeSeconds,
  };
}

export function sessionTtlSeconds(persistent: boolean): number {
  return persistent ? PERSISTENT_SESSION_DAYS * 86400 : SESSION_TTL_HOURS * 3600;
}

export async function createSession(db: Db, now: Date, ipHash: string | null, persistent = false) {
  const token = randomToken(32);
  const csrfToken = randomToken(24);
  const expiresAt = new Date(now.getTime() + sessionTtlSeconds(persistent) * 1000).toISOString();
  await run(
    db,
    `INSERT INTO sessions (token_hash, csrf_token, created_at, expires_at, last_seen_at, ip_hash, persistent) VALUES (?,?,?,?,?,?,?)`,
    await sha256Hex(token),
    csrfToken,
    now.toISOString(),
    expiresAt,
    now.toISOString(),
    ipHash,
    persistent ? 1 : 0,
  );
  return { token, csrfToken, expiresAt, persistent };
}

/**
 * 장기 세션은 쓸 때마다 수명을 연장한다(하루에 한 번만 DB를 갱신). 쿠키도 같은 수명으로 다시 내려보낸다.
 * 비밀번호는 어디에도 저장하지 않는다 — 브라우저에는 HttpOnly 세션 쿠키만 남는다.
 */
export async function renewPersistentSession(c: AppContext, token: string, session: SessionInfo, now: Date): Promise<SessionInfo> {
  if (!session.persistent) return session;
  const remainingMs = new Date(session.expiresAt).getTime() - now.getTime();
  if (remainingMs > RENEW_WHEN_REMAINING_DAYS * 86400_000) return session;
  const expiresAt = new Date(now.getTime() + sessionTtlSeconds(true) * 1000).toISOString();
  await run(c.env.DB, `UPDATE sessions SET expires_at=?, last_seen_at=? WHERE token_hash=?`, expiresAt, now.toISOString(), await sha256Hex(token));
  setCookie(c, SESSION_COOKIE, token, cookieOptions(c.req.url, sessionTtlSeconds(true)));
  return { ...session, expiresAt };
}

/** 모든 기기의 관리자 세션을 끝낸다(분실·공유 PC 대비). */
export async function destroyAllSessions(db: Db): Promise<number> {
  return (await run(db, `DELETE FROM sessions`)).meta.changes;
}

export async function loadSession(db: Db, token: string | undefined, now: Date): Promise<SessionInfo | null> {
  if (!token) return null;
  const row = await first<{ csrf_token: string; expires_at: string; persistent: number }>(
    db,
    `SELECT csrf_token, expires_at, persistent FROM sessions WHERE token_hash = ? AND expires_at > ?`,
    await sha256Hex(token),
    now.toISOString(),
  );
  return row ? { csrfToken: row.csrf_token, expiresAt: row.expires_at, persistent: row.persistent === 1 } : null;
}

export async function destroySession(db: Db, token: string | undefined) {
  if (token) await run(db, `DELETE FROM sessions WHERE token_hash = ?`, await sha256Hex(token));
}

/** 허용 Origin 목록: ALLOWED_ORIGINS 또는 PUBLIC_BASE_URL. 둘 다 없으면 요청 자신의 origin(same-origin)만. */
export function allowedOrigins(env: Env, requestUrl: string): string[] {
  const list = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (env.PUBLIC_BASE_URL) list.push(new URL(env.PUBLIC_BASE_URL).origin);
  list.push(new URL(requestUrl).origin);
  return [...new Set(list)];
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * 로그인 + CSRF 미들웨어.
 * - 세션 쿠키(HttpOnly·Secure·SameSite=Strict) 필수
 * - 상태 변경 요청은 Origin 검사 + X-CSRF-Token(세션별) 일치 필수
 */
export function requireSession(nowFn: () => Date): MiddlewareHandler<{ Bindings: Env; Variables: AppVars }> {
  return async (c, next) => {
    const token = getCookie(c, SESSION_COOKIE);
    const now = nowFn();
    let session = await loadSession(c.env.DB, token, now);
    if (!session || !token) throw unauthorized();
    if (!SAFE_METHODS.has(c.req.method)) {
      const origin = c.req.header('origin');
      if (origin && !allowedOrigins(c.env, c.req.url).includes(origin)) throw forbidden('허용되지 않은 Origin입니다.');
      const csrf = c.req.header('x-csrf-token') ?? '';
      if (!timingSafeEqual(csrf, session.csrfToken)) throw forbidden('CSRF 토큰이 올바르지 않습니다.');
    }
    session = await renewPersistentSession(c as AppContext, token, session, now);
    c.set('session', session);
    c.set('actor', 'me');
    await next();
  };
}

export async function clientKey(c: AppContext): Promise<string> {
  const ip = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'local';
  return (await sha256Hex(`ip:${ip}`)).slice(0, 24);
}

/** 로그인 세션을 가리키는 짧은 해시(토큰 원문은 저장하지 않는다). 승인 카드 출처·연속 대화 상태 키 */
export async function sessionKeyOf(c: Context): Promise<string | null> {
  const t = getCookie(c, SESSION_COOKIE);
  if (!t) return null;
  return (await sha256hex(`sess:${t}`)).slice(0, 32);
}
