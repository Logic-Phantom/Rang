# 랭 아키텍처

## 한 장 요약

```
[브라우저 PWA]                         [Cloudflare Worker: rang]
 React 19 + Vite                         Hono 4 + zod 4
 ├ FaceStage (three.js)      ──SSE──►    /api/chat ─► agent/loop.ts
 │   FaceEngine: 크롬 두상 GLB               ├ parser.ts (규칙 파서, 0뉴런)
 │   compositePass: 흑백·블룸·픽셀 조립        ├ gemini.ts (일반 질문만, 원문 금지)
 ├ Console / Tasks / Memory / Settings        ├ workersAi.ts (함수 호출 ≤4스텝)
 ├ voice: 웨이크워드·STT·TTS                   ├ policy.ts (A0~A4)
 └ sw.js (셸 캐시 + 페이로드 없는 푸시)         ├ vault.ts ({{v:key}} 자리표시자)
                                              └ grounding.ts (숫자·URL 근거 검사)
                                         D1  : 세션·기억·작업·대화·보유종목·사용량·감사
                                               + 실행 기록·변화·루틴(0002_rang2)
                                         DO  : Agenda (알람 하나: 리마인더·루틴·실행 추적·
                                               변화 감지·알림 묶음·정리)
                                         외부: MorningBrief(state 브랜치, 암호문)
                                               AutoMateHQ(Service Binding, 읽기 전용)
                                               Yahoo 시세 · 카카오 나에게 보내기 · Web Push
                                               GitHub Actions(dispatch + run 추적)
                                               Google 캘린더(OAuth PKCE, 암호화 토큰)
                                               사용자가 준 URL(안전 읽기)
```

## 얼굴 렌더링

> 2026-12-15 디자인 개편으로 SDF 레이마칭 + ASCII 2패스에서 **three.js 크롬 두상**으로 바뀌었다(DECISIONS D-03, D-03b, D-03c). 자세한 설명은 [HANDOFF 5장](HANDOFF.md#5-두상face-엔진).

- `FaceEngine.ts`: `public/models/LeePerrySmith.glb`(CC BY 3.0) + PMREM 스튜디오(`studio.ts`).
- `chromeMaterial.ts`: 크롬 반사, 잉크 등고선, 펜 드로잉 인트로, 다시 그리기 띠, 경보 균열.
- `compositePass.ts`: ACES → 흑백 → 블룸 → 그레인·비네트 → ASCII 띠 → 픽셀 조립.
- **상태 6종** `states.ts`: idle·listening·thinking·working·speaking·alert.
- **품질 단계** `quality.ts`: high(60fps) / medium(30fps) / low(정지), 자동 강등. 탭 숨김이면 멈춤, `prefers-reduced-motion`이면 정지.
- **잡아 돌리기**: 마우스·손가락으로 회전, 놓으면 관성 후 정면 복귀. 시선은 포인터를 따라가고 웨이크워드에 돌아본다.
- WebGL2가 없으면 `public/face-still.webp`. 3D 청크는 `import()`로 지연 로드(164KB gzip).
- **QR 변신**(DECISIONS D-39, 대체 D-37): `face.qr(text, { holdMs, owner })` → `FaceEngine.showQr()` → 두상 표면 글자 입자(`qrParticlePlan.ts` 표면 샘플·칸 배정, `qrParticles.ts` 인스턴싱 렌더러)가 QR 칸으로 날아가고, 합성 패스가 마지막에 검은 바탕·밝은 모듈 QR 로 고정한다(`qr.ts`: 행렬·지연·배치). 입자 수는 `quality.ts` 등급을 따른다. 탭(6px·300ms 미만)은 `FaceStage onTap`, 그 외는 잡아 돌리기.

## 인증과 기기 연결(QR)

- 비밀번호 로그인: `POST /api/auth/login`(PBKDF2, 15분 5회) → `rang_session` 쿠키(HttpOnly·Secure·SameSite=Strict) + 세션별 CSRF. 상태 변경은 `requireSession`(Origin + `X-CSRF-Token`).
- **QR로 로그인**(`worker/src/routes/pair.ts`, D1 `pairings`): 로그인 화면 `POST /api/auth/pair/start` → `{id, pollSecret, url=/pair?c=id}`, 얼굴이 QR 로 바뀜 → 로그인된 휴대폰이 `/pair?c=` 에서 `GET /api/pair/:id` 로 기기 요약을 보고 **승인** 버튼(`POST /api/pair/:id/approve`, 세션+CSRF) → 요청 기기가 2초마다 `POST /api/auth/pair/poll {id, pollSecret}` 하다가 승인되면 한 번만 세션을 받는다. 120초 만료. 로그인 안 된 휴대폰은 `/login?next=/pair?c=…` 로 갔다가 돌아온다.
- **휴대폰으로 이어서**: 콘솔 두상 탭 → `POST /api/pair/handoff`(세션+CSRF) → `url=/pair/claim#id.claimSecret` QR(60초, 1회용) → 휴대폰 `/pair/claim` 이 프래그먼트를 읽고 주소창에서 지운 뒤 `POST /api/auth/pair/claim` → 비persistent 세션. QR 을 닫으면 `POST /api/pair/:id/cancel`.
- 메시지 링크 QR 은 서버를 거치지 않는다(로그인 토큰과 무관).

## 에이전트 루프 (`worker/src/agent/loop.ts`)

1. **예산 확인**: KST 하루 기준 뉴런·Gemini 요청 수(D1 `usage_daily`). 80% 이상이면 절약 모드(LLM 생략, 규칙·템플릿 답변).
2. **규칙 파서** `parser.ts`: 날씨·고정비·시세·청약·리마인더·기억·재실행 등 자주 쓰는 말은 LLM 없이 도구로 바로 간다.
3. **일반 질문**(`isGeneralQuestion`)만 Gemini로. 개인 데이터는 넣지 않는다.
4. 그 밖에는 **Workers AI 함수 호출**(최대 4스텝). 도구 결과의 민감 값은 `vault.mask()`로 `{{v:key}}` 자리표시자가 되어 모델에 들어가고, 답변에서 `unmask()`로 되돌린다. 최종 답에 원문이 그대로 새면 `leaksRaw` → `VAULT_LEAK`로 막는다.
5. **정책** `policy.ts`(HQ에서 이식): A0 읽기 / A1 기록 / A2 재실행 등 승인 필요 / A3 외부 쓰기 승인 필요 / A4 결제·비밀번호·인증번호·타인에게 메시지 — 항상 차단.
6. **근거 검사** `grounding.ts`: 답변의 숫자·URL이 도구 근거에 없으면 "확인 필요"로 바꾼다.
7. **SSE 이벤트**: `state`(얼굴 상태) · `delta` · `sources` · `approval` · `memory_confirm` · `handoff` · `budget` · `done` · (3.0) `agent_task`.
8. (3.0) 규칙 파서 앞부분 `intents3.ts` 가 작업 제어·상태·목표·제안·기록·진단·복합 요청을 먼저 본다. 루틴·일정·HQ 같은 기존 기능 단어가 섞이면 건너뛴다. `step()` 의 정책은 `hubPolicy`(커넥터 권한)와 합쳐진다.

## Rang 4.1~6.0 흐름

```
말·화면 ─► parser(규칙) ─► dialog/engine(이어 말하기: 목록·선택·초안, 10분) ─► tools ─► policy(A0~A4)
                                                                        └ A2·A3 → 승인 카드(인자 해시·대상 버전·24시간)
                                                                              └ 승인 직전 재조회 → 실행(멱등 키) → verify/check 재조회 → 확인됨/일부/확인 불가
AI 가 고른 도구 ─► 이번에 보여 준 도구인가 → 인자 검사 → 외부 작업이면 "허용"이어도 승인 카드(D-85)
Agenda(DO 알람 1개) ─► schedule/jobs(일마다 잠금·백오프·격리): 리마인더 · 생활 마감 · 자동화 · 저녁 정리 · 알림 · 상황 판단 · 보고서 집계 · 정리
                        └ 감시: 알람 · 접속 시 ensure · (선택) 외부 스케줄러
```

| 영역 | 위치 | 표 |
|---|---|---|
| 검증·멱등·감시·백업·평가 (4.1) | `verify/` `schedule/` `privacy/` `backup/` `eval/` | `external_effects` `agenda_jobs` `agenda_watch` `backup_log` `eval_runs` |
| 다중 등록·기록·이어 말하기·알림 (4.5) | `life/multi.ts` `search/` `dialog/` `alerts/` `evening/` | `inbox_links` `dialog_drafts` `alert_items` `alert_prefs` `evening_reviews` |
| 상황 판단·재계획·자동화·모드·프로젝트 (5.0) | `insight/` `replan/` `plan/slots.ts` `automation/` `personal/` `projects/engine.ts` | `insights` `insight_dismissals` `automations` `automation_runs` `observations` `projects` `project_events` |
| 보고서·목표 추적·관계·인수인계 (6.0) | `report/` `goaltrack/` `relations/graph.ts` `projects/handoff.ts` `agent/tools/returns.ts` | `monthly_rollups` `goal_step_meta` `relations` |
| 평가 (D-85) | `eval/bank.ts`(문제은행) `eval/dialogs.ts`(대본) `eval/model.ts`(모델 채점) → `docs/RANG6_EVAL.md` `src/app/evalSummary.json` | 없음(Worker 에 실리지 않음) |
| 개인 운영 (D-67) | `ops/` `alerts/store.ts` | `alert_items`(열 추가) `alert_history` `decisions` `commitments` `record_history` |

화면은 `/today`·`/history` 가 새로 생겼고, 작업함·생활·설정의 새 구역은 모두 열 때 불러온다. 기능마다 `lib/features.ts` 의 플래그와 자기 표가 있어야 켜진다(표가 없으면 그 기능만 이유와 함께 꺼짐).

## Rang 4.0 생활 정보 흐름

```
넣기: 생활 화면(글·URL·이미지·.eml·.txt) / 대화 inbox_add / 공유하기(sw.js → /life?shared=1)
  → POST /api/inbox → ingest: 정규화·중복 키 → (URL) safeFetch → (이미지) LIFE_VISION_MODEL
     → scrubSensitive → extractLife(규칙) → inbox_items(payload_enc, 확인 대기)
확인: POST /api/inbox/:id/convert → life_records | people+important_dates | reminder(기존 도구)
                                   | 캘린더 A3 승인 카드 | price_watch_items | memories
점검: Agenda.nextWakeAt ← nextLifeScanAt(하루 1회 08시 KST, 가격 확인 시각)
  → runLifeTick: refreshDueDates → dueCandidates(순수 함수) → life_alerts 지문 → 묶음 알림 1개
                 runPriceChecks(5개·하루 10회) → evaluatePrice → 같은 알림에 합침
보기: /api/life/upcoming → 생활 화면·대화 life_query·오늘의 계획(Collected.life)·콘솔 LIFE
```
- 코드: `worker/src/life/`, 공유 타입 `shared/life.ts`, `.eml` 읽기 `shared/eml.ts`, 화면 `src/app/LifePage.tsx`(지연 로딩).
- API(추가만, `routes/life.ts`): `/api/inbox`(+`/:id`, `/:id/convert`, `/:id/archive`), `/api/life/records`, `/api/life/upcoming`, `/api/life/overview`, `/api/people`, `/api/dates`, `/api/price-watch`(+`/:id/check`, `/:id/observe`), `/api/life/prefs`, `/api/life/export`, `/api/life/delete`, `/api/mail/status`.

## Rang 3.0 기능 흐름

```
대화 "이번 주 일정 확인하고 중요한 것만 정리해 줘"
  → intents3 → task_create(A1) → planner(규칙 템플릿 → AI → 기본) → validatePlan
  → agent_tasks + agent_task_steps 저장(멱등 키) → runTaskSlice(최대 4단계)
       단계: 정책(policy × hubPolicy) → A0/A1 실행 → 결과·체크포인트 저장
             A2/A3 → 기존 승인 카드(tasks) + 인자 해시 → 작업 pending_approval
             handoff/web_handoff → waiting_user(사용자가 "직접 완료")
  → 남으면 queued(next_run_at) → Agenda 단일 알람이 runDueAgentTasks
  → 끝나면 규칙 보고서(buildReport) → 작업 알림(설정·조용한 시간) → 목표 단계 반영
승인 API: guardApproval(멈춤·취소·만료·해시) → 기존 실행 → onApprovalResolved(단계 결과 → 이어 하기)
```
- 상태 전이표 `taskengine/states.ts`, 전이는 항상 조건부 UPDATE(`transition`). 실행 잠금 `lease_until` 2분.
- 커넥터 허브 `hub/registry.ts`: 커넥터 10개 × 동작 → 도구. 권한은 `connector_permissions`, 켬/끔·마지막 오류는 `connector_state`.
- 선제적 제안 `proactive/suggestions.ts`: D1 만 읽어 규칙으로 계산(`computeCandidates` 순수 함수), 6시간마다. 목표 `proactive/goals.ts`.
- 활동 기록 `activity/log.ts`(가린 요약, 90일), 자기 진단 `diag/selfcheck.ts`(12시간 가벼운 점검, 결과는 settings `diag.last`).
- API(추가만, `routes/agent3.ts`): `/api/agent-tasks`(+`/:id/pause|resume|cancel|retry|skip|advance|handoff`), `/api/connectors`, `/api/goals`, `/api/suggestions`, `/api/proactive/prefs`, `/api/agent-tasks-notify`, `/api/activity`, `/api/diagnostics`, `/api/agent/overview`.

## Rang 2.0 기능 흐름

하루에 일어난 일을 알아채고(변화 감지) → 할 일을 제안하고(오늘의 계획) → 승인한 일의 결과까지 책임진다(실행 추적).

```
 승인(A2) ─► workflow_rerun ─► dispatch(return_run_details) ─► workflow_executions(accepted)
                                                                 │ Agenda: 백오프 확인(≤30회)
                                                                 ▼
                                    run 연결 → in_progress → completed / failed / timed_out / unknown
                                                                 │  작업 done/failed, 실패 단계 이름
                                                                 ▼
 HQ·브리핑·청약·고정비·시장·시스템 ─► watch/detect.ts ─► change_events(지문 UNIQUE)
                                                                 │  notify: 중요=즉시, 나머지=3시간 묶음,
                                                                 │  조용한 시간·분류 끄기
                                                                 │  모닝브리핑·HQ 카톡으로 온 것은 앱 안에만(D-84)
                                                                 ▼
 일정·리마인더·승인 대기·기억·루틴 ─► plan/dailyPlan.ts(규칙 점수) ─► "오늘 할 일 정리" · 첫 화면 안부
                                                                          · 루틴(daily_plan)
```

| 기능 | 코드 | 표 | 대화 예 |
|---|---|---|---|
| 실행 추적 | `workflows/tracker.ts` | `workflow_executions` | "칩플리 돌린 거 어떻게 됐어?" |
| 오늘의 계획 | `plan/dailyPlan.ts` | (읽기만) | "오늘 할 일 정리해 줘", "이번 주 확인할 거" |
| 변화 감지·알림 | `watch/{detect,store,engine}.ts`, `notify/notify.ts` | `change_snapshots`, `change_events` | "오늘 무슨 일 있었어?" |
| Google 캘린더 | `connectors/gcal.ts`, `agent/tools/calendar.ts` | settings(암호문) | "내일 일정", "금요일 3시 시간 돼?", "치과 일정 3시로 옮겨줘" |
| 반복 루틴 | `routines/{schedule,engine,actions}.ts` | `routines`, `routine_runs` | "평일 퇴근 시간에 운동 가라고 알려줘" |
| 기억 2.0 | `memory/memory2.ts`, `agent/repo.ts` | `memories`(+분류·중요도·만료) | "기억해: 이번 주만 야근" |
| 조사 2.0 | `research/{safeFetch,extract,compare}.ts` | `usage_daily.fetches` | "https://a… https://b… 비교해줘" |

에이전트 쪽 변경은 세 가지뿐이다: 규칙 파서에 새 규칙, `ApprovalPlan.resolvedArgs/refuse`(DECISIONS D-18), LLM 에 넘기는 도구 묶음 `toolsFor()`(D-20). 루프·SSE·정책은 그대로다.

## 데이터 연동

| 대상 | 방식 | 비밀 이름 |
|---|---|---|
| MorningBrief | GitHub Contents API로 `state` 브랜치 `rang/latest.json.enc` 읽기 → AES-256-GCM 복호화(AAD `rang-export`) | `RANG_READ_TOKEN`, `RANG_SHARE_KEY` |
| AutoMateHQ | Service Binding `GET /api/v1/rang/snapshot`, 헤더 `x-rang-link` | `RANG_LINK_SECRET` |
| 워크플로 재실행 | GitHub `workflow_dispatch` (A2, 승인 후) | `RANG_DISPATCH_TOKEN` |
| 시세 | Yahoo chart 엔드포인트, `.KS` → `.KQ` 순 | 없음 |
| 카카오 | 자체 OAuth 앱 "나에게 보내기", 토큰은 AES-GCM 암호화해 settings에 | `KAKAO_REST_API_KEY`, `KAKAO_CLIENT_SECRET` |
| 웹 푸시 | 페이로드 없는 푸시(VAPID ES256), SW가 `/api/push/pending` 조회 | `VAPID_PRIVATE_KEY` |
| 실행 추적 | GitHub Actions runs·jobs API 읽기(같은 토큰) | `RANG_DISPATCH_TOKEN` |
| Google 캘린더 | OAuth 2.0 + PKCE, `calendar.events` 범위, 토큰 AES-GCM(AAD `rang-gcal`) | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| 조사 | 사용자가 준 URL 만, SSRF 검사·1MB·8초·하루 30개 | 없음 |

오늘(KST) 데이터가 아니면 digest를 버리고 "확인 필요"로 답한다. 지어낸 숫자를 막기 위함이다.

## 디렉터리

```
src/face      얼굴 엔진(three.js 크롬 두상·합성 패스) · 상태 · 품질 · 글리프 아틀라스
src/live      드래프트 레이어(커서 에이전트 연출)
src/copy.ts   화면 문구 전부
src/app       화면(App, FaceStage, Console, Tasks, Memory, Settings, Login)
src/chat      SSE → 메시지/얼굴 상태, 승인·기억 카드
src/voice     웨이크워드 · STT · TTS(입 모양 시뮬레이션)
src/pwa       푸시 구독
android       홈 화면 위젯 앱(D-82). /api/auth/pair 로 연결, /api/chat(SSE)으로 묻기, 앱 열기는 폰 안에서
shared        프론트·워커 공용 타입(zod 없음) / schemas.ts(워커 전용 zod)
worker/src    app · routes · agent · agenda(DO) · connectors · security · migrations
              + workflows · watch · notify · plan · routines · memory · research · lib/zone(2.0)
tests         unit · agent(한국어 발화 40개 + 2.0 발화 31개 회귀) · integration(D1 하니스)
integrations  기존 저장소에 "추가만" 한 코드의 명세(2026-12-15 병합·적용됨)
```

`public/models/`의 머리 GLB를 쓴다(DECISIONS D-03). 운영·인수인계 전반은 [HANDOFF.md](HANDOFF.md).
