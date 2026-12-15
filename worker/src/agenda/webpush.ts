// 웹 푸시(VAPID). 페이로드 암호화(aes128gcm)를 생략하고 "내용 없는 푸시"만 보낸다.
// 서비스 워커가 깨어나 /api/push/pending 으로 내용을 가져간다 → 푸시 서버(구글·애플)는 알림 내용을 보지 못한다.
import type { AppDeps, Env } from '../env';
import { all, run } from '../lib/db';
import { base64Url } from '../security/crypto';

const enc = new TextEncoder();
const b64u = (s: string) => base64Url(enc.encode(s));

async function vapidJwt(env: Env, audience: string, now: Date): Promise<string> {
  const jwk = JSON.parse(env.VAPID_PRIVATE_KEY ?? '{}') as JsonWebKey;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const header = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = b64u(JSON.stringify({ aud: audience, exp: Math.floor(now.getTime() / 1000) + 12 * 3600, sub: env.PUBLIC_BASE_URL ?? 'https://rang.invalid' }));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${header}.${payload}`)));
  return `${header}.${payload}.${base64Url(sig)}`;
}

/** 등록된 모든 기기로 내용 없는 푸시를 보낸다. 410/404 구독은 지운다. 보낸 기기 수를 돌려준다. */
export async function sendPushAll(env: Env, deps: AppDeps): Promise<number> {
  if (!env.VAPID_PRIVATE_KEY || !env.VAPID_PUBLIC_KEY) return 0;
  const subs = await all<{ endpoint: string }>(env.DB, `SELECT endpoint FROM push_subscriptions`);
  let sent = 0;
  for (const s of subs.slice(0, 10)) {
    try {
      const aud = new URL(s.endpoint).origin;
      const jwt = await vapidJwt(env, aud, deps.now());
      const res = await deps.fetch(s.endpoint, {
        method: 'POST',
        headers: { authorization: `vapid t=${jwt}, k=${env.VAPID_PUBLIC_KEY}`, ttl: '86400', urgency: 'high', 'content-length': '0' },
      });
      if (res.status === 404 || res.status === 410) await run(env.DB, `DELETE FROM push_subscriptions WHERE endpoint = ?`, s.endpoint);
      else if (res.ok) sent++;
    } catch {
      /* 한 기기 실패가 나머지를 막지 않게 */
    }
  }
  return sent;
}
