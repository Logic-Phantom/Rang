import { Hono } from 'hono';
import { logSafe } from './privacy/policy';
import { ZodError } from 'zod';
import { defaultDeps, type AppDeps, type Env } from './env';
import { AppError, errorBody } from './lib/http';
import { CryptoConfigError } from './security/crypto';
import { allowedOrigins, type AppContext, type AppVars } from './security/session';
import { authorize, mcpFetch } from './mcp/server';
import { apiRoutes } from './routes/api';
import { authRoutes } from './routes/auth';
import { pairPublicRoutes } from './routes/pair';

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Cache-Control': 'no-store',
};

export function createApp(deps: AppDeps = defaultDeps) {
  const app = new Hono<{ Bindings: Env; Variables: AppVars }>();

  // 없는 화면 파일은 404. 그냥 두면 앱 껍데기(HTML)가 "1년 저장" 표시로 나가, 배포 직후 연 기기가 검은 화면에 갇힌다(D-80)
  // 아래 공통 헤더(저장 금지)보다 앞에 둔다. 있는 파일은 _headers 의 저장 표시를 그대로 쓴다
  app.get('/assets/*', async (c) => {
    const res = await c.env.ASSETS?.fetch(c.req.raw);
    if (res && !(res.headers.get('content-type') ?? '').includes('text/html')) return res;
    return c.text('', 404, { 'cache-control': 'no-store' });
  });

  app.use('*', async (c, next) => {
    await next();
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
      if (!c.res.headers.has(k) || k === 'Cache-Control') c.res.headers.set(k, v);
    }
  });

  // CORS: 자기 origin 만. 다른 origin 의 사전 요청은 거절한다.
  app.options('/api/*', (c) => {
    const origin = c.req.header('origin');
    if (origin && allowedOrigins(c.env, c.req.url).includes(origin)) return c.body(null, 204);
    return c.body(null, 403);
  });

  app.get('/api/health', (c) =>
    c.json({ ok: true, data: { mode: c.env.APP_MODE, ready: Boolean(c.env.DB) && Boolean(c.env.RANG_ENCRYPTION_KEY) && (Boolean(c.env.ADMIN_PASSWORD_HASH) || c.env.APP_MODE === 'demo') } }),
  );
  // 공유 대상(랭 4.0): 서비스 워커가 먼저 가로챈다. 워커가 없을 때만 여기로 온다 → 내용은 받지 않고 생활 화면으로
  app.post('/share-target', (c) => c.redirect('/life', 303));
  // MCP(D-63): 세션이 아니라 OAuth 토큰으로 들어온다. 승인 화면(/authorize)만 로그인 세션을 쓴다
  app.on(['GET', 'POST'], '/authorize', (c) => authorize(c as AppContext, deps));
  for (const path of ['/mcp', '/oauth/*', '/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource/*']) app.all(path, (c) => mcpFetch(c as AppContext, deps));
  app.route('/', authRoutes(deps));
  app.route('/', pairPublicRoutes(deps));
  app.route('/', apiRoutes(deps));

  app.notFound((c) => c.json({ ok: false, error: { code: 'NOT_FOUND', message: '없는 API 경로입니다.' } }, 404));

  app.onError((err, c) => {
    if (err instanceof AppError) return c.json(errorBody(err), err.status as 400);
    if (err instanceof ZodError) {
      return c.json(errorBody(new AppError(400, 'BAD_REQUEST', '입력값이 올바르지 않습니다.', err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })))), 400);
    }
    if (err instanceof CryptoConfigError) {
      console.error('crypto_config_error', logSafe(err.message));
      return c.json(errorBody(new AppError(503, 'CRYPTO_CONFIG', err.message)), 503);
    }
    console.error('unhandled_error', logSafe(err?.message ?? String(err)));
    return c.json(errorBody(new AppError(500, 'INTERNAL', '서버 오류가 발생했습니다.')), 500);
  });

  return app;
}
