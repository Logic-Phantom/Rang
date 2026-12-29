# 랭(Rang) 인수인계 문서

> 이 문서 하나만 읽고도 다른 사람(또는 다른 세션의 Claude)이 이어서 작업할 수 있게 쓴다.
> **랭 6.0 작업(2026-12-18, 브랜치 `feat/rang-6.0`, 운영 배포 `e060cb8f`)은 [RANG6_PROGRESS](RANG6_PROGRESS.md) 를 먼저 읽는다.** 구조는 [ARCHITECTURE](ARCHITECTURE.md) “Rang 4.1~6.0 흐름”, 운영 반영은 [RANG6_OPS_CHECK](RANG6_OPS_CHECK.md). 아래 본문은 4.0 까지의 기준이다.
> 로컬 확인: `npm run dev:demo` → 비밀번호 demo. 검사: `npm test`, `npm run check:layout`, `npm run check:screens`(데모가 떠 있어야 함).
> 마지막 갱신: 2026-12-18. 비밀값은 **이름만** 적는다. 값은 Cloudflare·GitHub에만 있다.

---

## 1. 한 줄 정의

"당신을 아는 비서." 아침 브리핑·고정비·시세·청약·HQ 상태를 묻고, 리마인더를 맡기고, 위험한 일은 승인 카드로 확인받는 **개인용 AI 비서 PWA**다. 흑백 크롬 두상이 화면의 얼굴 역할을 한다. 목표 비용은 **월 0원**(무료 등급만).

- 운영 주소: https://rang.dlacoaud96.workers.dev
- 저장소: https://github.com/Logic-Phantom/Rang (공개 저장소, 개인 데이터 커밋 금지)
- 사용자 1명(관리자 비밀번호 로그인). 다중 사용자 없음.

## 2. 전체 그림

```
┌──────────── 브라우저(PWA) ────────────┐        ┌──────────── Cloudflare Worker "rang" ─────────────┐
│ React 19 + Vite 8 (라우터·Tailwind 없음) │  HTTPS │ Hono 4  /api/*  (run_worker_first)                 │
│  ├ FaceStage → FaceEngine(three.js)    │ ─────► │  ├ routes/auth.ts   로그인·세션·로그아웃          │
│  ├ Console / Tasks / Memory / Settings │  SSE   │  ├ routes/api.ts    대화·판독값·작업·기억·설정    │
│  ├ chat/useChat (SSE → 메시지·얼굴상태) │ ◄───── │  ├ agent/loop.ts    규칙 → Gemini → Workers AI    │
│  ├ voice (웨이크워드·STT·TTS)           │        │  ├ connectors/*     MorningBrief·HQ·시세·카카오   │
│  └ public/sw.js (셸 캐시·빈 푸시)       │        │  └ 정적 자산 dist/client (SPA fallback)          │
└────────────────────────────────────────┘        │ D1 "rang"   세션·기억·작업·대화·보유종목·사용량  │
                                                  │ DO "Agenda" 알람 1개(리마인더·정리)             │
                                                  │ AI binding  Workers AI                         │
                                                  │ Service Binding HQ → Worker "automatehq"        │
                                                  └──────────────────────────────────────────────────┘
   외부: GitHub API(MorningBrief 읽기·워크플로 재실행) · Gemini API · Yahoo 시세 · 카카오 API · Web Push
```

같은 Worker가 정적 화면과 API를 함께 낸다. `/api/*`만 Worker 코드가 먼저 받고, 나머지는 `dist/client`의 정적 파일(없으면 SPA `index.html`)이다.

## 3. 저장소 지도

```
src/                      프론트엔드
  main.tsx                진입점(서비스 워커 등록)
  copy.ts                 화면 문구 전부(한국어, 이모지 금지 — design.test.ts가 검사)
  app/
    App.tsx               라우팅(직접 구현 router.ts), 세션 확인, 오프라인 화면
    TopBar.tsx            RANG 워드마크·내비·ECO/DEMO 태그·상태·KST 시계·휴대폰 메뉴
    Login.tsx             로그인(두상 + 밑줄 입력 + 90일 유지)
    Console.tsx           메인: 인사·두상·판독값 5칸·대화 패널(휴대폰은 시트)
    TasksPage.tsx         작업함(승인 대기·진행 중·완료, 펼치면 타임라인)
    MemoryPage.tsx        기억(종류별 탭, 고정·수정·삭제)
    SettingsPage.tsx      말투·음성·두상·알림(웹 푸시·카카오 연결 상태)·보유 종목·계정·만든 사람들
    PageHead.tsx          하위 페이지 머리(제목 + 작은 살아 있는 두상 아이콘)
    FaceStage.tsx         FaceEngine을 붙이는 컴포넌트(stage/icon 두 가지)
  face/                   두상 엔진(아래 5장)
  live/draft.ts           "드래프트 레이어": 커서 에이전트가 글자를 긋는 연출
  chat/useChat.ts         /api/chat SSE 소비, 절약 모드 전역 상태(useSavingMode)
  chat/Message.tsx        메시지·승인 카드·기억 카드·핸드오프 카드
  voice/                  웨이크워드("랭아"), STT(서버 /api/voice/stt), TTS(브라우저)
  pwa/push.ts             웹 푸시 구독(/api/push/key → subscribe)
  lib/                    api.ts(fetch + CSRF), router.ts(View Transition), time.ts(KST)
  styles/app.css          흑백 디자인 시스템 전부
worker/src/               백엔드(Cloudflare Worker)
  index.ts                fetch 핸들러 + Durable Object 클래스 export
  app.ts                  Hono 앱 조립(보안 헤더·CORS·/api/health)
  env.ts                  Env 타입(바인딩·vars·비밀 이름)
  routes/auth.ts          로그인 시도 제한, 세션 쿠키, CSRF 토큰
  routes/api.ts           나머지 API 전부(목록은 6장)
  agent/                  에이전트(아래 7장)
  agenda/Agenda.ts        Durable Object: 리마인더 발사·대화 정리
  agenda/webpush.ts       VAPID 서명, 페이로드 없는 푸시
  connectors/             morningbrief.ts · hq.ts · quotes.ts · kakao.ts · demoData.ts
  security/               session.ts(PBKDF2·쿠키) · crypto.ts(AES-GCM) · redact.ts(로그 가림)
  migrations/0001_init.sql D1 스키마
shared/                   프론트·워커 공용 타입
tests/                    unit · agent(한국어 발화 회귀) · integration(D1 하니스)
scripts/                  개발 서버·스크린샷·검사·키 생성·아이콘(9장)
integrations/             MorningBrief·AutoMateHQ에 추가한 코드의 명세(둘 다 병합·적용됨)
public/                   models/(머리 GLB), fonts/, icons/, favicon.*, sw.js, manifest, _headers
docs/                     이 문서, ARCHITECTURE, DECISIONS, SETUP, PRIVACY, DESIGN_CHECK, REDESIGN, shots/
```

## 4. 동작 원리 — 요청 흐름

### 4-1. 로그인과 세션
1. `POST /api/auth/login` {password, remember} → `ADMIN_PASSWORD_HASH`(PBKDF2)와 비교. 15분에 5회 넘게 틀리면 429.
2. 성공하면 `rang_session` 쿠키(HttpOnly·Secure·**SameSite=Strict**). "90일 유지"면 90일 sliding, 아니면 12시간.
3. 응답의 `csrfToken`을 프론트가 들고 있다가 GET이 아닌 요청에 `X-CSRF-Token`으로 붙인다. Origin이 다르면 403.
4. `/api/*`는 미들웨어가 세션을 검사한다. 예외: 로그인·세션 확인·로그아웃·`/api/health`·`/api/kakao/callback`.
   - 카카오 콜백 예외 이유: 카카오에서 돌아오는 교차 사이트 이동에는 Strict 쿠키가 실리지 않는다. 대신 **로그인한 사용자만 만들 수 있는 10분·1회용 state**로 검증한다.

### 4-2. 대화 (`POST /api/chat`, SSE)
`agent/loop.ts`가 아래 순서로 처리한다.
1. **예산 확인**: KST 하루 기준 뉴런·Gemini 사용량(D1 `usage_daily`). 80%를 넘으면 **절약 모드**(LLM 없이 규칙·템플릿 답, 화면 상단 `ECO` 태그).
2. **A4 차단**: 결제·비밀번호/인증번호·남에게 메시지 같은 요청은 규칙이 먼저 거절하고 얼굴을 `alert`로.
3. **규칙 파서**(`parser.ts`): "오늘 뭐 챙겨", "날씨", "고정비", "SOX", "청약", "N분 뒤에 ~ 알려줘", "기억해:" 등은 LLM 없이 바로 도구로 간다(0뉴런).
4. **일반 질문**(`isGeneralQuestion`)만 **Gemini**로 보낸다. 개인 데이터는 넣지 않는다.
5. 나머지는 **Workers AI 함수 호출**(최대 4스텝, 도구 16개).
6. **금고(vault)**: 도구 결과의 민감 값(금액·평단·수량)은 `{{v:key}}` 자리표시자로 바꿔 모델에 넣고, 답에서 되돌린다. 원문이 새면 `VAULT_LEAK`로 막는다.
7. **근거 검사**(`grounding.ts`): 답의 숫자·URL이 도구 결과에 없으면 "확인 필요"로 바꾼다.
8. SSE 이벤트: `state`(얼굴 상태) · `delta`(글자) · `sources`(근거 칩) · `approval` · `memory_confirm` · `handoff` · `budget` · `done`(provider: rules/gemini/workers-ai).

### 4-3. 위험 등급과 승인 (`agent/policy.ts`)
| 등급 | 뜻 | 처리 |
|---|---|---|
| A0 | 읽기 | 바로 |
| A1 | 나에게만 영향(리마인더·초안) | 바로 |
| A2 | 등록된 자동화 재실행 | 승인 카드(설정의 허용 목록에 넣으면 자동. AI 가 고른 것은 허용이어도 카드, D-85) |
| A3 | 외부 변경(일정 등록) | 항상 승인 |
| A4 | 결제·비밀번호·인증번호·내 명의 메시지 | **항상 차단**(설정으로도 못 엶) |

승인 카드는 작업함의 "WAITING FOR YOU"에 쌓이고 `POST /api/tasks/:id/approve|reject`로 처리한다.

### 4-4. 리마인더와 알림
1. "1분 뒤에 ~ 알려줘" → `reminder` 도구가 `tasks`에 `planned` 작업을 만들고 Durable Object `Agenda`에 알람을 건다(`timeparse.ts`가 KST로 해석).
2. DO는 **알람 1개만** 유지한다: 가장 이른 리마인더 시각과 6시간 뒤 정리 시각 중 빠른 쪽. Cron은 쓰지 않는다(D-08).
3. 알람이 울리면 `fireDueReminders`가:
   - `notifications`에 기록 → **웹 푸시**(구독 기기 전부, 페이로드 없음. 서비스 워커가 `/api/push/pending`으로 내용을 가져와 표시)
   - **카카오 나에게 보내기**(문구는 `notify/kakaoText.ts`, D-74 + "랭 열기" 버튼)
   - 작업 상태: 하나라도 성공하면 `done`, 둘 다 실패하면 `failed`. 타임라인에 "알림 보냄(웹 푸시 N대, 카톡)".
4. 카카오 실패 원인은 `GET /api/kakao/status`의 `lastError`(카카오 code·msg)에 남는다.

### 4-5. 콘솔 판독값 (`GET /api/readouts`)
날씨·고정비·SOX·청약은 **MorningBrief 내보내기**에서, HQ는 **AutoMateHQ 스냅샷**에서 온다. 오늘(KST) 데이터가 아니면 값을 지어내지 않고 "확인 필요"를 보낸다.

## 5. 두상(Face) 엔진

- `src/face/FaceEngine.ts`: three.js 장면. `public/models/LeePerrySmith.glb`(머리 스캔, CC BY 3.0, 크레딧은 설정·README·`public/models/LICENSE.md`)를 불러온다.
- `chromeMaterial.ts`: MeshStandardMaterial + `onBeforeCompile`. 크롬 반사, 뒤통수·옆머리 **잉크 등고선**, 첫 방문 **펜 드로잉 인트로**, 위아래로 지나가는 **다시 그리기 띠**, 경보 시 균열.
- `studio.ts`: PMREM 스튜디오 환경광.
- `compositePass.ts`: 후처리 한 패스 — ACES 톤매핑 → 흑백 → 블룸 → 그레인·비네트 → ASCII 띠 → **픽셀 조립**(셀마다 임계값, 상태가 바뀌거나 잡아 돌릴 때 블록이 다시 맞춰짐).
- `states.ts`: idle·listening·thinking·working·speaking·alert. 파라미터를 지수 보간.
- `quality.ts`: high(60fps, MSAA) / medium(30fps) / low(정지). 처음 프레임 시간으로 자동 강등. 탭이 숨으면 멈춤, `prefers-reduced-motion`이면 정지 화면.
- **잡아 돌리기**: `grab/drag/release`. 좌우는 무제한, 위아래는 ±0.52rad. 놓으면 관성 → 1.6초 뒤 가장 가까운 정면으로 스프링 복귀. 휴대폰은 가로 드래그만 회전(세로는 스크롤).
- WebGL2가 없거나 실패하면 `public/face-still.webp` 정지 이미지.
- 디버그: URL에 `?debug=face`(성능 패널), `?nointro`, `?still`, `?tier=high|medium|low`, `?frame=x,y,scale`.
- 3D 코드는 `import()`로 지연 로드(첫 화면 JS 87KB gzip, 3D 청크 164KB gzip).

## 6. API 목록 (`worker/src/routes`)

| 메서드·경로 | 용도 |
|---|---|
| `GET /api/health` | `{mode, ready}` (인증 불필요) |
| `POST /api/auth/login` · `GET /api/auth/session` · `POST /api/auth/logout` · `POST /api/auth/logout-all` | 인증 |
| `POST /api/chat` | 대화(SSE) |
| `GET /api/readouts` | 콘솔 판독값 5칸 |
| `GET /api/tasks` · `POST /api/tasks/:id/approve|reject|cancel` | 작업함 |
| `GET/POST /api/memory` · `PATCH/DELETE /api/memory/:id` | 기억 |
| `PUT /api/settings` | 말투·호칭·음성·두상·A2 허용 목록 |
| `GET/POST /api/holdings` · `DELETE /api/holdings/:id` | 보유 종목(평단·수량은 암호화 저장) |
| `GET /api/push/key` · `POST /api/push/subscribe|unsubscribe` · `GET /api/push/pending` | 웹 푸시 |
| `POST /api/voice/stt` | 음성 → 글자(Workers AI) |
| `GET /api/kakao/status|connect|callback` | 카카오 연결 |
| `GET /api/memory/search?q=&category=&importance=&expired=1` · `GET /api/memory/duplicates` · `POST /api/memory/check` | 기억 2.0: 조사 붙은 말 검색·중복 묶음·저장 전 중복/충돌 확인. `POST /api/memory`는 `replaceId`(충돌 교체)와 중복 시 기존 것 반환 |
| `GET /api/plan?range=today|tomorrow|week` | 오늘의 실행 계획(규칙, AI 0회) |
| `GET /api/workflows/executions` · `GET .../:id` · `POST .../:id/retry` | 실행 추적. retry 는 A2 승인 카드만 만든다 |
| `GET /api/changes?unacked=1` · `POST /api/changes/:id/ack` · `POST /api/changes/ack-all` | 변화 이벤트 |
| `GET/PUT /api/notify/prefs` | 알림 분류·조용한 시간·임계값·청약 키워드 |
| `GET/POST /api/routines` · `PATCH/DELETE /api/routines/:id` · `GET /api/routines/runs` | 반복 루틴 |
| `GET /api/calendar/status|connect|callback|events` · `POST /api/calendar/disconnect` | Google 캘린더(콜백은 세션 예외, 1회용 state 로 검증) |
| (3.0) `GET /api/agent-tasks?filter=` · `GET /api/agent-tasks/:id` · `POST /api/agent-tasks/:id/pause|resume|cancel|retry|skip|advance|handoff` | 여러 단계 작업(작업함 AGENT TASKS) |
| (3.0) `GET /api/connectors` · `PUT /api/connectors/:id/actions/:action` · `PUT /api/connectors/:id/enabled` | 커넥터 허브·권한(mode null = 기본값으로 회수) |
| (3.0) `GET/POST /api/goals` · `PATCH/DELETE /api/goals/:id` · `POST /api/goals/:id/steps` · `PUT /api/goals/:id/steps/:step` | 목표 |
| (3.0) `GET /api/suggestions` · `POST /api/suggestions/:id/accept|dismiss|snooze` · `GET/PUT /api/proactive/prefs` · `GET/PUT /api/agent-tasks-notify` | 제안·설정 |
| (3.0) `GET /api/activity` · `GET /api/diagnostics` · `POST /api/diagnostics/run` · `GET /api/agent/overview` | 활동 기록·자기 진단·콘솔 요약 |

## 7. 에이전트 도구 41개 (`agent/tools/registry.ts`, `calendar.ts`, `rang2.ts`, `claude.ts`, `agent3.ts`)

기존: `briefing_today` · `weather` · `fixed_cost` · `market`(SOX·종목) · `cheongyak` · `holdings` · `hq_status` · `reminder` · `memory_propose` · `memory_recall` · `workflow_rerun`(A2, 이제 실행 추적) · `handoff` · `call_script` · `research`(안전 읽기로 교체) · `help`

Rang 2.0: `calendar_list` · `calendar_free`(A0) · `calendar_create` · `calendar_update` · `calendar_delete`(A3) · `daily_plan` · `workflow_status` · `changes_recent` · `routine_list`(A0) · `routine_create` · `routine_delete`(A1 + 확인 카드) · `routine_manage`(A1, 멈추기·다시 켜기·건너뛰기) · `research_compare`(A1, 여러 URL 비교)

그 뒤: `about_me`(A0) · `claude_ask`(A2) · `claude_browse`(A3) · `claude_result`(A0)

Rang 3.0(`agent3.ts`): `task_create`(A1) · `task_status`(A0) · `task_control`(A1, 멈춤·재개·취소·다시·건너뛰기·다음·나중에·직접 완료 — 승인은 하지 않음) · `goal_create`(A1) · `goal_list` · `suggestion_list` · `activity_query` · `system_check`(A0) · `web_handoff`(A1, 사용자에게 넘기는 웹 단계)

- 도구의 `plan()`은 `resolvedArgs`(카드에 보인 해석 값 그대로 실행)와 `refuse`(카드 없이 이유만)를 돌려줄 수 있다(DECISIONS D-18).
- LLM 에는 `toolsFor(text)`로 말에 맞는 묶음만 넘긴다(D-20).

- 재실행 대상은 `wrangler.jsonc`의 `RANG_WORKFLOWS`(운영: 자비스·고정비·칩플리·청약, 각 `daily.yml`). **MorningBrief는 일부러 뺐다** — 기본값으로 돌리면 그날 카톡 브리핑이 한 번 더 간다.
- 리마인더 문구 정리(`reminderMessage`): "우산 챙기라고" → "우산 챙기기", "약 먹으라고" → "약 먹기", "카톡 테스트라고" → "카톡 테스트"(명사 인용은 "라고"만 뗀다).

## 8. 데이터

### D1 테이블 (`worker/migrations/0001_init.sql`)
`sessions` · `login_attempts` · `memories` · `tasks` · `task_events`(task 삭제 시 CASCADE) · `conversation_turns`(원문 7일) · `conversation_days`(요약) · `holdings`(암호화) · `push_subscriptions` · `notifications` · `settings`(키-값: 카카오 토큰 암호문·OAuth state·마지막 오류·사용자 설정) · `usage_daily` · `audit_log`

`0002_rang2.sql`(열 추가·새 표만, 기존 데이터 변경 없음): `memories`에 `category`·`importance`·`expires_at`·`last_used_at`·`use_count` · `workflow_executions`(idempotency_key UNIQUE, 90일) · `change_snapshots` · `change_events`(지문 UNIQUE, 30일) · `routines` · `routine_runs`(회차 UNIQUE, 60일). 조사 읽기 수는 기존 `usage_daily.fetches` 열을 쓴다. settings 에 Google 토큰 암호문(`gcal.tokens`), 알림 설정, `plan.rules`, `agenda.last_housekeeping`.

### 외부 연동
| 대상 | 방식 | 비밀 |
|---|---|---|
| MorningBrief | GitHub Contents API로 `state` 브랜치 `rang/latest.json.enc` → AES-256-GCM 복호화(AAD `rang-export`). 5분 메모리 캐시 | `RANG_READ_TOKEN`, `RANG_SHARE_KEY` |
| AutoMateHQ | Service Binding `GET /api/v1/rang/snapshot` + 헤더 `x-rang-link`(틀리면 404) | `RANG_LINK_SECRET` |
| 워크플로 재실행 | GitHub `workflow_dispatch` | `RANG_DISPATCH_TOKEN` |
| 일반 질문 | Gemini(`gemini-flash-lite-latest`, 대체 `gemini-flash-latest`) | `GEMINI_API_KEY` |
| LLM 함수 호출 | Workers AI(`@cf/zai-org/glm-4.7-flash`, 대체 `@cf/google/gemma-4-26b-a4b-it`) | 바인딩 `AI` |
| 시세 | Yahoo chart(`.KS` → `.KQ`) | 없음 |
| 카카오 | 랭 전용 카카오 앱(ID 1695728) 나에게 보내기, 토큰은 AES-GCM으로 settings에 | `KAKAO_REST_API_KEY`, `KAKAO_CLIENT_SECRET` |
| 웹 푸시 | VAPID ES256, 공개키는 vars | `VAPID_PRIVATE_KEY` |
| 실행 추적 | GitHub Actions runs·jobs 읽기 | `RANG_DISPATCH_TOKEN`(같은 토큰, Actions 읽기 포함) |
| Google 캘린더 | OAuth PKCE, 범위 `calendar.events`. Cloud 프로젝트 `rang`, 클라이언트 `rang-web`, 동의 화면 **프로덕션**(Google 확인 없음, 사용자 한도 100명), 방침 `/privacy`. **운영 연결됨** | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| 조사 | 사용자가 준 URL 만 안전 읽기 | 없음(vars `RESEARCH_DAILY_FETCH_LIMIT`) |
| 암호화 | 보유 종목·카카오 토큰·Google 토큰 | `RANG_ENCRYPTION_KEY`(+ 교체용 `_PREVIOUS`) |
| 로그인 | PBKDF2 해시 | `ADMIN_PASSWORD_HASH` |

### MorningBrief 쪽 (다른 저장소)
- `src/morningbrief/rang_export.py`가 매 실행마다 `rang/latest.json.enc`를 `state` 브랜치에 쓴다(GitHub Actions 비밀 `RANG_SHARE_KEY`).
- 주 실행은 Cloudflare Worker `morning-dispatch`(07:02 KST), GitHub cron은 백업(07:12/07:20/07:40/08:10).
- 같은 날 이미 보냈고 모두 반영됐으면 수집 없이 끝난다 → 내보내기도 안 된다. 수동으로 파일만 다시 만들려면 `workflow_dispatch`에서 **send_kakao=false, force=true**.

## 9. 개발·검사·배포

```powershell
npm install
npm run dev:demo        # 로컬 데모(외부 호출 없음, 데모 데이터, 비밀번호 demo). http://localhost:5173
npm run dev             # 로컬 live(wrangler dev 8787 + vite 5173, 로컬 D1, 비밀은 .dev.vars — 커밋 금지)
npm run typecheck; npm run lint; npm test
npm run check:layout    # 두상-UI 겹침·가로 넘침·탭 순서(데모 서버 필요)
npm run shots           # 스크린샷·아이콘·파비콘 다시 만들기(데모 서버 필요)
npm run deploy          # build → D1 원격 마이그레이션 → wrangler deploy
```

- 스크립트: `dev.mjs`, `shots-face.mjs`, `shots-layout.mjs`, `check-layout.mjs`, `fps-gpu.mjs`(실제 GPU fps), `icons.mjs`(PWA 아이콘), `favicon.mjs`(SVG → ICO/PNG), `gen-key.mjs`, `gen-vapid.mjs`, `hash-password.mjs`, `set-password.mjs`.
- 테스트(vitest 226개): 디자인 규칙(흑백·대비·글자 크기·반경·이모지 금지), 얼굴 상태, 웨이크워드 오탐, 에이전트 핵심(시간 해석·알림 문구), 한국어 발화 40개 회귀, D1 통합(인증·CSRF·승인·금고·예산·MorningBrief·카카오 콜백).
  - Rang 2.0 추가 112개: `tests/unit/rang2-core.test.ts`(SSRF·추출·비교·루틴 스케줄·기억·실행 매칭·변화 감지·계획 점수), `tests/integration/rang2.test.ts`(승인→dispatch→추적→실패→변화→계획, 동시 승인 409, 422 대체, unknown, OAuth state·PKCE·암호화·승인 시각 그대로, 루틴 1회·missed, 기억 중복·충돌, 조사 여러 URL·SSRF·인젝션·한도), `tests/agent/regression2.test.ts` + `utterances2.ko.jsonl`(새 발화 31개, 기존 40개 파일은 그대로).
- 배포는 **사용자 승인 후에만**. main에 직접 커밋하는 대신 작은 변경도 브랜치 → 병합이 원칙이었고, 사용자가 승인한 범위에서 main에 바로 올린 커밋도 있다(git log 참고).

## 10. 운영 런북

| 상황 | 할 일 |
|---|---|
| 판독값이 전부 "확인 필요" | `/api/health` 확인 → 로그인 후 `/api/readouts`. MorningBrief면 `state` 브랜치에 `rang/latest.json.enc`가 오늘 것인지, 토큰이 401인지(`wrangler tail rang`) |
| GitHub 토큰 교체 | GitHub → Settings → Fine-grained tokens → `rang-read` 또는 `rang-dispatch` → Regenerate → `wrangler secret put RANG_READ_TOKEN`(또는 `RANG_DISPATCH_TOKEN`)을 실행하고 **직접 붙여 넣기** |
| 비밀 넣을 때 401 | PowerShell 파이프는 값 앞에 BOM(U+FEFF)을 붙인다. 직접 붙여 넣거나 Git Bash `printf '%s' 값 \| npx wrangler secret put 이름` |
| 카카오 발송 실패 | 설정 → 알림 → 카카오톡에 마지막 실패가 반전 줄로 보인다(API로는 `/api/kakao/status`의 `lastError`). `-402 insufficient scopes`면 설정에서 다시 연결하고 동의 화면에서 "카카오톡 메시지 전송"이 체크됐는지 확인 |
| 카카오 연결 만료 | 리프레시 토큰 약 60일. 그 안에 한 번이라도 보내면 자동 연장. 끊기면 `/api/kakao/connect`로 다시 연결 |
| 카카오 Client Secret 교체 | 카카오 콘솔 → 앱 `랭` → 플랫폼 키 → REST API 키 → 클라이언트 시크릿 `코드 재발급` → `wrangler secret put KAKAO_CLIENT_SECRET` |
| 웹 푸시가 0대 | 휴대폰에서 홈 화면에 추가 → 설정 → 알림 → 켜기(iOS는 홈 화면 앱에서만) |
| 비밀번호 바꾸기 | `npm run secret:password:put` |
| 모든 기기 로그아웃 | 설정 → 계정 → 모든 기기에서 로그아웃 |
| 무료 한도 근접 | 화면에 `ECO` 태그. `NEURON_DAILY_LIMIT`, `GEMINI_DAILY_LIMIT`(vars) |
| 디자인 수정 후 | `npm test`(디자인 규칙) + `npm run check:layout` |
| 실행이 `unknown` | 랭이 run 을 하나로 특정하지 못했다(같은 시각에 여러 개 등). 작업함 RUNS 의 GitHub 링크로 직접 확인. 다시 시도는 승인 카드로 |
| 캘린더 "다시 연결 필요" | 권한 취소·비밀번호 변경·6개월 미사용 등으로 리프레시 토큰이 무효가 된 경우. 설정 → 캘린더 → 다시 연결. "확인되지 않은 앱" 경고는 [고급] → [rang(으)로 이동] |
| Google Client Secret 교체 | Cloud 콘솔(프로젝트 `rang`) → Google 인증 플랫폼 → 클라이언트 → `rang-web` → 보안 비밀 추가 → `wrangler secret put GOOGLE_CLIENT_SECRET` → 옛 비밀 사용 중지 |
| 변화 알림이 너무 많음 | 설정 → 변화 알림에서 분류 끄기·임계값 올리기·조용한 시간. 작업함 CHANGES 에서 모두 확인 |
| 루틴이 안 돎 | 설정 → 루틴에서 멈춤 여부·다음 실행 시각 확인. 서버가 1시간 넘게 늦으면 그 회차는 `missed`로 넘어간다 |

## 11. 디자인 원칙 (어기면 테스트가 실패한다)

흑백만(void/plate/rule/mute/ink/white 토큰), 대비 4.5 이상, 글자 크기 11/13/15/20/28/44/72/120, 굵기 300/400/500/700, 반경 0·2px·50%만, 그라디언트·블러·이모지 금지, 두상 위에 글자 금지, 비활성 버튼은 회색 글자 대신 테두리 + 이유 문구. 영문은 상태·모노 라벨에만. 근거: `docs/DESIGN_CHECK.md`, 결정: `docs/DECISIONS.md` D-03·D-03b·D-03c·D-14.

## 12. 2026-12-15 작업 기록

### 디자인 개편 "모노크롬 초지능" (브랜치 `design/monochrome` → PR #1 → main)
- 체크포인트 1: SDF 머리 → three.js 크롬 두상(GLB), 잉크 등고선·펜 인트로·다시 그리기 띠·드래프트 레이어. 승인 때 요청으로 **잡아 돌리기**와 **픽셀 조립** 추가.
- 체크포인트 2: 전 화면 흑백 개편(배경 #000, Pretendard 300/500/700 + JetBrains Mono, 12칼럼 그리드), 문구 전부 `copy.ts`로, 태블릿은 휴대폰 배치, View Transition, 디자인 규칙 테스트 10개, 겹침 검사 스크립트.
- 체크포인트 3: 병합·배포 `770896b4`. 실제 GPU(Iris Xe) high 60fps·1.9ms, medium 30fps.

### 연동
1. MorningBrief PR #1(랭 전용 암호화 내보내기) 병합. 오늘 몫은 카톡 없이 강제 실행(send_kakao=false, force=true)으로 생성.
2. AutoMateHQ PR #3(랭 읽기 스냅샷) 병합 → HQ 배포 `c746706c`.
3. `RANG_READ_TOKEN` 등록. **문제**: PowerShell 파이프가 BOM을 붙여 401 → 확인 중 Worker 로그에 값이 찍혀 **토큰 재발급** 후 BOM 없이 재등록. 판독값 5칸 실제 값 확인.
4. 파비콘 교체(흑백 픽셀 R), 서비스 워커 캐시 `rang-shell-v2`(지운 글꼴 경로 정리) → `7c1505dc`.
5. 웹 푸시 VAPID 키 생성·등록(개인키는 비밀, 공개키는 vars).
6. `GEMINI_API_KEY`: 사용자 백업 파일의 기존 키 재사용(다른 프로젝트와 한도 공유). 일반 질문에 실제 응답 확인.
7. `RANG_DISPATCH_TOKEN`(`rang-dispatch`, 4개 저장소 Actions 쓰기) + 운영 재실행 대상 4개 → `2cb9a54e`.
8. 카카오 개발자 콘솔에 **새 앱 `랭`**(기존 앱 9개 미변경): 카카오 로그인 ON, Redirect URI, `talk_message` 동의, 키 2개 등록.
9. **문제**: 카카오 콜백 401(Strict 쿠키) → 1회용 state 검증으로 수정, 통합 테스트 2개 → `2190e533`.
10. **문제**: 카카오 발송 `-402 insufficient scopes`(첫 동의 때 메시지 권한 빠짐) → 재연결. 실패 원인을 `lastError`로 남기게 함. **카톡 실제 수신 확인**.
11. **문제**: 알림 문구 "테스트라고" → "테스트기" → 명사 인용 처리 수정.
12. 시험용 리마인더 4개·알림 4개 D1에서 삭제.
13. 설정 → 알림에 **카카오 연결 상태** 추가: 연결 여부, 연결 유지 날짜, 마지막 발송 실패(코드), `-402`면 다시 연결 안내, 연결/다시 연결 버튼.

모든 단계의 배포 버전은 README "배포 기록" 표에 있다.

## 12-2. 2026-12-16 Rang 2.0 (PR #2 병합 → 배포 `f4928c95`)

기존 아키텍처를 유지한 채 실행 추적·오늘의 계획·변화 감지·Google 캘린더·반복 루틴·기억 2.0·조사 2.0 을 붙였다. 결정은 DECISIONS D-15~D-25.
- 검사: `npm test` 226/226, `tsc -b`·`eslint .` 오류 0, `npm run build` 통과, `check:layout` 6화면 통과.
- 데모 서버에서 직접: "오늘 할 일 정리해 줘" → 섹션별 계획, "매일 오전 7시에 오늘 할 일 정리해 줘" → 확인 카드 → 승인 → 설정의 루틴 목록·다음 실행 시각, 작업함 RUNS·CHANGES, 기억 화면.
- 진행 중 고친 문제: "월요일"의 "일"을 일요일로 읽던 루틴 해석, "운동 가라고" → "운동 가기" 문구, "오이 좋아해"의 주제어(조사 "이"로 잘못 뗌), 근거 검사가 여러 줄 답의 줄바꿈을 지우던 것, "엄마한테 일정 보내줘"가 차단되지 않던 것(A4 추가), 계획에서 일정이 위로 올라가면 [일정]이 "없음"으로 보이던 것.
- 배포: PR #2 병합(`ae42322`) → `npm run deploy` → 원격 D1 `0002_rang2.sql` 적용(새 표 5개 확인) → 버전 `f4928c95`.
- Google 캘린더: Cloud 프로젝트 `rang`(결제 계정 없음) → Calendar API 사용 → 동의 화면(외부·테스트, 테스트 사용자 본인) → 웹 클라이언트 `rang-web`(Redirect URI `/api/calendar/callback`) → 비밀 2개 등록 → 설정에서 연결. 대화로 내일·이번 주 일정 실제 조회 확인.
  - 이어서 홈페이지·개인정보처리방침(`/privacy`, 배포 `d6adcb59`)을 브랜딩에 넣고 **프로덕션으로 게시** → 다시 연결(7일 만료 없앰).
  - **문제**: 동의 화면의 데이터 액세스 범위(`calendar.events`) 저장이 콘솔에서 세 번 실패해 비워 뒀다. 테스트 상태에서는 랭이 승인 URL 에서 범위를 직접 요청하므로 동작에 문제없고, 연결 때 "확인되지 않은 앱" 경고만 뜬다.
- **운영에서 아직 확인 안 한 것**: 실제 GitHub run 매칭·`return_run_details` 응답 모양(다음 재실행 승인 때), 일정 만들기·바꾸기·지우기, 실제 웹 페이지 읽기, 변화 감지 알림의 실제 발송.

## 12-3. 2026-12-17 Rang 3.0 (브랜치 `feat/rang-3.0` → 원격 D1 0006 → 배포 `382fc29c`)

"이거 처리해 줘" 한 번으로 작업 보관·단계 실행·중간 대화·승인·결과 보고. 결정은 DECISIONS D-30~D-36.
- 기준선: vitest 278/278, `tsc -b`·`eslint .` 0(README 의 226 은 2.0 직후 숫자였다).
- 새 파일: `migrations/0006_rang3.sql`(새 표 8개), `taskengine/`(states·store·planner·runner·report·control), `hub/registry.ts`, `proactive/`(goals·suggestions), `activity/log.ts`, `diag/selfcheck.ts`, `agent/intents3.ts`, `agent/tools/agent3.ts`, `routes/agent3.ts`, 화면 `src/app/AgentTasks.tsx`·`Agent3Settings.tsx`·`controls.tsx`.
- 기존 파일에 더한 것(추가만): `loop.ts`(허브 정책 합치기·한 번만 허용 소모·승인 실행 직전 권한 회수 검사·리마인더 예약 함수 분리), `parser.ts`(3.0 의도 한 줄), `api.ts`(승인 전 guard·승인/거절 뒤 이어 하기·3.0 라우트 등록), `Agenda.ts`(작업·제안·진단 시각과 정리), `shared/types.ts`(ChatEvent `agent_task` 와 3.0 타입), 화면(작업함·설정·콘솔·대화 카드), `copy.ts`.
- 검사: vitest 378/378, `tsc -b`·`eslint .` 0, build 통과, `check:layout` 6화면 통과, 데모 서버에서 대화→작업→작업함·설정 확인.
- 배포(사용자 요청): 원격 대기 마이그레이션이 0006 하나인 것을 확인 → `npm run deploy` → 새 표 8개, `ready:true`. 운영 화면에서 작업 등록(실제 캘린더 읽기)·상태 점검·작업 상태·오늘 실행 기록·작업함·설정 확인(읽기만, 외부 쓰기 승인은 하지 않음).
- **하지 않은 것**: 승인 단계 실제 실행, 실제 Workers AI 계획 생성, 실제 마이크 음성 명령, 작업 알림 실제 수신. main 병합.

## 12-4. 2026-12-17 Rang 4.0 생활 정보 (브랜치 `feat/rang-4.0` → 원격 D1 0008 → 배포 `2bcc5245`, PR #6)

개인 생활 정보(Inbox·생활 장부·사람·기념일·가격 감시·메일 가져오기). 결정은 DECISIONS D-40~D-46, 기획은 `docs/prompts/rang-4.0.md`.
- 기준선: vitest 415/415, `tsc -b` 0.
- 새 파일: `migrations/0008_rang4.sql`(새 표 7개), `shared/life.ts`(분류·DTO·기본 알림 시점), `shared/eml.ts`, `worker/src/life/`(sensitive·dates·money·extract·ingest·store·price·due·convert), `agent/intentsLife.ts`, `agent/tools/life.ts`(도구 6개: inbox_add·life_query·people_dates·price_watch_list·price_watch_add·mail_status), `routes/life.ts`, 화면 `src/app/LifePage.tsx`.
- 기존 파일에 더한 것(추가만): `parser.ts`(생활 의도 한 줄, 루틴 다음·리마인더 앞), `loop.ts`(생활 도구 묶음), `registry.ts`(도구 등록·도움말), `Agenda.ts`(생활 점검 시각·실행), `dailyPlan.ts`(`Collected.life` 선택 필드), `proactive/suggestions.ts`(기념일 준비 제안), `hub/registry.ts`(생활·Gmail 커넥터), `api.ts`(라우트 등록), `app.ts`(`POST /share-target` 기본 응답), `env.ts`(`LIFE_VISION_MODEL`), 화면(메뉴·라우트·콘솔 LIFE·copy), `public/manifest.webmanifest`(share_target)·`sw.js`(공유 받기), `scripts/check-layout.mjs`(탭 순서).
- 흐름: 넣기(`POST /api/inbox`) → 민감 번호 지우기 → 규칙 추출 → 암호화 저장(확인 대기) → 사용자가 확인(`POST /api/inbox/:id/convert`) → 장부·날짜·알림·승인 카드·가격 감시·기억 중 하나 → Agenda 가 하루 한 번(08시 KST) 점검 → 지문으로 한 번만, 묶어서 알림.
- 검사: vitest 486/486, `tsc -b`·`eslint .` 0, build 통과, `check:layout` 통과, 데모 서버에서 넣기→확인→장부 확인.
- 배포(사용자 요청): 원격 대기 마이그레이션이 0008 하나인 것을 확인 → `npm run deploy`(`44db2baa`) → 새 표 7개·`ready:true`·생활 API 401·`/life` 200. 서비스 워커가 없을 때 `POST /share-target` 이 자산 계층에서 405 라 `wrangler.jsonc` `run_worker_first` 에 추가 → 재배포 `2bcc5245`(303 → `/life`). PR #6 은 Auto-fix 켬.
- **하지 않은 것**: main 병합(PR #6 리뷰 후), 로그인한 운영 화면에서 넣기·저장, 알림 실제 수신, Gmail 연결, PDF 읽기, 음력 변환표.

## 13. 남은 일 · 확인 안 한 것

- [x] Rang 4.0 운영 반영(2026-12-17, 원격 D1 0008 → `2bcc5245`).
- [ ] PR #6 리뷰 후 main 병합.
- [ ] 4.0 실제 확인: 생활 화면에서 넣기→확인→저장, 08시 생활 점검 알림 수신, 실제 상품 주소 가격 확인, 휴대폰 홈 화면 앱 다시 설치 후 공유하기.
- [ ] (선택) 이미지 읽기: `LIFE_VISION_MODEL` 에 Workers AI 비전 모델 이름을 넣어 영수증 사진으로 정확도 확인.
- [x] Rang 3.0 운영 반영(2026-12-17, `382fc29c`).
- [x] `feat/rang-3.0` 을 main 에 병합(PR #3).
- [ ] 3.0 실제 확인: AI 계획("작업으로 맡길게 …"), 음성 "잠깐 멈춰/계속해", 작업 알림 수신, 제안이 6시간마다 생기는지.

- [ ] **휴대폰에서 웹 푸시 켜기**(홈 화면 추가 → 설정 → 알림 → 켜기). 구독은 기기에서만 가능.
- [ ] 휴대폰 실기기 fps, 키보드가 올라왔을 때 로그인 화면, iOS 웹 푸시 실제 수신.
- [ ] 워크플로 재실행 실제 실행(돌리면 해당 서비스 카톡이 다시 갈 수 있어 일부러 안 함).
- [ ] 도구 41개(묶음별 전달)를 붙인 상태의 Workers AI 한국어 정확도 벤치마크.
- [x] Rang 2.0 배포(`f4928c95`)와 Google 캘린더 연결(2026-12-16).
- [x] 동의 화면을 프로덕션으로 게시(개인정보처리방침 `public/privacy.html` → `/privacy`). 테스트 상태의 7일 만료가 없어졌다. Google 확인(심사)은 받지 않아 연결 때 "확인되지 않은 앱" 경고가 뜬다. 방침 내용을 바꾸면 이 파일을 고쳐 배포한다.
- [ ] 첫 실제 재실행 때 run 이 연결되는지(작업함 RUNS 에 GitHub 링크가 붙는지) 확인.
- [ ] 기억 수천 개 규모에서 bigram 검색 속도(지금은 전부 읽어 점수, 수백 개 기준).
- [ ] 조사의 DNS 리바인딩은 막지 못함(PRIVACY).
- 토큰 `rang-read`·`rang-dispatch`는 **만료 없음**(사용자 선택). 랭을 접으면 GitHub에서 삭제.
- 카카오 Client Secret이 설정 중 화면에 표시됐다. 필요하면 재발급(10장).

## 14. 다른 문서

- [README](../README.md): 소개·배포 기록 표·할 일 체크리스트
- [ARCHITECTURE](ARCHITECTURE.md): 구조 요약
- [DECISIONS](DECISIONS.md): 프롬프트와 다르게 한 결정 D-01~D-25(Rang 2.0 은 D-15부터)
- [SETUP](SETUP.md): 처음부터 설치·비밀 등록
- [PRIVACY](PRIVACY.md): 개인 데이터 원칙
- [DESIGN_CHECK](DESIGN_CHECK.md) · [REDESIGN](REDESIGN.md): 디자인 점검·개편 기록
- `integrations/morningbrief`, `integrations/automatehq`: 다른 저장소에 추가한 코드 명세
