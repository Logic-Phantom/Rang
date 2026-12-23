// 랭 MCP 서버(DECISIONS D-63): /mcp(읽기 도구와 확인 대기만 만드는 제안 도구) + OAuth 2.1 인가 서버. 둘 다 이 Worker 안에서 돈다.
// - 토큰 발급·검증·철회·PKCE 는 Cloudflare 공식 라이브러리(@cloudflare/workers-oauth-provider)가 한다. 직접 만들지 않는다.
// - 승인은 랭의 기존 관리자 로그인 세션으로만. 앱 등록 주소(DCR)는 열지 않고 CIMD 만 받는다(claude.ai·Claude Code 지원).
// 공식 문서(2026-12-22 확인): https://developers.cloudflare.com/agents/model-context-protocol/ , https://claude.com/docs/connectors/building/authentication
import { AuthorizationError, CimdFetchError, insufficientScope, OAuthAuthorizationServer, OAuthResourceServer, type ConsentDescription } from '@cloudflare/workers-oauth-provider';
import { createMcpHandler } from 'agents/mcp/server';
import { getCookie } from 'hono/cookie';
import type { McpConnectionDto, McpStatusDto } from '../../../shared/types';
import type { AppDeps, Env } from '../env';
import { tooMany } from '../lib/http';
import { audit } from '../lib/kv';
import { rateLimited } from '../routes/auth';
import { allowedOrigins, clientKey, loadSession, SESSION_COOKIE, type AppContext } from '../security/session';
import { allowedTools, createRangMcpServer, MCP_PROPOSE_TOOLS, MCP_READ_TOOLS, MCP_TOOL_LABEL, MCP_TOOL_NAMES, type McpToolName } from './tools';

export const MCP_SCOPE = 'rang:read';
/** 제안 도구를 고른 연결에만 준다. 이 권한이 없는 토큰에는 제안 도구가 보이지 않는다 */
export const MCP_PROPOSE_SCOPE = 'rang:propose';
const isPropose = (n: McpToolName) => (MCP_PROPOSE_TOOLS as readonly string[]).includes(n);
/** 랭은 사용자가 한 명이다 */
const USER = 'me';
export const ACCESS_TTL_S = 3600;
/** 30일 동안 쓰지 않으면 연결이 끝난다. 쓰면 그때부터 다시 30일 */
export const IDLE_TTL_S = 30 * 86400;
/** 토큰 주소 호출 제한: IP당 15분 */
const TOKEN_LIMIT = 60;

type Ctx = Parameters<OAuthAuthorizationServer<Env>['fetch']>[2];
interface Servers {
  as: OAuthAuthorizationServer<Env>;
  resourceMetadata: { resource: string; authorization_servers: string[] };
  url: string;
}

const cache = new Map<string, Servers>();
/** KV 와 공개 주소가 있어야 켜진다. 없으면 /mcp 는 404 이고 나머지는 그대로다 */
function servers(env: Env): Servers | null {
  if (!env.OAUTH_KV || !env.PUBLIC_BASE_URL) return null;
  const base = new URL(env.PUBLIC_BASE_URL).origin;
  let s = cache.get(base);
  if (!s) {
    const url = `${base}/mcp`;
    s = {
      url,
      resourceMetadata: { resource: url, authorization_servers: [base] },
      as: new OAuthAuthorizationServer<Env>({
        issuer: base,
        resources: [url],
        scopesSupported: [MCP_SCOPE, MCP_PROPOSE_SCOPE, 'offline_access'],
        clientIdMetadataDocumentEnabled: true,
        // 로그인 없이 부를 수 있는 토큰 주소가 KV 에 쓰지 않게 한다(무료 하루 1,000회)
        clientIdMetadataDocumentFallback: false,
        accessTokenTTL: ACCESS_TTL_S,
        refreshTokenTTL: IDLE_TTL_S,
        refreshTokenIdleTTL: IDLE_TTL_S,
      }),
    };
    cache.set(base, s);
  }
  return s;
}

function executionCtx(c: AppContext): Ctx {
  try {
    return c.executionCtx as unknown as Ctx;
  } catch {
    return { waitUntil() {}, passThroughOnException() {} } as unknown as Ctx; // 테스트처럼 실행 컨텍스트가 없을 때
  }
}

/** /mcp, /oauth/*, /.well-known/oauth-* */
export async function mcpFetch(c: AppContext, deps: AppDeps): Promise<Response> {
  const s = servers(c.env);
  if (!s) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: '랭 MCP 가 설정되지 않았습니다.' } }, 404);
  const path = new URL(c.req.url).pathname;
  if (path.startsWith('/oauth/') || path.startsWith('/.well-known/oauth-authorization-server')) {
    if (c.req.method === 'POST' && (await rateLimited(c, `mcp:${await clientKey(c)}`, TOKEN_LIMIT, deps.now()))) throw tooMany();
    return s.as.fetch(c.req.raw, c.env, executionCtx(c));
  }
  const host = new URL(s.url).hostname;
  // 연결마다 허용한 도구가 달라 서버도 그 연결의 목록으로 만든다
  const handler = (tools: unknown, scope: string[]) => createMcpHandler(() => createRangMcpServer(c.env, deps, allowedTools(tools).filter((n) => !isPropose(n) || scope.includes(MCP_PROPOSE_SCOPE))), { route: '/mcp', corsOptions: false, allowedHostnames: [host], allowedOriginHostnames: [host], onerror: (err) => console.error('mcp_handler_failed', err.name) });
  return new OAuthResourceServer<Env, { userId: string; tools?: string[] }>({
    resourceMetadata: s.resourceMetadata,
    requiredScopes: [MCP_SCOPE],
    validateToken: (env) => (resource, token) => s.as.validateToken(resource, token, env),
    handler: {
      fetch: async (request, env, ctx) => (ctx.auth.scope.includes(MCP_SCOPE) ? handler(ctx.props.tools, ctx.auth.scope)(request, env, ctx as never) : insufficientScope(ctx.auth, [MCP_SCOPE])),
    },
  }).fetch(c.req.raw, c.env, executionCtx(c));
}

// ---------------- 승인 화면 ----------------
const esc = (v: string) => v.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

// form-action 은 적지 않는다: 승인 뒤 앱 주소로 돌려보내는 이동까지 막힌다
const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'";
function page(body: string, status: number, headers = new Headers()): Response {
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Content-Security-Policy', PAGE_CSP);
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Cache-Control', 'no-store');
  return new Response(
    `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>랭 연결</title><style>
:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#000;color:#f4f4f4;font:16px/1.6 Pretendard,system-ui,sans-serif;word-break:keep-all;overflow-wrap:anywhere}
main{width:min(100%,480px);padding:24px}h1{font-size:22px;line-height:1.35;margin:0 0 16px}p,ul{margin:0 0 12px;color:#c8c8c8}ul{padding-left:20px}b{color:#f4f4f4}.box{border:1px solid #f4f4f4;padding:12px;color:#f4f4f4}
fieldset{border:0;margin:0 0 12px;padding:0}legend{padding:0;margin-bottom:4px;color:#f4f4f4}label{display:flex;gap:12px;align-items:center;min-height:44px;color:#c8c8c8}input[type=checkbox]{width:20px;height:20px;flex:none;accent-color:#f4f4f4}.row{display:flex;gap:8px;margin-top:20px}button{flex:1;min-height:48px;border:1px solid #c8c8c8;background:#000;color:#f4f4f4;font:inherit;cursor:pointer}button[value=approve]{background:#f4f4f4;color:#000}button:focus-visible,a:focus-visible,input:focus-visible{outline:2px solid #f4f4f4;outline-offset:3px}a{color:#f4f4f4}
</style></head><body><main>${body}</main></body></html>`,
    { status, headers },
  );
}

const boxes = (names: readonly McpToolName[]) => names.map((n) => `<label><input type="checkbox" name="tool" value="${n}">${MCP_TOOL_LABEL[n]}</label>`).join('');
function consentBody(d: ConsentDescription, handle: string): string {
  return `<h1>${esc(d.clientName)}에 랭을 연결할까요?</h1>
<p>${d.clientDomain ? `만든 곳: <b>${esc(d.clientDomain)}</b>` : '스스로 등록한 앱이라 이름을 확인할 수 없습니다.'}<br>연결 정보를 받을 곳: <b>${esc(d.redirectHost)}</b></p>
${d.redirectIsLoopback ? '<p class="box">이 컴퓨터에서 실행 중인 앱으로 연결됩니다. 방금 직접 시작한 연결일 때만 허용하세요.</p>' : ''}
<form method="post" action="/authorize"><input type="hidden" name="handle" value="${esc(handle)}">
<fieldset><legend>보여 줄 것을 고르세요</legend>${boxes(MCP_READ_TOOLS)}</fieldset>
<fieldset><legend>제안을 받을 것을 고르세요</legend>${boxes(MCP_PROPOSE_TOOLS)}</fieldset>
<p>제안은 확인 대기로만 들어옵니다. 랭에서 직접 확인하기 전에는 저장이 확정되거나 알림이 예약되지 않습니다. 앱이 기존 자료를 바꾸거나 지울 수는 없습니다.</p>
<p>고른 자료는 이 앱을 만든 회사로 전송됩니다. 설정에서 언제든 끊을 수 있고, 고른 것을 바꾸려면 끊고 다시 연결하세요.</p>
<div class="row"><button name="decision" value="deny">거절</button><button name="decision" value="approve">허용</button></div></form>`;
}
const problem = (text: string, status = 400) => page(`<h1>연결하지 못했습니다</h1><p>${esc(text)}</p><p><a href="/">랭으로 가기</a></p>`, status);

/** GET: 동의 화면, POST: 허용·거절. 로그인하지 않았으면 기존 로그인 화면을 거쳐 돌아온다 */
export async function authorize(c: AppContext, deps: AppDeps): Promise<Response> {
  const s = servers(c.env);
  if (!s) return problem('랭 MCP 가 설정되지 않았습니다.', 404);
  const now = deps.now();
  const url = new URL(c.req.url);
  const session = await loadSession(c.env.DB, getCookie(c, SESSION_COOKIE), now);
  const post = c.req.method === 'POST';
  if (!session) {
    if (post) return problem('로그인이 끝났습니다. 연결을 처음부터 다시 시작하세요.', 401);
    // 세션 쿠키가 SameSite=Strict 라 claude.ai 에서 바로 넘어오면 로그인돼 있어도 빠진다. 로그인 화면이 세션을 확인하고 바로 돌려보낸다
    return c.redirect(`/login?next=${encodeURIComponent(`/authorize${url.search}`)}`, 302);
  }
  const oauth = s.as.getOAuthApi(c.env);
  try {
    if (!post) {
      const request = await oauth.parseAuthRequest(c.req.raw);
      const details = await oauth.describeConsent(request);
      const consent = await oauth.beginConsent(request);
      return page(consentBody(details, consent.handle), 200, consent.headers);
    }
    const origin = c.req.header('origin');
    if (!origin || !allowedOrigins(c.env, c.req.url).includes(origin)) return problem('다른 사이트에서 온 요청입니다.', 403);
    const form = await c.req.raw.clone().formData();
    const handle = String(form.get('handle') ?? '');
    if (form.get('decision') !== 'approve') {
      const denied = await oauth.denyConsent(c.req.raw, handle);
      await audit(c.env.DB, now, 'mcp.deny', null);
      return new Response(null, { status: 302, headers: denied.headers });
    }
    const picked = form.getAll('tool').map(String);
    const tools = MCP_TOOL_NAMES.filter((n) => picked.includes(n));
    // 승인 요청을 쓰기 전에 막아, 뒤로 가서 고르고 다시 허용할 수 있게 한다
    if (tools.length === 0) return problem('하나 이상 골라야 합니다. 뒤로 가서 고른 뒤 다시 허용하세요.');
    const approved = await oauth.approveConsent(c.req.raw, handle, { scope: [MCP_SCOPE, ...(tools.some(isPropose) ? [MCP_PROPOSE_SCOPE] : []), 'offline_access'] });
    const d = await oauth.describeConsent(approved.request);
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request,
      userId: USER,
      metadata: { name: d.clientName.slice(0, 80), domain: d.clientDomain ?? null, tools },
      scope: approved.request.scope,
      props: { userId: USER, tools },
    });
    await audit(c.env.DB, now, 'mcp.connect', d.clientDomain ?? d.clientName.slice(0, 80));
    approved.headers.set('Location', redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (err) {
    if (err instanceof AuthorizationError) return err.redirectTo ? c.redirect(err.redirectTo, 302) : problem('연결 요청이 만료됐거나 올바르지 않습니다. 처음부터 다시 시작하세요.');
    if (err instanceof CimdFetchError) return problem('연결하려는 앱의 정보를 확인하지 못했습니다.');
    throw err;
  }
}

/** OAuth 도우미(연결 목록·철회). 꺼져 있으면 null */
export const mcpOAuth = (env: Env) => servers(env)?.as.getOAuthApi(env) ?? null;

// ---------------- 설정 화면 ----------------
export async function mcpStatus(env: Env): Promise<McpStatusDto> {
  const s = servers(env);
  if (!s) return { enabled: false, url: null, connections: [] };
  const { items } = await s.as.getOAuthApi(env).listUserGrants(USER);
  const connections = items.map((g): McpConnectionDto => {
    const m = (g.metadata ?? {}) as { name?: string; domain?: string | null; tools?: string[] };
    return { id: g.id, name: m.name ?? '이름 없음', domain: m.domain ?? null, tools: allowedTools(m.tools).map((n) => MCP_TOOL_LABEL[n]), createdAt: new Date(g.createdAt * 1000).toISOString(), expiresAt: g.expiresAt ? new Date(g.expiresAt * 1000).toISOString() : null };
  });
  return { enabled: true, url: s.url, connections: connections.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
}

/** 연결 끊기: 그 연결의 갱신 토큰과 접근 토큰을 모두 지운다 */
export async function mcpDisconnect(env: Env, deps: AppDeps, id: string): Promise<void> {
  const s = servers(env);
  if (!s) return;
  await s.as.getOAuthApi(env).revokeGrant(id, USER);
  await audit(env.DB, deps.now(), 'mcp.disconnect', null);
}
