// 통합 테스트 하네스: 실제 Hono 앱 + Node SQLite D1 + 가짜 fetch/AI. 외부 호출은 처리기가 없으면 실패시킨다.
import { createApp } from '../../worker/src/app';
import type { AiLike, AppDeps, Env, FetchFn } from '../../worker/src/env';
import { bytesToBase64, hashPassword } from '../../worker/src/security/crypto';
import { TestD1 } from './d1';

export const TEST_PASSWORD = 'correct horse battery staple';
export const BASE = 'https://rang.example.test';

export interface MockCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

export function mockFetch(handler: (call: MockCall) => Response | Promise<Response>) {
  const calls: MockCall[] = [];
  const fn: FetchFn = async (input, init) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const call = { url: input, method: init?.method ?? 'GET', headers, body: typeof init?.body === 'string' ? init.body : '' };
    calls.push(call);
    return handler(call);
  };
  return { fn, calls };
}

export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** 녹화된 응답을 순서대로 돌려주는 가짜 Workers AI. 받은 요청 본문을 모두 기록한다. */
export function fakeAi(responses: unknown[]) {
  const requests: { model: string; body: string }[] = [];
  const ai: AiLike = {
    async run(model, input) {
      requests.push({ model, body: JSON.stringify(input) });
      const next = responses.shift();
      if (next === undefined) throw new Error('녹화된 AI 응답이 더 없습니다');
      return next;
    },
  };
  return { ai, requests };
}

let cachedHash: string | null = null;

export async function createHarness(opts: { now?: Date; fetch?: FetchFn; env?: Partial<Env>; /** 이 번호까지만 마이그레이션(업그레이드 시험) */ upTo?: number } = {}) {
  const db = new TestD1(opts.upTo);
  const key = new Uint8Array(32);
  crypto.getRandomValues(key);
  cachedHash ??= await hashPassword(TEST_PASSWORD);
  const clock = { now: opts.now ?? new Date('2026-12-15T00:00:00Z') }; // KST 09:00
  const env: Env = {
    DB: db,
    APP_MODE: 'live',
    PUBLIC_BASE_URL: BASE,
    ALLOWED_ORIGINS: '',
    ADMIN_PASSWORD_HASH: cachedHash,
    RANG_ENCRYPTION_KEY: bytesToBase64(key),
    ...opts.env,
  };
  const fetchMock = mockFetch(() => {
    throw new Error('예상하지 못한 외부 호출');
  });
  const deps: AppDeps = { fetch: opts.fetch ?? fetchMock.fn, now: () => clock.now };
  const app = createApp(deps);

  let cookie = '';
  let csrf = '';
  const request = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(
      `${BASE}${path}`,
      {
        method,
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
          ...(csrf && method !== 'GET' ? { 'X-CSRF-Token': csrf } : {}),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      env,
    );
  const login = async (password = TEST_PASSWORD) => {
    const res = await request('POST', '/api/auth/login', { password, remember: true });
    const set = res.headers.get('set-cookie') ?? '';
    cookie = set.split(';')[0] ?? '';
    if (res.ok) csrf = ((await res.json()) as { data: { csrfToken: string } }).data.csrfToken;
    return res;
  };
  /** SSE 응답을 이벤트 배열로 */
  const chat = async (text: string, { userAgent, ...extra }: { voice?: boolean; userAgent?: string } = {}) => {
    const res = await request('POST', '/api/chat', { text, ...extra }, userAgent ? { 'User-Agent': userAgent } : {});
    const raw = await res.text();
    return raw
      .split('\n\n')
      .map((b) => b.split('\n').find((l) => l.startsWith('data:'))?.slice(5).trim())
      .filter((d): d is string => Boolean(d))
      .map((d) => JSON.parse(d) as { type: string; [k: string]: unknown });
  };
  return { db, env, deps, clock, app, request, login, chat, fetchCalls: fetchMock.calls, setCsrf: (v: string) => (csrf = v) };
}

export const answerText = (events: { type: string; text?: unknown }[]) =>
  events
    .filter((e) => e.type === 'delta')
    .map((e) => String(e.text))
    .join('');
