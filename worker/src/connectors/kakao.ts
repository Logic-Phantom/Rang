// 카카오 "나에게 보내기" — 랭 전용 카카오 앱과 토큰을 쓴다(HQ 토큰과 섞지 않음).
// 토큰은 AES-GCM 암호문으로 settings 테이블에 둔다. 남에게 보내기는 A4(차단)라 구현하지 않는다.
import type { AppDeps, Env } from '../env';
import { getSetting, putSetting } from '../lib/kv';
import { decryptSecret, encryptSecret, randomToken } from '../security/crypto';
import { redact } from '../security/redact';

const TOKEN_KEY = 'kakao.tokens';
const STATE_KEY = 'kakao.oauth_state';

interface Tokens {
  access: string;
  accessExp: string;
  refresh: string;
  refreshExp: string;
}

const ring = (env: Env) => ({ current: env.RANG_ENCRYPTION_KEY, previous: env.RANG_ENCRYPTION_KEY_PREVIOUS });
const redirectUri = (env: Env) => `${env.PUBLIC_BASE_URL ?? ''}/api/kakao/callback`;

export async function kakaoAuthorizeUrl(env: Env, deps: AppDeps): Promise<string> {
  if (!env.KAKAO_REST_API_KEY || !env.PUBLIC_BASE_URL) throw new Error('KAKAO_REST_API_KEY·PUBLIC_BASE_URL이 필요합니다.');
  const state = randomToken(18);
  await putSetting(env.DB, STATE_KEY, { state, exp: deps.now().getTime() + 10 * 60_000 }, deps.now());
  const q = new URLSearchParams({ client_id: env.KAKAO_REST_API_KEY, redirect_uri: redirectUri(env), response_type: 'code', scope: 'talk_message', state });
  return `https://kauth.kakao.com/oauth/authorize?${q}`;
}

async function tokenRequest(env: Env, deps: AppDeps, body: Record<string, string>) {
  const form = new URLSearchParams({ client_id: env.KAKAO_REST_API_KEY ?? '', ...body });
  if (env.KAKAO_CLIENT_SECRET) form.set('client_secret', env.KAKAO_CLIENT_SECRET);
  const res = await deps.fetch('https://kauth.kakao.com/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' }, body: form.toString() });
  if (!res.ok) throw new Error(`카카오 토큰 요청 실패(HTTP ${res.status})`);
  return (await res.json()) as { access_token: string; expires_in: number; refresh_token?: string; refresh_token_expires_in?: number };
}

async function saveTokens(env: Env, deps: AppDeps, t: Tokens) {
  await putSetting(env.DB, TOKEN_KEY, await encryptSecret(ring(env), JSON.stringify(t)), deps.now());
}

export async function kakaoCallback(env: Env, deps: AppDeps, code: string, state: string): Promise<void> {
  const saved = await getSetting<{ state: string; exp: number } | null>(env.DB, STATE_KEY, null);
  if (!saved || saved.state !== state || saved.exp < deps.now().getTime()) throw new Error('카카오 연결 요청이 만료됐습니다. 다시 시도하세요.');
  // 1회용: 맞은 state 는 토큰 교환 전에 바로 지운다(재사용·재전송 방지)
  await putSetting(env.DB, STATE_KEY, null, deps.now());
  const r = await tokenRequest(env, deps, { grant_type: 'authorization_code', redirect_uri: redirectUri(env), code });
  const now = deps.now().getTime();
  await saveTokens(env, deps, {
    access: r.access_token,
    accessExp: new Date(now + r.expires_in * 1000).toISOString(),
    refresh: r.refresh_token ?? '',
    refreshExp: new Date(now + (r.refresh_token_expires_in ?? 0) * 1000).toISOString(),
  });
}

export async function kakaoConnected(env: Env): Promise<{ connected: boolean; refreshExp: string | null }> {
  const enc = await getSetting<string | null>(env.DB, TOKEN_KEY, null);
  if (!enc || !env.RANG_ENCRYPTION_KEY) return { connected: false, refreshExp: null };
  try {
    const t = JSON.parse(await decryptSecret(ring(env), enc)) as Tokens;
    return { connected: true, refreshExp: t.refreshExp };
  } catch {
    return { connected: false, refreshExp: null };
  }
}

/** 나에게 보내기. 연결 안 됐으면 false(웹 푸시만 간다). */
export async function sendKakaoToMe(env: Env, deps: AppDeps, text: string, url: string | null): Promise<boolean> {
  if (env.APP_MODE === 'demo') return false;
  const enc = await getSetting<string | null>(env.DB, TOKEN_KEY, null);
  if (!enc || !env.KAKAO_REST_API_KEY) return false;
  try {
    let t = JSON.parse(await decryptSecret(ring(env), enc)) as Tokens;
    if (new Date(t.accessExp).getTime() - deps.now().getTime() < 5 * 60_000) {
      const r = await tokenRequest(env, deps, { grant_type: 'refresh_token', refresh_token: t.refresh });
      const now = deps.now().getTime();
      t = {
        access: r.access_token,
        accessExp: new Date(now + r.expires_in * 1000).toISOString(),
        // 갱신 응답의 refresh_token 은 만료 1개월 미만일 때만 온다 → 있을 때만 교체
        refresh: r.refresh_token ?? t.refresh,
        refreshExp: r.refresh_token ? new Date(now + (r.refresh_token_expires_in ?? 0) * 1000).toISOString() : t.refreshExp,
      };
      await saveTokens(env, deps, t);
    }
    const link = url ?? env.PUBLIC_BASE_URL ?? '';
    const template = { object_type: 'text', text: `랭: ${text}`.slice(0, 200), link: { web_url: link, mobile_web_url: link }, button_title: '랭 열기' };
    const res = await deps.fetch('https://kapi.kakao.com/v2/api/talk/memo/default/send', {
      method: 'POST',
      headers: { authorization: `Bearer ${t.access}`, 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' },
      body: new URLSearchParams({ template_object: JSON.stringify(template) }).toString(),
    });
    return res.ok;
  } catch (err) {
    console.error('kakao_send_failed', redact((err as Error).message));
    return false;
  }
}
