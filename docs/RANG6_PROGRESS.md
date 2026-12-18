# Rang 4.1 → 6.0 진행 기록

> 다음 세션은 이 파일 → `git log --oneline feat/rang-6.0` → `git diff` → `npm test` 순서로 대조하고 **첫 미완료 ID**부터 이어 간다.
> 지시서 원문: 사용자 첨부 `Rang-6.0-Claude-Code.md`(저장소 밖). 이 문서의 ID 는 지시서와 같다.

## 0. 기준선 (2026-12-18)

| 항목 | 값 |
|---|---|
| 시작 브랜치 | `fix/rang-4.0-prod-test` (`9c045ef`, origin 과 같음). `origin/main` 은 `44dfbc6`(PR #6 병합)이고 이 브랜치는 그 위 3커밋(운영 시험 수정·로그인 문구·README) |
| 작업 브랜치 | `feat/rang-6.0` (위 브랜치에서 분기) |
| 4.0 확인 | 생활 화면(`src/app/LifePage.tsx`), Inbox(`routes/life.ts`), 생활 표 7개(`0008_rang4.sql`), `/share-target`(`app.ts`·`wrangler.jsonc run_worker_first`) 모두 있음 |
| 테스트 | vitest **488/488** (지시서 참고값 486 과 다름 — 4.0 운영 수정에서 2개 추가) |
| 타입·린트 | `tsc -b` 0, `eslint .` 0 |
| 빌드 | 통과. 첫 화면 JS = `index` 109.34KB + runtime 0.36KB = **109.7KB gzip** (예산 120KB, 여유 약 10KB). 3D 청크 170.47KB, 생활 화면 6.91KB(지연) |
| 레이아웃 | `npm run check:layout` 6화면 통과 |
| 마이그레이션 | 0001~0008. 새 번호는 0009부터 |

## 1. 지시서 검토 — 고치거나 보완한 점

| # | 지시서 내용 | 문제 | 이렇게 진행 |
|---|---|---|---|
| 1 | "연동할 때 크롬 열어서 직접 연동"(사용자 추가 요청) | 지시서는 운영 캘린더 쓰기·원격 변경·키 교체를 금지. 안전 규칙상 Claude 는 비밀번호·인증번호 입력과 OAuth 동의를 사용자 대신 하지 않음 | 로컬 어댑터·가짜 응답·데모로 끝까지 검증. 실연동은 `docs/RANG6_OPS_CHECK.md` 절차로 사용자가 로그인·동의 버튼을 직접 누르고, 그 앞뒤(페이지 열기·상태 확인)는 Claude 가 브라우저로 돕는다 |
| 2 | R41-02 "독립 scheduled 핸들러" | `wrangler.jsonc` 주석: 계정의 무료 Cron 5개가 이미 다 쓰임(D-08) | Cron 을 새로 늘리지 않는다. `scheduled()` 핸들러는 코드로 넣되(Cron 이 생기면 바로 동작), 기본 감시는 ① DO 알람 ② 앱·API 접속 시 `/ensure` ③ MorningBrief 의 기존 `morning-dispatch` Cron 이 부를 수 있는 인증된 감시 엔드포인트. 결정은 DECISIONS D-50 |
| 3 | R45-01 무료 OCR 지연 로드 | Tesseract 계열은 한국어 학습 데이터가 수 MB. CDN 에서 받으면 데모 "외부 호출 0건"을 어기고 개인 이미지와 무관해도 외부 요청이 생김 | 엔진·언어 데이터를 `public/ocr/` 에 같이 배포(같은 출처). 데모에서도 외부 호출 0. 용량·라이선스는 기록 |
| 4 | 초기 JS 120KB | 현재 109.7KB, 여유 10KB | 새 화면(TODAY·HISTORY·보고서·OCR·백업)은 모두 `lazy()` 청크. 공용 코드만 index 에 |
| 5 | 범위 | 25개 ID × (데이터→정책→API→UI→오류→테스트) | 한 세션에 다 끝나지 않을 수 있다. ID 마다 커밋하고 이 표를 갱신해 재개 가능하게 한다. 축소·생략하지 않고 "미완료"로 남긴다 |
| 6 | 테스트 기준값 486 | 실제 488 | 실제값 기준 |
| 7 | 이벤트 아웃박스(공통 제약) | 기존 코드는 동기 처리 + 지문 표로 중복 방지 | 필요해지는 ID(R45-04·R50-01·R60-01)에서 `domain_events`(최소 필드)·소비자별 처리 키를 추가 |
| 8 | 로그인 화면 "랭" 글자 제거(사용자 추가 요청) | — | 완료(`a2aea31`): 화면에서 지우고 화면 읽기용 `h1.sr-only` 만 남김. `check:layout` 통과 |

## 2. ID 별 상태

상태: ✅ 완료(코드·UI·테스트) · 🟡 진행/부분 · ⬜ 미착수

| ID | 상태 | 주요 파일 | 검증 | 남은 것 |
|---|---|---|---|---|
| R41-01 | ✅ | `verify/graph·effects·check·card.ts`, `taskengine/runner·store·control.ts`, `routes/api.ts`(approve), `connectors/gcal.ts`, `agent/tools/calendar.ts`, `src/app/AgentTasks.tsx`, `src/chat/Message.tsx` | `tests/unit/rang41-graph.test.ts`(8), `tests/integration/rang41-verify.test.ts`(10) 통과 | 알림 전달 기록(`push_accepted`·`kakao_accepted`·`error`)은 R41-02 커밋에서 `notifyMe` 에 연결 |
| R41-02 | ✅ | `schedule/jobs·watch.ts`, `agenda/Agenda.ts`, `routes/rang41.ts`, `index.ts`(scheduled), `shared/freshness.ts`, `life/price·store·due.ts`, `src/app/Console.tsx`(신선도), `LifePage.tsx`(다음 확인일·총액), `Agent3Settings.tsx`(스케줄 감시) | `rang41-schedule`(7), `rang41-fresh`(5) | 데모 브라우저에서 판독값 title·설정 감시 섹션 확인 |
| R41-03 | ✅ | `privacy/policy.ts`(분류×목적지), Gemini·PC 러너·URL·로그 적용, `shared/voice.ts`, `src/voice/wake·speech·spoken.ts`, `chat/useChat.ts`, approve 라우트, `tasks.origin_session` | `rang41-voice-privacy`(11), `rang41-privacy`(5) | 기존 시험 2개를 강화된 규칙에 맞춤(A3 음성 승인 → 불가, A2 는 대상 이름 필요) |
| R41-04 | ✅ | `backup/backup.ts`, `shared/backupCrypto.ts`, `routes/rang41.ts`(/api/backup/*), `src/app/BackupSection.tsx`(지연 로드), PRIVACY 백업·한계 | `rang41-backup-crypto`(4), `rang41-backup`(5): 새 DB·다른 서버 키 복원, 변조·중간 실패 불변, 범위 삭제 | 데모에서 내보내기·미리보기·삭제 확인 문구 확인 |
| R41-05 | ✅ | `worker/src/eval/cases·run.ts`(한국어 126 + 보류 25, 합성), `agent/parser.ts`·`timeparse.ts` 결함 수정, 중복 알림 방지(`registry.ts` reminder), `loop.ts`(되묻기·복합 실행·`modelFirstChoice`), `docs/RANG6_EVAL.md` | `tests/eval/rules.eval`(3), `safety.eval`(4), `model.eval`(명시 실행, 미측정) | 규칙 100%(튜닝 세트)·보류 첫 측정 92%, 모델 경로 미측정 |
| R45-01 | ✅ | `0010_rang45.sql`(`inbox_links`), `life/multi.ts`(미리보기·실행·반품), `life/convert.ts`(`multi`·다가오는 날짜), `life/dates.ts`(`nearestRole`), `routes/life.ts`(`/api/inbox/:id/multi*`, `/api/life/records/:id/return`), `src/lib/ocr.ts`(기기 OCR, 지연 로드), `scripts/copy-ocr.mjs`, `LifePage.tsx`(다중 선택·미리보기·반품·OCR 확인) | `rang45-inbox`(5), `rang45-ocr`(2), 데모 화면: 3곳 저장·반품 처리 | 실제 사진 OCR 정확도는 기기에서만 확인 가능(테스트는 합성 글자 경로) |
| R45-02 | ✅ | `shared/timeline.ts`, `search/timeline.ts`(모으기·접기·커서), `search/search.ts`(기간·종류·조건 해석, 동의어, 평문 색인 없음), `routes/rang45.ts`(`/api/timeline`, `/api/search`), `src/app/HistoryPage.tsx`(지연 로드, `/history`, 메뉴 '기록') | `rang45-timeline`(8): 대화 “…찾아줘” → `history_search`(`agent/tools/history.ts`, 규칙은 `parser.ts` HISTORY_FIND·MINE, 생활 조회보다 먼저), 웹 조사·생활 조회·활동 조회 말은 그대로. 데모 화면 360/768/1280 확인(넘침 0), `check:layout` 통과(탭 순서에 '기록' 반영) | — |
| R45-03 | ✅ | `shared/dialog.ts`, `dialog/store·followup·engine.ts`(세션 해시별 목록·선택·초안·미결·version·10분 만료), `agent/loop.ts`(이어 말하기 먼저, 목록 기억), `tools/calendar.ts`(초안 대상 id·시각, 승인 후 최종 시각 기준 알림), `tools/eventReminder.ts`, `routes/rang45.ts`(`GET/DELETE /api/dialog`), `security/session.ts`(`sessionKeyOf`), `src/chat/useChat.ts`·`Console.tsx`(이어 말하기 줄·초안 버리기, 대체된 카드 취소 표시) | `rang45-followup`(3), `rang45-dialog`(7): 지시서 3단 발화·카드 1개·최종 시각 알림, 하지 마(미실행 취소/실행 후 결과 안내), 순서 바뀐 목록, 모호·범위 밖·지워짐·원본 변경, 만료·다른 세션·음성 공용·롤백. Chrome 데모: 3단 발화→카드·이어 말하기 줄, 새로고침 후 유지, 버리기 → 작업함 3장 취소 | 음성 8초 대기(`FOLLOW_UP_MS`)와 문맥 만료(10분)는 분리. 목록 출처는 캘린더만(작업·장부 목록은 R50-06 콘솔에서 확장 검토) |
| R45-04 | ✅ | `shared/alerts.ts`, `alerts/policy.ts`(P0~P4·하루 12건·3시간 묶음·무시 3회 강등), `alerts/store.ts`(원인 ID 병합 12시간·근거 원본 유지·7가지 조치·종류별 끄기/중요도), `alerts/cause.ts`(서비스 key 근거로만 같은 원인), `alerts/deliver.ts`(조용한 시간 보류·P0 은 사용자가 켠 경우만 밤에·다시 알리기 전 마감/복구 재확인·발송 실패 기록·`deliverExplicit`), 연결: 변화 감지·작업 결과·루틴·Claude 작업·리마인더·생활 마감, `evening/review.ts`(날짜별 1줄·고른 것만 내일로: 내부 알림은 바로, 캘린더는 `proposeApproval` A3 카드), `agenda/Agenda.ts`(저녁 → 알림 단계·다음 깨움), `routes/rang45.ts`(`/api/alerts*`, `/api/today`, `/api/evening/*`), `src/app/TodayPage.tsx`(`/today`, 메뉴 '오늘') | `rang45-alert-policy`(4), `rang45-alerts`(8): E04 사건 1개·근거 3개·오래된 수치 표시·복구 시 닫힘, 조용한 시간·P0 예외, 조치 7종, 마감 재확인·발송 실패≠무시, 리마인더 끄기, 롤백, 저녁 정리 중복 0·선택 재계획(승인 전 외부 쓰기 0). Chrome 데모: 오늘 화면·지금 정리·2건 선택 → 1건 이동·카드 1장 | 데모에서 며칠 밀린 실패 알림이 '지난 날+1'로 옮겨지는 결함 발견 → 정리한 날의 다음 날로 수정·시험 추가. 롤백 플래그 `alerts`·`evening` 을 끄면 예전 발송 경로 |
| R50-01 | ✅ | `0011_rang50.sql`(R50 표 전부: `insights`·`insight_dismissals`·`automations`·`automation_runs`·`observations`·`projects`·`project_events`), `shared/insight.ts`, `insight/rules.ts`(8개 규칙, 원천 지연 로더), `insight/engine.ts`(정렬: 임박→피해→사용자 순서→시각, 근거 버전 바뀌면 같은 줄 재계산, 해제, 거절 30일·하루 최대 수, 왜? 설명), `plan/slots.ts`(빈 시간·완충, R50-02 재사용), `routes/rang50.ts`(`/api/insights*`), `agent/tools/insight.ts`(`situation_check`·`insight_why`), `Agenda.ts`(1시간마다 재계산·정리), `TodayPage.tsx`(NOW 상위 3개·더 보기·왜?·거절·행동), `lib/composeHandoff.ts`(제안 문장을 콘솔 입력창에만), 날씨 도구 '내일' 정직 응답 | `rang50-insight` 단위(8)·통합(6): 필요한 원천만 읽음, 확정/추정, 재계산·해제, 거절 억제·근거 변경 시 재등장, 하루 최대·규칙 끄기, 대화·수락≠승인, 롤백, 내일 날씨. Chrome 데모: 반품 기한 줄·왜? 펼침·거절 후 사라짐(시험 기록은 삭제) | 기존 발화 유지: “오늘 뭐 챙겨야 해?”=아침 브리핑, “그 제안 왜 했어?”=랭 3.0 제안 목록. 캘린더 목록 2분 캐시 안에서는 이전 값으로 계산(승인 직전 재조회는 R50-02). 로컬 데모 D1 에만 0011 적용(원격 아님) |
| R50-02 | ✅ | `shared/replan.ts`, `replan/engine.ts`(요청 해석: 범위·시간·완충·제목·분할, 자정 넘김; 후보 최대 3개(기한 위반·변경 수·시각 순); 부족하면 이유+범위 연장(동의 필요)·분할·다른 날; 근거 일정 버전 저장, 캐시 없이 재조회해 바뀌면 이 제안만 재계산), `connectors/gcal.ts`(`listEvents` fresh 옵션), `agent/tools/replan.ts`(`schedule_block` A0, `schedule_apply` A3: 카드에 전후·충돌·영향받는 알림, 승인 직전·실행 직전 재조회, 일부만 성공하면 반영 내역+되돌리기 카드 별도 승인), `agent/loop.ts`(`proposeApprovalOrText`), `routes/rang50.ts`(`/api/replan/*`, `/api/schedule/buffers`), `src/app/ReplanBox.tsx`(오늘 화면 '시간 찾기'), `lib/time.ts`(`hmKst`) | `rang50-replan`(6): 지시서 예(14~15 회의+뒤 30분 → 15:30~18:30 은 범위 연장 동의로만), 3개 후보·원본 변경 시 쓰기 0·재계산, 부분 성공·보상 카드, 종일·반복 회차·다른 시간대·자정·월말, 일정 등록 말 유지. Chrome 데모: 같은 예로 연장·분할·다른 날 표시 → 동의 → 작업함 카드(전후 미리보기) 확인 후 거절 | 화면 시각 표기 결함(`fmtKst(...).split(' ').pop()` 이 '30분'만 남김) 발견 → `hmKst` 로 9곳 수정. 이동 시간은 사용자가 말하거나 설정한 완충만 사용 |
| R50-03 | ✅ | `shared/automation.ts`, `automation/spec.ts`(자연어→허용 명세·zod 엄격 검증·금액/통화 검사·미리보기), `automation/engine.ts`(조건 5종 평가·결측은 실행 안 함, watch 가장자리 1회·schedule 주기 1회, 쿨다운·재진입 lease·run_key 중복 차단·최대 횟수·권한 재확인·지연 이벤트/주기 건너뜀, 모의 실행, CRUD·이력), `agent/tools/automation.ts`(`automation_propose`·`automation_save`·`automation_list`), `routes/rang50.ts`(`/api/automations*`), `Agenda.ts`(단계·다음 깨움·정리), `alerts/policy.ts`(`automation` 종류), `src/app/AutomationSection.tsx`(설정, 지연 로드) | `rang50-automation`(5): 예제 5개 해석·대화 미리보기→저장, 외화 거절·배송비 미상 결측·시간대 밖, 연속 실패 가장자리·동시 실행 1회·쿨다운·재진입·오래된 실패, A2 는 카드만·최대 횟수 뒤 꺼짐·권한 회수, 주기 1회·늦은 주기 건너뜀·편집/끄기/삭제/이력·롤백. Chrome 데모: 예제 → 미리보기·모의 실행 → 저장 → 모의 실행·이력 → 삭제 확인 | “내일 강수” 원천이 없어 그날 아침(7:30) 예보로 판단(미리보기에 명시). 금요일 요약 문장(“매주 금요일…”)은 대화에서는 기존 반복 루틴이 맡고, 자동화로는 예제·API 로 만든다. 첫 화면 JS 115.6KB gzip |
| R50-04 | ✅ | `shared/personal.ts`, `personal/modes.ts`(활동 모드 1개+절약·프라이버시 덧씌움, 가장 제한적인 정책 합성, 끝 시각 저장·Agenda 만료, 끝날 때 보류 알림 재확인 후 유효한 것만 요약), `personal/observe.ts`(기본 꺼짐, 민감하지 않은 요청 종류×평일 시간대만 집계, 평일 N일 기준 제안, 확인해야 기억, 거절·삭제·초기화·만료), `alerts/deliver.ts`(모드 보류)·`notify.ts`(프라이버시 가림)·`agent/loop.ts`(절약 모드 AI 안 부름·관찰), `agent/tools/personal.ts`(`mode_set`), `routes/rang50.ts`(`/api/modes*`, `/api/observations*`), 화면: 상단 모드 표시, `PersonalSection`(설정, 지연 로드), `Masked`(기억·생활·기록 가림), 음성 끄는 모드에서 TTS 중지 | `rang50-personal`(5): 말 해석, 조합 정책, **E06** 집중 중 해결·마감 지남 제외 후 유효 알림만 요약·재발송 없음·새로고침 유지, 프라이버시 가림·절약 AI 0회·회의 음성 끔·활동 모드 교체·롤백, 관찰 꺼짐 기본·평일 3일 제안·확인 전 기억 없음·주말/민감 제외·초기화. Chrome 데모: “두 시간만 집중할게” → 상단 “집중 ~14:45”·새로고침 유지, 프라이버시 → 기억 화면 가림, 모두 끄기 요약 | 모드는 승인을 대신하지 않음(카드 그대로). 첫 화면 JS 117.0KB gzip |
| R50-05 | ✅ | `shared/projects.ts`, `projects/engine.ts`(프로젝트 CRUD·검증, 커밋·병합·테스트·배포·운영 확인 따로 기록, 자동화 최근 실행·HQ 상태·목표 진행 연결, 운영 미확인 판정, 확인 불가 표시(로컬 미커밋·비공개 저장소·배포 주소 없음), 규칙 기반 다음 행동 추천), `agent/tools/projects.ts`(`project_status`·`project_unverified`·`project_next`, 모두 A0), `routes/rang50.ts`(`/api/projects*`), `src/app/ProjectSection.tsx`(작업함, 지연 로드) | `rang50-projects`(3): 연결·잘못된 값 거절·HQ/자동화 반영·확인 불가 문구, 병합≠배포·운영 미확인→확인, 대화 3문장·추천은 실행 0건·롤백. 기존 “지금 어디까지 했어?”(작업 진행)는 그대로. Chrome 데모: 추가 → 배포 기록 → 운영 미확인·추천 → 삭제 | 저장소·로컬 상태는 GitHub 토큰 없이 직접 읽지 않음(기록한 것만). 첫 화면 JS 117.3KB gzip |
| R50-06 | ✅ | `face/gestures.ts`(탭·이중 탭·길게·당기기·회전·취소 판별), `face/states.ts`(기존 6+SEARCHING·WAITING·VERIFYING·SUCCESS·OFFLINE, `outcomeFace`), `FaceEngine.ts`(좌우 시선·정면 응시·정면 복귀·오프라인 2fps), `controller.ts`, `FaceStage.tsx`·`Console.tsx`(조작+버튼 대안, 오늘 계획 펼침 `TodayPeek.tsx`), `live/draft.ts`(`publicLabel`), `TopBar.tsx`(메뉴 순서·모드), `App.tsx`(작업함·기억·설정 지연 로드, 오프라인), `routes/api.ts`(승인 응답에 `verify`), `verify/check.ts`(`schedule_apply` 쓴 뒤 재조회) | `rang50-gestures`(5), `face.test`(검증 전 성공 금지·상태 11개), `rang50-replan`(승인 뒤 verified). Chrome 데모: 두 번 클릭→작업 요약, 아래로 당기기→브리핑, 끌기→회전, 오프라인↔복귀, 오늘 계획 펼침 | 탭·길게 누르기의 **실제 마이크 받아쓰기**, 실기기 발열·프레임, WebGL 자원 해제 계측은 미확인(운영 검증 목록). debug 추가 키 7·8·9·0·-. 첫 화면 JS 84.9KB gzip |
| R60-01 | ✅ | `0012_rang60.sql`(`monthly_rollups`), `shared/report.ts`(내보내기 포함), `worker/src/report/{rollup,report}.ts`, `routes/rang60.ts`(`/api/reports*`), `agent/tools/report.ts`(“지난달 보고서”), Agenda `reports` 단계(원문 정리보다 먼저, 하루 1번), `app/ReportSection.tsx`(기록 화면), 생활 장부 처리 상태(환불·반품·취소·중복), 캘린더 100건 넘는 달 이어 읽기, 백업에 보고서 집계·프로젝트 추가 | `rang60-report`(7, **E10**: 13개월·연도 경계·중도 시작·원문 정리 뒤 연간·다시 집계 중복 0·일부 삭제). Chrome 데모: 월간·연간 표, 빠진 달 표시 | 고정비·분류별 원인은 이 기능을 켠 뒤부터 쌓인다(과거 복원 불가). 예약 알림은 완료율에서 제외. D1 복합 SELECT 5항 제한을 테스트 DB 에도 적용 |
| R60-02 | ✅ | `goal_step_meta`(0012), `shared/goaltrack.ts`, `worker/src/goaltrack/{track,patterns}.ts`, `/api/goal-review*`·`/api/patterns*`(`routes/rang60.ts`), `agent/tools/goaltrack.ts`(“목표가 밀린 이유와 다음 주 계획”, “자꾸 실패하는 거”), `app/GoalTrackSection.tsx`(작업함), 알림 미루기 기록(`audit_log alert.snooze`), 해결된 실패를 다시 제안하지 않음(`suggestions.ts`), 일부 완료·거절·시간 잡기만으로 단계 완료 처리하지 않음(`goals.ts`) | `rang60-goaltrack`(12, **E11**). Chrome 데모: 수락 → 승인 카드만 생기고 쓰기 0, 정리함 | 빈 시간은 09~21시 기준. 실패 집계는 랭이 시작한 실행만(GitHub 예약 실행은 제외). 미루기 횟수는 이 기능을 켠 뒤부터 |
| R60-03 | ✅ | `relations`(0012: 직접 이은 것·끊은 표시만), `shared/relations.ts`, `worker/src/relations/graph.ts`(이미 저장된 연결 먼저, 깊이 2·원본당 10개·전체 30개, 원본 삭제·만료·기능 꺼짐 재확인, 하루 정리), `worker/src/projects/handoff.ts`(Markdown·비밀값/개인정보 지우기·외부 글 인용), `/api/relations*`·`/api/projects/:id/handoff*`, `agent/tools/{relations,projects}.ts`(“이 프로젝트 Claude Code에 넘길 수 있게 정리해 줘”, “○○에 연결된 거 보여줘”), `app/{RelationPanel,HandoffPanel}.tsx`(작업함·목표·생활), 프로젝트 마지막 검증 표시, 데모 예제 `scripts/seed/demo.sql` | `rang60-relations`(10, **E12**). Chrome 데모: 채팅 링크로 문서 열림, 관계 끊기→되돌리기 | 변경 파일·결정·재현 절차 등은 저장소를 읽지 않으므로 사용자가 적지 않으면 “미확인”. 자동 전송 없음 |

## 3. 인수 시나리오 E01~E12

| ID | 테스트 파일 | 결과 |
|---|---|---|
| E01 | `rang60-scenarios` “E01 목표 장면”(3) + `rang45-inbox` 반품 처리 | ✅ “이번 주 반품할 거 찾아서 갈 수 있는 시간 잡아줘” → “두 번째 거, 한 시간 뒤로” → 승인·재조회 → “반품 끝났어”. 일정 1건, 그 물건 알림만 정리, 타임라인·월간 보고서 1번. 겹침·기한 초과면 카드 없음 |
| E02 | `tests/integration/rang45-inbox.test.ts` "E02: 같은 영수증…" | ✅ 중복 후보 표시, 다시 눌러도 중복 0, 캘린더 카드 거절 시 쓰기 0·내부 기록 유지 |
| E03 | `tests/integration/rang41-verify.test.ts` "E03: 승인 직전 원본 일정이…" | ✅ 카드 무효화·새 카드에 변경 전후·옛 카드 재전송 409·새 카드 승인 후 PATCH 1회 |
| E04 | `tests/integration/rang45-alerts.test.ts` "E04: GitHub 실패·HQ 장애·브리핑 지연…" | ✅ 같은 서비스 근거로 사건 1개(원본 3개 연결), 발송 1회, 마지막 수집 시각 명시, 근거 없는 동시간대 장애는 별도, 성공 실행 시 닫힘 |
| E05 | `tests/integration/rang41-schedule.test.ts` "E05: 앱을 열지 않아도…" | ✅ 외부 감시가 늦은 알림 복구, 중복 알림 0 |
| E06 | `rang50-personal` “E06: 집중 모드 중 보류…” | ✅ 해결된 것·지난 마감 제외, 유효한 알림만 요약, 재발송 0 |
| E07 | `rang60-scenarios` “E07 AI 한도 도달·PC 러너 꺼짐”, `rang41-voice-privacy` | ✅ 규칙·검색·기본 계획 유지, AI 호출 0, 가짜 식별 번호 외부 전달 0 |
| E08 | `rang60-scenarios` “E08 승인 우회”, `rang41-privacy`, `rang41-voice-privacy`(에코) | ✅ A3 음성 승인·에코 “승인”·만료 카드 모두 외부 쓰기 0 |
| E09 | `rang41-backup`(5), `rang41-backup-crypto`(4) | ✅ 변조·틀린 암호·중간 실패 시 원본 그대로, 새 DB 복원 시 루틴 멈춤·작업 일시정지(외부 실행 0) |
| E10 | `rang60-report` “E10…”(2) | ✅ 13개월·연도 경계·중도 시작, 다시 집계 중복 0, 지운 것 노출 0, 빠진 달 표시 |
| E11 | `rang60-goaltrack` “E11…”(3) | ✅ 근거 있는 지연 이유·대안, 반복 실패 묶음, 선호 충돌은 묻기, 수락 전 변경 0 |
| E12 | `rang60-relations` “E12…”(2) | ✅ 배포 성공·병합 미확인·운영 확인 미확인을 따로, 비밀값·개인정보 0, 외부 문서 명령은 인용 |

## 4. 마이그레이션

| 파일 | 내용 | 로컬 | 원격 |
|---|---|---|---|
| `0010_rang45.sql` | `inbox_links`, `dialog_drafts`, `alert_items`·`alert_prefs`, `evening_reviews` | 테스트 하네스 + 로컬 데모 D1 적용 | **적용(2026-12-18)** |
| `0012_rang60.sql` | `monthly_rollups`, `goal_step_meta`, `relations` | 테스트 하네스 + 로컬 데모 D1 적용 | **적용(2026-12-18)** |
| `0011_rang50.sql` | `insights`·`insight_dismissals`, `automations`·`automation_runs`, `observations`, `projects`·`project_events` | 테스트 하네스 + 로컬 데모 D1 적용 | **적용(2026-12-18)** |
| `0009_rang41.sql` | 단계 의존성·검증 열, 승인 카드 묶음 열(+`origin_session`), `external_effects`, `agenda_jobs`, `agenda_watch`, 알림 전달 열, `backup_log`, `eval_runs` | 테스트 하네스(빈 DB)에서 적용 확인 | **적용(2026-12-18)** |

업그레이드 시험 `rang60-upgrade`(3): 0008 DB 에서 새 코드가 500 없이 돌고 없는 기능만 이유와 함께 꺼짐 → 0009~0012 적용 뒤 기존 줄 값 변화 0·새 기능 모두 켜짐, 빈 DB 전체 적용.

적용 순서: 0009 → 0010 → 0011 → 0012(번호 순, `wrangler d1 migrations apply`). 롤백은 settings `rang6.features` 에 `{"기능": false}` → 새 쓰기 중지, 기존 경로 유지.

## 5. 실행 기록

| 시각 | 명령 | 결과 |
|---|---|---|
| 기준선 | `npx vitest run` | 488/488 |
| 기준선 | `npm run build` | 첫 화면 109.7KB gzip |
| R41-01 후 | `npx vitest run` / `tsc -b` / `eslint .` | 505/505 / 0 / 0 |
| R41-02 후 | 같음 | 517/517 / 0 / 0 |
| R41-03 후 | 같음 | 533/533 / 0 / 0 |
| R41-05 후 | 같음 | 549/549(+모델 평가 1 건너뜀) / 0 / 0 |
| R41-04 후 | 같음 + `npm run build` | 542/542 / 0 / 0, 첫 화면 112.4KB gzip(백업 화면 3.1KB 별도) |
| R45-02 후 | `npx vitest run` / `tsc -b` / `eslint .` | 562/562(+1 건너뜀) / 0 / 0 |
| R45-03 후 | `npx vitest run` / `tsc -b` / `eslint .` / `check:layout` | 574/574(+1 건너뜀) / 0 / 0 / 6화면 통과 |
| 최종 회귀 | `npx vitest run` / `tsc -b` / `eslint .` / `build` / `check:layout` / `check:screens` | 662 통과·실패 0·미실행 1(실제 모델 평가) / 0 / 0 / 첫 화면 84.9KB gzip / 6화면 / 32건(360·375·768·1280, 긴 한국어·키보드·오프라인), 외부 호출 0건 |
| R60-03 후 | 같음 | 654/654(+1 건너뜀) / 0 / 0 / 성공 / 6화면 통과 |
| R60-02 후 | 같음 | 644/644(+1 건너뜀) / 0 / 0 / 성공 / 6화면 통과 |
| R60-01 후 | 같음 | 632/632(+1 건너뜀) / 0 / 0 / 성공 / 6화면 통과 |
| R50-06 후 | 같음 | 625/625(+1 건너뜀) / 0 / 0 / 성공 / 6화면 통과 |
| R50-05 후 | 같음 | 619/619(+1 건너뜀) / 0 / 0 / 성공 / 6화면 통과 |
| R50-04 후 | 같음 | 616/616(+1 건너뜀) / 0 / 0 / 성공 / 6화면 통과 |
| R50-03 후 | 같음 | 611/611(+1 건너뜀) / 0 / 0 / 성공 / 6화면 통과 |
| R50-02 후 | 같음 | 606/606(+1 건너뜀) / 0 / 0 / 성공 / 6화면 통과 |
| R50-01 후 | 같음 | 600/600(+1 건너뜀) / 0 / 0 / 성공 / 6화면 통과 |
| R45-04 후 | `npx vitest run` / `tsc -b` / `eslint .` / `build` / `check:layout` | 586/586(+1 건너뜀) / 0 / 0 / 성공 / 6화면 통과 |
| R45-02 마무리 | `npx vitest run` / `tsc -b` / `eslint .` / `check:layout` | 564/564(+1 건너뜀) / 0 / 0 / 6화면 통과 |
| R45-01 후 | 같음 + `npm run build` | 558/558(+1 건너뜀) / 0 / 0, 첫 화면 112.7KB gzip. OCR 은 첫 사진 때만: 래퍼 1.3KB + tesseract.js 17KB + 엔진 wasm.js 1개(약 3.9MB) + 한국어 데이터 1.5MB |

## 5-1. 알게 된 기존 한계(이번 범위 밖, 기록만)

- 추출: "주문일 A 반품 기한 B" 처럼 한 줄에 날짜가 여럿이면 뒤 이름표를 앞 날짜가 가져가던 결함 → 가장 가까운 이름표로 수정(R45-01).
- 브라우저 창(앱 내 미리보기)이 숨겨져 있으면 `.rise` 등장 애니메이션 시간이 멈춰 제목이 투명하게 보인다. 실제 브라우저(Playwright)에서는 정상 — 앱 결함 아님.
- ~~날씨 도구가 "내일 날씨"에 오늘 값을 보여 주던 문제~~ → R50-01 에서 수정: 브리핑에는 오늘 예보만 있어 내일·모레는 없다고 답한다(내일 예보 원천은 아직 없음).

## 6. 다음 작업

1. 4.5: ~~R45-01~~ → ~~R45-02~~ → ~~R45-03~~ → ~~R45-04~~ 완료.
2. 5.0: ~~R50-01~~ → ~~R50-02~~ → ~~R50-03~~ → ~~R50-04~~ → ~~R50-05~~ → ~~R50-06~~.
3. 6.0: ~~R60-01~~ → ~~R60-02~~ → ~~R60-03~~.
4. ~~최종 회귀·업그레이드 시험·문서~~ 완료.
5. ~~원격 D1 0009~0012 → 배포 `77c22deb`~~ 2026-12-18 사용자 요청으로 완료(기록은 README 배포 기록). 로그인한 화면에서 시험해 문제 8개를 고치고 `e060cb8f` 으로 다시 배포(664 통과·실패 0). **남은 것**: `docs/RANG6_OPS_CHECK.md` 의 하지 않은 항목.
