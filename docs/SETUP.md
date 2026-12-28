# 설치·배포 안내

> 아래 단계 중 **D1 생성, 비밀 등록, 배포, 카카오·구글 앱 설정, 다른 저장소 변경**은 사용자가 직접 하거나 승인한 뒤에만 한다. 비밀 값은 터미널에서 바로 `wrangler secret put`에 붙여 넣고, 파일·채팅·커밋에 남기지 않는다.
>
> **주의(BOM)**: PowerShell 파이프(`$v | wrangler secret put ...`)는 값 앞에 BOM(U+FEFF)을 붙인다. 토큰이 401로 실패하는 원인이 된다. `wrangler secret put 이름`을 실행한 뒤 값을 직접 붙여 넣거나 Git Bash의 `printf '%s'`로 넘긴다.

## 1. 로컬 데모 (계정·비밀 없이)
```powershell
npm install
npm run dev:demo
```
브라우저에서 `http://localhost:5173` → 비밀번호 `demo`. AI·외부 호출 없이 픽스처 데이터로 동작한다.

유용한 주소 매개변수: `?debug=face`(얼굴 상태 패널, 키 1~6·m·g·w), `?tier=high|medium|low`, `?mode=ascii|dither|mixed`, `?still`, `?nointro`, `?frame=x,y,s`.

## 2. Cloudflare 준비 (사용자 승인 후)
```powershell
npx wrangler d1 create rang
```
출력된 `database_id`를 `wrangler.jsonc`의 `d1_databases[0].database_id`(지금은 0으로 채운 자리표시자)에 넣는다.

## 3. 비밀 (이름만, 값은 직접 입력)
| 이름 | 만드는 법 | 필수 |
|---|---|---|
| `ADMIN_PASSWORD_HASH` | `npm run secret:password:put` (입력→해시→등록 한 번에) | 예 |
| `RANG_ENCRYPTION_KEY` | `npm run secret:keygen` | 예 |
| `VAPID_PRIVATE_KEY` | `npm run secret:vapid` (공개키는 `wrangler.jsonc` vars `VAPID_PUBLIC_KEY`에) | 푸시 쓸 때 |
| `GEMINI_API_KEY` | Google AI Studio | 일반 질문 쓸 때 |
| `RANG_READ_TOKEN` | GitHub fine-grained 토큰, MorningBrief 저장소 하나·Contents 읽기 | 브리핑 쓸 때 |
| `RANG_SHARE_KEY` | `npm run secret:keygen` (MorningBrief에도 같은 값) | 브리핑 쓸 때 |
| `RANG_LINK_SECRET` | `npm run secret:keygen` (AutoMateHQ에도 같은 값) | HQ 쓸 때 |
| `RANG_DISPATCH_TOKEN` | GitHub fine-grained 토큰, 대상 저장소 Actions 쓰기 | 재실행 쓸 때 |
| `RANG_RUNNER_TOKEN` | 32자 넘는 무작위 값. PC 러너(`~/.rang/runner.json`)와 같은 값 | Claude 맡기기 쓸 때(3-2) |
| `CLAUDE_ROUTINE_FIRE_URL`, `CLAUDE_ROUTINE_TOKEN` | claude.ai 루틴의 API 트리거에서 발급 | PC 가 꺼져 있을 때도 맡기려면([CLAUDE_ROUTINE](CLAUDE_ROUTINE.md)) |
| `KAKAO_REST_API_KEY`, `KAKAO_CLIENT_SECRET` | 카카오 개발자 콘솔의 **새 앱**(기존 앱 변경 금지) | 카카오 쓸 때 |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google Cloud 콘솔 OAuth 클라이언트(아래 3-1) | 캘린더 쓸 때 |

선택 vars(없으면 기본값): `GOOGLE_CALENDAR_ID`(기본 `primary`), `RESEARCH_DAILY_FETCH_LIMIT`(조사 하루 URL 읽기 수, 기본 30), `CLAUDE_ROUTINE_DAILY_LIMIT`(클라우드 맡기기 하루 횟수, 기본 30).

```powershell
npx wrangler secret put ADMIN_PASSWORD_HASH
```
(다른 이름도 같은 방식)

카카오 앱 Redirect URI: `{PUBLIC_BASE_URL}/api/kakao/callback`, 동의 항목 `talk_message`.

### 3-1. Google 캘린더 (Rang 2.0, 사용자가 직접)
아래 설정 전까지 캘린더 기능만 "설정되지 않음"으로 꺼져 있다(다른 기능은 영향 없음). **운영은 2026-12-16 에 이 순서대로 설정·연결했다**(프로젝트 `rang`, 클라이언트 `rang-web`).
1. Google Cloud 콘솔에서 **새 프로젝트**(예: `rang`)를 만든다. 비용 없음 — 결제 계정을 연결하지 않는다.
2. `API 및 서비스 → 라이브러리 → Google Calendar API` 사용 설정.
3. `OAuth 동의 화면`: 사용자 유형 **외부**, 게시 상태 **테스트**, 테스트 사용자에 본인 계정만 추가. 범위는 `https://www.googleapis.com/auth/calendar.events` 하나.
   - 테스트 상태의 리프레시 토큰은 **7일 후 만료**된다. 계속 쓰려면 아래 8번처럼 **프로덕션으로 게시**한다(운영은 게시함).
4. `사용자 인증 정보 → OAuth 클라이언트 ID → 웹 애플리케이션`. 승인된 리디렉션 URI: `{PUBLIC_BASE_URL}/api/calendar/callback` (로컬 운영 모드 시험은 `http://localhost:5173/api/calendar/callback`).
5. 값 등록:
```powershell
npx wrangler secret put GOOGLE_CLIENT_ID
```
```powershell
npx wrangler secret put GOOGLE_CLIENT_SECRET
```
6. 원격 D1 에 `0002_rang2.sql` 마이그레이션 적용(배포 스크립트가 함께 한다 — 기존 데이터는 지우지 않는다).
7. 랭 설정 → 캘린더 → 연결. 끊으면 Google 에 토큰 폐기를 요청하고 저장된 토큰을 지운다.
   - "Google에서 확인하지 않은 앱" 경고가 뜨면 [고급] → [rang(으)로 이동]. 테스트 상태의 본인 앱이라 뜬다.
   - 동의 화면 `데이터 액세스`에 범위를 넣지 않아도 연결된다(랭이 승인 URL 에서 범위를 요청). 운영에서는 콘솔 저장이 실패해 비워 뒀다.
   - 내려받은 클라이언트 JSON 은 저장소 밖에 두고, 비밀 등록 후 지운다.
8. **프로덕션 게시**(7일 만료 없애기): `브랜딩`에 애플리케이션 홈페이지 `{PUBLIC_BASE_URL}`, 개인정보처리방침 `{PUBLIC_BASE_URL}/privacy`(`public/privacy.html`, 배포 필요), 승인된 도메인(예: `xxx.workers.dev`) → 저장 → `대상` → [앱 게시] → 확인 → 랭 설정에서 **다시 연결**(테스트 때 받은 토큰은 여전히 7일짜리라서).
   - Google 확인(심사)은 받지 않는다. 본인 1명만 쓰므로 "확인되지 않은 앱" 경고를 감수한다(사용자 한도 100명).

- 드라이브(내 정보 출처, D-29): Google Cloud 프로젝트에서 **Google Drive API** 를 사용 설정하고, OAuth 동의 화면의 데이터 액세스에 `.../auth/drive.readonly` 를 추가한 뒤 설정 → 캘린더 → 다시 연결에서 드라이브 읽기에 동의한다.

### 3-2. Claude 맡기기 (PC 러너, 선택)
랭이 답할 수 없는 검색·조사를 이 PC 의 Claude Code 에 맡긴다(DECISIONS D-28). 추가 비용 없음(쓰는 Claude 구독 사용량을 씀).
1. 무작위 토큰을 만들어 두 곳에 같은 값으로 넣는다(화면에 출력하지 않는다): Worker 비밀 `RANG_RUNNER_TOKEN`, PC 의 `%USERPROFILE%\.rang\runner.json` → `{ "baseUrl": "https://<배포 주소>", "token": "<같은 값>" }`.
2. Claude Code 로그인(한 번): PATH 에 `claude` 가 있으면 `claude auth login`. 없으면 러너가 Claude 앱에 들어 있는 `claude.exe` 를 쓰므로 `npm run runner -- --setup` 이 보여 주는 경로로 `auth login` 한다.
   로그인이 만료되면 랭이 알리고 그동안 클라우드가 답한다. 그때는 `npm run runner -- --login` 만 실행하면 된다(D-77).
3. `npm run runner -- --setup` 으로 주소·토큰·Claude 경로·로그인 상태 확인 → `npm run runner` 로 켠다. 설정 → Claude 맡기기가 "연결됨"이 된다.
4. 크롬 모드(“크롬에서 …”)는 Chrome 에 Claude in Chrome 확장이 켜져 있어야 한다. 사이트 권한은 확장에서 직접 허용한다.
5. 로그인할 때 자동으로 켜기(이 PC 에 등록함): 작업 스케줄러 작업 **"Rang Claude Runner"** — 로그온할 때, 창 없이 `node scripts/claude-runner.mjs` 실행, 실패하면 5분 간격으로 3번까지 다시, 중복 실행 안 함. 로그는 `%USERPROFILE%\.rang\runner.log`(시작할 때마다 새로 씀).
   - 지금 상태: `Get-ScheduledTask -TaskName "Rang Claude Runner"` · 끄기: `Disable-ScheduledTask -TaskName "Rang Claude Runner"` · 지우기: `Unregister-ScheduledTask -TaskName "Rang Claude Runner"`
   - 저장소 위치(`C:\dev\Rang`)나 node 경로가 바뀌면 작업을 다시 등록한다.
- 끄면: 맡긴 일은 30분 뒤 만료되고 알림이 온다. 그동안 웹 조사는 Claude 클라우드가 하고(설정했을 때, [CLAUDE_ROUTINE](CLAUDE_ROUTINE.md)), 아니면 claude.ai 링크만 준다.

## 4. 배포 (사용자 승인 후)
```powershell
npm run deploy
```
= 빌드 → 원격 D1 마이그레이션 → `wrangler deploy`.

Rang 2.0 은 마이그레이션 `0002_rang2.sql`(열 추가·새 표만, 기존 표·데이터 변경 없음)을 함께 올린다. 2026-12-16 운영에 배포했다(버전 `f4928c95`, 원격 D1 에 `0002` 적용).

### 4-1. Rang 3.0 운영 반영 (2026-12-17 적용·배포 `382fc29c`)
`0006_rang3.sql` 은 **새 표 8개만** 만든다(`agent_tasks`, `agent_task_steps`, `connector_state`, `connector_permissions`, `goals`, `goal_steps`, `suggestions`, `activity_log`). 기존 표·데이터는 바꾸지 않는다.
```powershell
npm run build
```
```powershell
npx wrangler d1 migrations list rang --remote
```
목록에 `0006_rang3.sql` 하나만 남아 있는지 본 뒤:
```powershell
npx wrangler d1 migrations apply rang --remote
```
```powershell
npx wrangler deploy
```
- `npm run deploy` 도 같은 일을 한 번에 한다(빌드 → 원격 마이그레이션 → 배포). 어느 쪽이든 사용자가 직접 실행한다.
- 순서가 바뀌어 코드가 먼저 배포돼도 기존 대화·승인·알람은 그대로 돈다(새 기능만 "표 없음" 오류).
- 반영 후: 설정 → 시스템 상태 → "지금 점검"에서 D1 이 "정상"(새 표 확인)인지 본다. 대화에서 "이번 주 일정 확인하고 중요한 것만 정리해 줘"로 작업이 등록되는지 본다.
- 되돌리기: 코드만 이전 버전으로 되돌리면 된다(새 표는 남아도 이전 코드가 쓰지 않는다).

### 4-2. Rang 4.0 운영 반영 (2026-12-17 적용·배포 `2bcc5245`)
`0008_rang4.sql` 은 **새 표 7개만** 만든다(`inbox_items`, `life_records`, `people`, `important_dates`, `price_watch_items`, `price_observations`, `life_alerts`).
```powershell
npx wrangler d1 migrations list rang --remote
```
목록에 `0008_rang4.sql` 하나만 남아 있는지 본 뒤 4-1 과 같이 적용·배포(`npm run deploy`).
- 새 비밀은 없다. 선택 변수 `LIFE_VISION_MODEL`(Workers AI 비전 모델 이름, 비우면 이미지 읽기 꺼짐)은 `wrangler.jsonc` 의 vars 에 직접 넣는다.
- 코드가 먼저 배포돼도 기존 기능은 그대로 돈다(Agenda 는 표가 없으면 생활 점검을 건너뜀).
- `wrangler.jsonc` 의 `run_worker_first` 에 `/share-target` 이 있어야 서비스 워커가 없는 첫 방문에서도 공유가 405 가 아니라 생활 화면으로 넘어간다.
- 반영 후: 메뉴 "생활" → 글 하나 넣기 → 확인하고 저장. 휴대폰에서는 홈 화면 앱을 다시 설치해야 공유하기 목록에 랭이 나온다.

### 4-3. Rang 6.0 운영 반영 (2026-12-18 적용·배포 `e060cb8f`)
절차·복구·확인 항목은 [RANG6_OPS_CHECK](RANG6_OPS_CHECK.md). 요약: 백업 → 대기 마이그레이션이 `0009`~`0012` 네 개뿐인지 확인 → 번호 순 적용 → 빌드 → 배포.
- 새 비밀(선택): `RANG_WATCH_SECRET` — 외부 무료 스케줄러가 알람 감시 주소를 부를 때 쓰는 값. 없으면 외부 감시만 꺼진다. 그 밖에 새 환경변수는 없다.
- 기능별 롤백: 로그인한 상태에서 `PUT /api/features/<이름>` `{"on": false}`(이름 목록은 `GET /api/features`). 표와 자료는 그대로 둔다.

### 4-4. MCP 연결 (2026-12-22 배포 `eb25c24b`)
순서와 되돌리기는 [MCP](MCP.md). 새 비밀은 없고, 첫 배포 때 KV `OAUTH_KV` 가 새로 만들어졌다. 이전 버전으로 되돌리기: `npx wrangler rollback 69c5d053-ba20-4025-a489-58b0cdafc7cd`.

## 5. 연동 (각 저장소에서 별도 브랜치·승인 후)
- MorningBrief: `integrations/morningbrief/README.md`
- AutoMateHQ: `integrations/automatehq/README.md` → 적용 후 `wrangler.jsonc`의 `services` 주석 해제
- 재실행 대상 워크플로: vars `RANG_WORKFLOWS` (JSON 배열 `[{key,label,repo,workflow,ref}]`)

## 6. 휴대폰
배포 주소를 열고 "홈 화면에 추가". iOS 푸시는 16.4 이상 + 홈 화면 앱에서만 된다(실기기 미확인). 카카오톡 인앱 브라우저에서는 마이크·푸시가 막혀 외부 브라우저 안내가 뜬다.
안드로이드 홈 화면 위젯은 따로 설치한다: [README](../README.md#홈-화면-위젯-안드로이드).
