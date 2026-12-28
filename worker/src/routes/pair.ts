// 기기 연결(QR): "QR로 로그인"(login)과 "휴대폰으로 이어서"(handoff).
// 보안 규칙
// - 비밀(pollSecret·claimSecret)은 해시만 저장하고, 로그·감사 기록에 남기지 않는다.
// - login: QR 을 스캔한 쪽은 세션을 받지 않는다. 로그인된 기기가 승인 버튼을 눌러야 하고, 세션은 pollSecret 을 가진 요청 기기만 받는다.
// - handoff: 로그인된 기기만 만들 수 있고(세션 + CSRF), 60초·1회용, 받은 쪽은 비persistent(12시간) 세션.
// - 상태 전환은 모두 조건부 UPDATE 한 번으로 한다(두 번 쓰기·경쟁 방지).
import { Hono } from 'hono';
import { setCookie } from 'hono/cookie';
import { z } from 'zod';
import type { AppDeps, Env } from '../env';
import { first, run, type Db } from '../lib/db';
import { AppError, conflict, notFound, tooMany } from '../lib/http';
import { audit } from '../lib/kv';
import { randomToken, sha256Hex } from '../security/crypto';
import {
  SESSION_COOKIE,
  clientKey,
  cookieOptions,
  createSession,
  isLocalRequest,
  sessionTtlSeconds,
  type AppContext,
  type AppVars,
} from '../security/session';

export const PAIR_LOGIN_TTL_S = 120;
export const PAIR_HANDOFF_TTL_S = 60;
/** QR 로그인 시작 제한: IP당 15분 10회(로그인 시도와 같은 표·방식) */
export const PAIR_START_LIMIT = 10;
const PAIR_CLAIM_LIMIT = 20;

type PairKind = 'login' | 'handoff';
type PairStatus = 'pending' | 'approved' | 'consumed' | 'denied' | 'expired';
interface PairRow {
  id: string;
  kind: PairKind;
  poll_secret_hash: string | null;
  claim_secret_hash: string | null;
  status: PairStatus;
  persistent: number;
  created_at: string;
  expires_at: string;
  requester_ua: string | null;
  approved_at: string | null;
}

const gone = (message = '이 요청은 만료되었거나 이미 사용되었습니다.') => new AppError(410, 'GONE', message);
const idSchema = z
  .string()
  .min(8)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);
const startInput = z.object({ remember: z.boolean().optional() });
const pollInput = z.object({ id: idSchema, pollSecret: z.string().min(16).max(128) });
const claimInput = z.object({ id: idSchema, secret: z.string().min(16).max(128) });

/** 같은 표(login_attempts)·같은 방식으로 센다. 키 앞에 용도를 붙여 비밀번호 로그인 횟수와 섞이지 않게 한다 */
async function rateLimited(c: AppContext, key: string, limit: number, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - 15 * 60_000).toISOString();
  await run(c.env.DB, `DELETE FROM login_attempts WHERE at < ?`, since);
  const n =
    (
      await first<{ n: number }>(
        c.env.DB,
        `SELECT COUNT(*) AS n FROM login_attempts WHERE client_key = ? AND at >= ?`,
        key,
        since,
      )
    )?.n ?? 0;
  if (n >= limit) return true;
  await run(c.env.DB, `INSERT INTO login_attempts (client_key, at) VALUES (?,?)`, key, now.toISOString());
  return false;
}

/** QR 에 넣을 주소의 origin: PUBLIC_BASE_URL, 없으면 요청 자신의 origin(allowedOrigins 와 같은 규칙) */
export function publicOrigin(env: Env, requestUrl: string): string {
  return env.PUBLIC_BASE_URL ? new URL(env.PUBLIC_BASE_URL).origin : new URL(requestUrl).origin;
}

/** UA 원문 대신 저장하는 기기 요약("Chrome · Windows"). 승인 화면에 보여 준다 */
export function uaSummary(ua: string | undefined | null): string {
  if (!ua) return '';
  if (/^RangWidget\//.test(ua)) return '랭 위젯 · Android'; // 홈 화면 위젯 앱(D-82)
  const browser = /KAKAOTALK/i.test(ua)
    ? 'KakaoTalk'
    : /SamsungBrowser/i.test(ua)
      ? 'Samsung Internet'
      : /Whale\//i.test(ua)
        ? 'Whale'
        : /Edg\//i.test(ua)
          ? 'Edge'
          : /Firefox\/|FxiOS/i.test(ua)
            ? 'Firefox'
            : /Chrome\/|CriOS/i.test(ua)
              ? 'Chrome'
              : /Safari\//i.test(ua)
                ? 'Safari'
                : '';
  const os = /iPhone/i.test(ua)
    ? 'iPhone'
    : /iPad/i.test(ua)
      ? 'iPad'
      : /Android/i.test(ua)
        ? 'Android'
        : /Windows/i.test(ua)
          ? 'Windows'
          : /Mac OS X|Macintosh/i.test(ua)
            ? 'macOS'
            : /CrOS/i.test(ua)
              ? 'ChromeOS'
              : /Linux/i.test(ua)
                ? 'Linux'
                : '';
  return [browser, os].filter(Boolean).join(' · ').slice(0, 60);
}

/** 만료 행 정리(시작 요청·6시간 정리 때). 끝난 요청은 남겨 둘 이유가 없다 */
export async function prunePairings(db: Db, now: Date): Promise<number> {
  return (await run(db, `DELETE FROM pairings WHERE expires_at < ?`, now.toISOString())).meta.changes;
}

/** 모든 기기 로그아웃: 아직 쓰이지 않은 연결 요청도 모두 막는다 */
export async function expireOpenPairings(db: Db): Promise<number> {
  return (await run(db, `UPDATE pairings SET status = 'expired' WHERE status IN ('pending','approved')`)).meta.changes;
}

async function loadPair(db: Db, id: string) {
  return first<PairRow>(db, `SELECT * FROM pairings WHERE id = ?`, id);
}

function issueSession(c: AppContext, s: { token: string; persistent: boolean }) {
  setCookie(c, SESSION_COOKIE, s.token, cookieOptions(c.req.url, sessionTtlSeconds(s.persistent)));
}

/** 로그인 전 경로: /api/auth/pair/start · poll · claim */
export function pairPublicRoutes(deps: AppDeps) {
  const app = new Hono<{ Bindings: Env; Variables: AppVars }>();

  app.post('/api/auth/pair/start', async (c) => {
    const now = deps.now();
    const key = await clientKey(c as AppContext);
    const demoLocal = c.env.APP_MODE === 'demo' && isLocalRequest(c.req.url);
    if (await rateLimited(c as AppContext, `pair:${key}`, demoLocal ? 200 : PAIR_START_LIMIT, now))
      throw tooMany('QR 로그인 요청이 너무 많습니다. 15분 후 다시 시도하세요.');
    const { remember } = startInput.parse(await c.req.json().catch(() => ({})));
    await prunePairings(c.env.DB, now);
    const id = randomToken(16);
    const pollSecret = randomToken(32);
    const expiresAt = new Date(now.getTime() + PAIR_LOGIN_TTL_S * 1000).toISOString();
    const device = uaSummary(c.req.header('user-agent'));
    await run(
      c.env.DB,
      `INSERT INTO pairings (id, kind, poll_secret_hash, status, persistent, created_at, expires_at, requester_ip_hash, requester_ua) VALUES (?, 'login', ?, 'pending', ?, ?, ?, ?, ?)`,
      id,
      await sha256Hex(pollSecret),
      remember ? 1 : 0,
      now.toISOString(),
      expiresAt,
      key,
      device,
    );
    await audit(c.env.DB, now, 'auth.pair_start', id, device);
    return c.json({
      ok: true,
      data: {
        id,
        pollSecret,
        url: `${publicOrigin(c.env, c.req.url)}/pair?c=${id}`,
        expiresAt,
        ttlSeconds: PAIR_LOGIN_TTL_S,
      },
    });
  });

  app.post('/api/auth/pair/poll', async (c) => {
    const now = deps.now();
    const { id, pollSecret } = pollInput.parse(await c.req.json());
    const row = await loadPair(c.env.DB, id);
    // 없는 요청과 비밀이 틀린 요청을 구별하지 않는다
    if (!row || row.kind !== 'login' || row.poll_secret_hash !== (await sha256Hex(pollSecret)))
      throw notFound('요청을 찾을 수 없습니다.');
    if ((row.status === 'pending' || row.status === 'approved') && row.expires_at <= now.toISOString()) {
      const n = (
        await run(
          c.env.DB,
          `UPDATE pairings SET status = 'expired' WHERE id = ? AND status IN ('pending','approved')`,
          id,
        )
      ).meta.changes;
      if (n) await audit(c.env.DB, now, 'auth.pair_expired', id);
      return c.json({ ok: true, data: { status: 'expired' } });
    }
    if (row.status === 'pending' || row.status === 'denied' || row.status === 'expired')
      return c.json({ ok: true, data: { status: row.status } });
    if (row.status === 'consumed') throw gone();
    // approved: 한 번만 consumed 로 바꾼 쪽이 세션을 받는다
    const won =
      (
        await run(
          c.env.DB,
          `UPDATE pairings SET status = 'consumed' WHERE id = ? AND status = 'approved' AND expires_at > ?`,
          id,
          now.toISOString(),
        )
      ).meta.changes === 1;
    if (!won) throw gone();
    const s = await createSession(c.env.DB, now, await clientKey(c as AppContext), row.persistent === 1);
    issueSession(c as AppContext, s);
    await audit(c.env.DB, now, 'auth.pair_login', id, s.persistent ? 'persistent' : '');
    return c.json({ ok: true, data: { status: 'approved', csrfToken: s.csrfToken } });
  });

  app.post('/api/auth/pair/claim', async (c) => {
    const now = deps.now();
    const key = await clientKey(c as AppContext);
    const demoLocal = c.env.APP_MODE === 'demo' && isLocalRequest(c.req.url);
    if (await rateLimited(c as AppContext, `claim:${key}`, demoLocal ? 200 : PAIR_CLAIM_LIMIT, now)) throw tooMany();
    const { id, secret } = claimInput.parse(await c.req.json());
    const won =
      (
        await run(
          c.env.DB,
          `UPDATE pairings SET status = 'consumed', approved_at = ? WHERE id = ? AND kind = 'handoff' AND status = 'pending' AND expires_at > ? AND claim_secret_hash = ?`,
          now.toISOString(),
          id,
          now.toISOString(),
          await sha256Hex(secret),
        )
      ).meta.changes === 1;
    if (!won) throw gone('이 QR은 만료되었거나 이미 사용되었습니다.');
    // 이어받기는 늘 비persistent(12시간): 휴대폰에 장기 세션을 남기려면 비밀번호로 로그인한다
    const s = await createSession(c.env.DB, now, key, false);
    issueSession(c as AppContext, s);
    await audit(c.env.DB, now, 'auth.pair_claim', id, uaSummary(c.req.header('user-agent')));
    return c.json({ ok: true, data: { csrfToken: s.csrfToken } });
  });

  return app;
}

/** 로그인 뒤 경로(세션 + 상태 변경은 CSRF): 승인 화면 조회·승인·거절·취소, 이어받기 QR 만들기. apiRoutes 의 requireSession 아래에 붙인다 */
export function pairSessionRoutes(app: Hono<{ Bindings: Env; Variables: AppVars }>, deps: AppDeps) {
  app.post('/api/pair/handoff', async (c) => {
    const now = deps.now();
    await prunePairings(c.env.DB, now);
    const id = randomToken(16);
    const secret = randomToken(24);
    const expiresAt = new Date(now.getTime() + PAIR_HANDOFF_TTL_S * 1000).toISOString();
    await run(
      c.env.DB,
      `INSERT INTO pairings (id, kind, claim_secret_hash, status, persistent, created_at, expires_at, requester_ip_hash, requester_ua) VALUES (?, 'handoff', ?, 'pending', 0, ?, ?, ?, ?)`,
      id,
      await sha256Hex(secret),
      now.toISOString(),
      expiresAt,
      await clientKey(c as AppContext),
      uaSummary(c.req.header('user-agent')),
    );
    await audit(c.env.DB, now, 'auth.pair_handoff', id);
    // 비밀은 프래그먼트(#)에: 서버 로그·Referer 에 남지 않는다
    return c.json({
      ok: true,
      data: {
        id,
        url: `${publicOrigin(c.env, c.req.url)}/pair/claim#${id}.${secret}`,
        expiresAt,
        ttlSeconds: PAIR_HANDOFF_TTL_S,
      },
    });
  });

  app.get('/api/pair/:id', async (c) => {
    const now = deps.now();
    const id = idSchema.parse(c.req.param('id'));
    const row = await loadPair(c.env.DB, id);
    if (!row) throw notFound('요청을 찾을 수 없습니다.');
    const left = Math.max(0, Math.round((new Date(row.expires_at).getTime() - now.getTime()) / 1000));
    const status: PairStatus =
      (row.status === 'pending' || row.status === 'approved') && left === 0 ? 'expired' : row.status;
    return c.json({
      ok: true,
      data: {
        id: row.id,
        kind: row.kind,
        status,
        device: row.requester_ua ?? '',
        requestedAt: row.created_at,
        expiresAt: row.expires_at,
        secondsLeft: left,
      },
    });
  });

  const decide = (action: 'approve' | 'deny') =>
    app.post(`/api/pair/:id/${action}`, async (c) => {
      const now = deps.now();
      const id = idSchema.parse(c.req.param('id'));
      const next = action === 'approve' ? 'approved' : 'denied';
      const n = (
        await run(
          c.env.DB,
          `UPDATE pairings SET status = ?, approved_at = ? WHERE id = ? AND kind = 'login' AND status = 'pending' AND expires_at > ?`,
          next,
          now.toISOString(),
          id,
          now.toISOString(),
        )
      ).meta.changes;
      if (n !== 1) {
        if (!(await loadPair(c.env.DB, id))) throw notFound('요청을 찾을 수 없습니다.');
        throw conflict('이 요청은 만료되었거나 이미 처리되었습니다.');
      }
      await audit(c.env.DB, now, action === 'approve' ? 'auth.pair_approve' : 'auth.pair_deny', id);
      return c.json({ ok: true, data: { status: next } });
    });
  decide('approve');
  decide('deny');

  app.post('/api/pair/:id/cancel', async (c) => {
    const now = deps.now();
    const id = idSchema.parse(c.req.param('id'));
    const n = (
      await run(
        c.env.DB,
        `UPDATE pairings SET status = 'expired' WHERE id = ? AND status IN ('pending','approved')`,
        id,
      )
    ).meta.changes;
    if (n) await audit(c.env.DB, now, 'auth.pair_cancel', id);
    return c.json({ ok: true, data: { cancelled: n === 1 } });
  });
}
