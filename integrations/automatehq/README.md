# AutoMateHQ 연동안 (2026-12-15 병합·적용됨)

> 규칙: AutoMateHQ의 기존 동작은 바꾸지 않는다. 아래 코드는 **새 브랜치에서 파일 추가 + 라우트 한 줄 등록**만 하고, 사용자 승인 후 병합한다.

## 목적
랭이 "HQ 괜찮아?", "어제 릴스 올라갔어?"에 답하도록 **읽기 전용 스냅샷** 하나를 연다. 쓰기·재실행 경로는 열지 않는다.

## 접근 방식
- 공개 URL이 아니라 **Service Binding**으로만 호출한다(랭 `wrangler.jsonc`의 `services` 주석 해제: `{ "binding": "HQ", "service": "automatehq" }`).
- 그래도 이중 잠금으로 헤더 `x-rang-link`에 공유 비밀 `RANG_LINK_SECRET`(양쪽 Worker에 같은 값, `wrangler secret put`)을 싣고 HQ가 상수 시간 비교로 확인한다.
- 비밀이 없거나 틀리면 404(존재를 드러내지 않음).

## 추가할 파일: `worker/src/routes/rang.ts`
```ts
import { Hono } from 'hono';
import type { Env } from '../env';
import { all } from '../lib/db';
import { timingSafeEqual } from '../security/crypto';

/** 랭 전용 읽기 스냅샷. Service Binding 으로만 부른다. */
export function rangRoutes() {
  const app = new Hono<{ Bindings: Env & { RANG_LINK_SECRET?: string } }>();
  app.get('/api/v1/rang/snapshot', async (c) => {
    const secret = c.env.RANG_LINK_SECRET;
    const given = c.req.header('x-rang-link') ?? '';
    if (!secret || !timingSafeEqual(secret, given)) return c.notFound();

    const projects = await all(c.env.DB,
      `SELECT id, name, last_status AS status FROM projects ORDER BY id`);
    const openIncidents = await all(c.env.DB,
      `SELECT id, title, severity, first_seen_at AS since FROM incidents
        WHERE status IN ('open','acknowledged') ORDER BY last_seen_at DESC LIMIT 10`);
    const recentPublications = await all(c.env.DB,
      `SELECT id, platform AS channel, COALESCE(title,'') AS title, status,
              COALESCE(published_at, updated_at) AS at, platform_url AS href
         FROM publications ORDER BY updated_at DESC LIMIT 10`);

    return c.json({ ok: true, data: {
      generatedAt: new Date().toISOString(),
      projects: projects.map((p) => ({ ...p, href: `/projects/${p.id}` })),
      openIncidents, recentPublications,
      expiringTokens: [], // 토큰 만료 정보는 이름·날짜만. 값은 절대 넣지 않는다(2단계).
    }});
  });
  return app;
}
```
`app.ts`에서 `app.route('/', rangRoutes())` 한 줄을 **세션 미들웨어보다 앞에** 등록한다. 비밀 값·오류 원문·토큰은 응답에 넣지 않는다.

## 응답 규약 (랭 `worker/src/connectors/hq.ts`의 `HqSnapshot`)
```json
{ "ok": true, "data": {
  "generatedAt": "ISO",
  "projects": [{ "id": 1, "name": "…", "status": "NORMAL|FAILED|ATTENTION|UNKNOWN", "href": "/projects/1" }],
  "openIncidents": [{ "id": 3, "title": "…", "severity": "warning", "since": "ISO" }],
  "recentPublications": [{ "id": 101, "channel": "…", "title": "…", "status": "…", "at": "ISO", "href": "https://…" }],
  "expiringTokens": [{ "name": "…", "expiresAt": "ISO" }]
}}
```

## 테스트 (HQ 쪽에 추가)
- 헤더 없음/틀림 → 404
- 정상 → 위 스키마, 비밀 컬럼(`project_secrets`)이 응답에 없음
