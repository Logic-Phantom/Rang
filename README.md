# 랭 (Rang)

나를 아는 개인 비서. 검은 화면 위의 흑백 액체 크롬 두상이 듣고, 생각하고, 일하고, 말한다. 표면의 등고선이 계속 흐르고, 픽셀이 흩어졌다 다시 조립되며, 손으로 잡아 돌릴 수 있다.
아침 브리핑·고정비·시세·청약·HQ 상태를 묻고, 리마인더를 맡기고, 위험한 일은 승인 카드로 확인받는다. **월 0원(무료 등급만)** 을 목표로 한다.
**Rang 2.0**: 하루 동안 생긴 중요한 변화를 알아채고, 오늘 할 일을 제안하고, 승인한 자동화가 실제로 성공했는지 끝까지 추적한다.
**Rang 3.0**(2026-12-17 운영 배포 `382fc29c`): "이거 처리해 줘" 한 번이면 작업으로 보관하고, 기존 도구로 단계별 실행하고, 중간에 멈추거나 묻고, 승인을 받고, 결과까지 알려 준다. 자세한 것은 아래 [Rang 3.0](#rang-30-자율-개인-에이전트).

![로그인 1280](docs/shots/layout/after/1280-login.png)

| 콘솔 | 생각 중 | 잡아 돌리기 | 휴대폰 |
|---|---|---|---|
| ![](docs/shots/layout/after/1280-console.png) | ![](docs/shots/chrome/1280-thinking.png) | ![](docs/shots/chrome/drag-spin.png) | ![](docs/shots/layout/after/360-console.png) |

## 무엇을 하나
- **얼굴 콘솔**: three.js 크롬 두상(머리 스캔 CC BY 3.0) + 뒤통수·옆머리 등고선 + 픽셀 조립. 상태 6종(대기·듣는 중·생각 중·작업 중·말하는 중·경보), 시선 추적, "랭아" 부르면 돌아보기, 마우스·손가락으로 잡아 돌리기. 글자는 두상 위에 겹치지 않는다.
- **대화**: 규칙 파서가 먼저 처리(0뉴런) → 일반 상식만 Gemini → 나머지는 Workers AI 함수 호출(최대 4스텝). 답변의 숫자·링크는 근거가 있어야 나간다.
- **도구 41개**(2.0 까지 32개 + 3.0 9개): 오늘 브리핑, 날씨, 고정비, 시세(SOX·보유 종목), 청약, HQ 상태, 리마인더, 기억 제안·회상, 워크플로 재실행(승인), 핸드오프, 통화 대본, 조사, 도움말 + Rang 2.0 의 아래 기능들.
- **실행 추적**(2.0): 재실행을 승인하면 "요청 접수"에서 멈추지 않고 GitHub run 을 찾아 성공·실패·실패 단계까지 확인한다. 실패하면 중요 변화로 알리고 다시 시도 승인 카드를 제안한다.
- **오늘의 실행 계획**(2.0): "오늘 할 일 정리해 줘" → 가장 중요한 일 3개·일정·놓치기 쉬운 일·확인이 필요한 항목. 규칙만으로 만든다(AI 0회). 콘솔을 열면 먼저 보여 준다.
- **변화 감지**(2.0): 자동화 실패 전환·새 장애·고정비 급증·시장 급변·청약 마감/변경·연결 만료를 감지. 중요한 것은 바로, 나머지는 3시간마다 묶어서, 조용한 시간에는 미뤄서 나에게만 알린다.
- **Google 캘린더**(2.0): 일정 보기·빈 시간·만들기·바꾸기·지우기(쓰기는 모두 A3 승인, 카드에 보인 시각 그대로 실행). **운영 연결됨**(2026-12-16, 기본 캘린더 읽기 확인). 설정 방법은 [SETUP 3-1](docs/SETUP.md).
- **반복 루틴**(2.0): "평일 퇴근 시간에 운동 가라고 알려줘", "매주 월요일 9시에 지난주 자동화 결과 정리해 줘". 나에게만 알린다.
- **조사 2.0**: 준 URL 최대 5개를 안전하게 읽어(내부망 차단·리다이렉트 재검사·크기·시간 제한, 페이지 속 지시문 무시) 9개 섹션 보고서로 비교. 웹 전체 검색은 하지 않는다(유료라서).
- **승인 정책 A0~A4**: 읽기는 바로, 재실행·외부 쓰기는 카드로 승인, 결제·비밀번호·인증번호·남에게 메시지는 항상 거절.
- **기억**: 랭이 "기억할까요?" 카드를 띄우고 승인한 것만 저장. 화면에서 수정·삭제·고정. 2.0: 분류·중요도·만료일, 중복은 새로 만들지 않고 충돌("오이 좋아해" ↔ "오이 싫어해")은 바꿀지 묻는다, 조사 붙은 말 검색.
- **알림**: Durable Object 알람 하나 → 페이로드 없는 웹 푸시 / 카카오 "나에게 보내기". 리마인더·루틴·실행 확인·변화 감지도 같은 알람이 처리한다.
- **나에 대해**: 포트폴리오·기술 블로그·GitHub 공개 저장소·지난 브리핑/HQ 기록을 6시간마다 모아 “내가 만든 앱 뭐 있어?”, “내 블로그에 MCP 글 있어?”에 답함(D-29, 설정 → 내 정보 출처).
- **Claude 맡기기**: 랭 데이터로 답할 수 없는 질문은 PC 러너(`npm run runner`)가 켜져 있으면 이 PC 의 Claude Code 가 웹에서 찾아 대화창에 바로 답함(크롬 모드는 A3 승인). 꺼져 있으면 claude.ai 에서 바로 묻는 링크(D-28).
- **음성**: 마이크 길게 누르기, 앱이 열려 있을 때 웨이크워드 “랭”, 음성으로 물으면 음성으로 답(TTS 입 모양 연동). 답한 뒤 8초 동안은 “랭” 없이 이어 말하기, 음성으로 만든 승인 카드는 “승인”/“거절”로 처리(A1~A3, 2분 안, D-26).
- **PWA**: 홈 화면 설치, 앱 셸 오프라인.

## Rang 3.0 자율 개인 에이전트
기존 기능·API·DB 표·승인 구조는 그대로 두고 **추가만** 했다. 유료 API·VM·브라우저 실행기 없음(월 0원 유지).
- **Task Engine**: 여러 단계 요청을 `agent_tasks`/`agent_task_steps` 에 저장한다. 상태 11종(초안·계획 중·승인 대기·대기열·실행 중·확인 필요·멈춤·완료·실패·취소·만료), 단계마다 체크포인트, 한 번에 최대 4단계(나머지는 Agenda 알람이 5초 뒤 이어 함), 같은 요청은 멱등 키로 하나만. 계획은 규칙 템플릿 7개가 먼저, 그다음 Workers AI(절약 모드면 안 씀), 결과는 레지스트리·위험도·입력 스키마로 다시 검증.
- **승인 연결**: 외부에 영향을 주는 단계(A2·A3)는 **기존 승인 카드**를 그대로 만든다. 카드 내용과 실행 인자를 해시로 묶어, 다르거나 24시간 지나거나 작업이 멈춤·취소면 실행하지 않는다. 거절하면 그 단계만 건너뛴다. 끊긴 외부 쓰기 단계는 다시 실행하지 않고 사용자에게 묻는다.
- **사용자 개입**: 대화·음성·작업함에서 멈추기·이어 하기·취소·실패한 단계부터 다시·건너뛰기·다음 단계·직접 완료. 작업이 여러 개면 "어떤 작업을…? 1번/2번"으로 묻는다. "다음 단계 진행해"는 승인을 대신하지 않는다.
- **커넥터 허브·권한**: 서비스 10개(캘린더·GitHub·MorningBrief·HQ·카카오·웹 푸시·웹 읽기·PC 러너·내 정보·AI)와 동작별 허용/매번 승인/거부, 만료·한 번만 허용, 끄기·회수. 기존 A0~A4 보다 넓어질 수 없다(A3 는 허용 불가, A4 는 항상 차단). 커넥터 하나의 오류는 그 커넥터만 표시.
- **웹 실행**: TYPE A(공식 API)·B(공개 페이지 안전 읽기 — 기존 safeFetch)·C(로그인·결제·예약 확정은 사용자에게 넘김: 공식 링크·할 일·필요한 정보, 비밀번호·인증번호는 받지 않음). TYPE D(로컬 실행)는 만들지 않았다.
- **목표·선제적 제안**: 목표와 단계, 진행률은 끝낸 단계로만. 제안은 규칙(목표 정체·마감 임박·작업 오래 대기·자동화 반복 실패·고정비 변화·오래된 승인 카드)으로만 만들고, 근거를 함께 보여 준다. 거절한 조건은 30일 동안 다시 제안하지 않고 하루 최대 수를 지킨다. 수락하면 작업으로 바뀐다.
- **활동 기록·자기 진단**: 무엇을 했는지 가린 요약으로 90일 보관("오늘 네가 실행한 일 보여 줘"). "랭 상태 점검해 줘" → Workers·D1·DO·알람·AI·캘린더·GitHub·HQ·브리핑·카카오·푸시를 정상/저하/연결 안 됨/오류/확인 불가로. 비밀값은 보이지 않고 위험한 복구는 하지 않는다.
- **화면**: 작업함에 AGENT TASKS(필터·상세·제어)·SUGGESTIONS·ACTIVITY, 설정에 작업 알림·연결된 서비스·목표·선제적 제안·시스템 상태, 콘솔 판독값 줄에 진행 중·확인 필요·제안·시스템 이상(있을 때만). 대화 안에 작업 카드.
- **운영 반영 전 필요한 것**: 원격 D1 에 `0006_rang3.sql` 적용(새 표만) → 배포. 둘 다 사용자 승인 후([SETUP 4](docs/SETUP.md)). 마이그레이션 전에 코드가 먼저 배포돼도 기존 대화·승인·알람은 그대로 돈다(테스트로 확인).

## 바로 보기 (데모, 계정·비밀 불필요)
```powershell
npm install
npm run dev:demo
```
`http://localhost:5173` → 비밀번호 `demo`. 외부 호출 없이 픽스처로 동작한다. 얼굴만 보고 싶으면 `?debug=face`(키 1~6으로 상태 전환).

## 구조
```
src/face      얼굴 엔진(three.js 크롬 재질·스튜디오·합성 패스), 상태·품질·글리프 아틀라스
src/live      드래프트 레이어(커서 에이전트가 화면을 긋는다)
src/copy.ts   화면 문구 전부
src/app       화면: 콘솔 · 작업함 · 기억 · 설정 · 로그인
src/chat      SSE 스트림 → 메시지·얼굴 상태, 승인·기억 카드
src/voice     웨이크워드 · STT · TTS
worker/src    Hono API · 에이전트 루프 · 정책 · 볼트 · 근거 검사 · Agenda(DO) · 커넥터
shared        프론트·워커 공용 타입
tests         단위 · 한국어 발화 40개 + 2.0 발화 31개 + 3.0 발화 38개 회귀 · D1 통합
integrations  MorningBrief·AutoMateHQ에 "추가만" 한 코드 명세(2026-12-15 둘 다 병합·적용)
docs          HANDOFF · ARCHITECTURE · DECISIONS · PRIVACY · SETUP · DESIGN_CHECK · shots
```
**처음 보는 사람은 [docs/HANDOFF.md](docs/HANDOFF.md)부터**(구조·동작 원리·운영 런북·작업 기록·남은 일). 자세한 설계는 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), 프롬프트와 달라진 결정은 [docs/DECISIONS.md](docs/DECISIONS.md).

## 스택
Vite 8 · React 19 · TypeScript 6(strict) · three.js 0.187 · Cloudflare Workers(Hono 4, zod 4) · D1 · Durable Objects · Workers AI · Gemini(일반 질문만) · vitest. AutoMateHQ와 같은 뼈대.

## 검증 결과 (2026-12-17, 로컬, Rang 3.0)
| 항목 | 결과 |
|---|---|
| 작업 전 기준선 | vitest 13개 파일 **278/278**, `tsc -b`·`eslint .` 오류 0 |
| `npm test` (vitest) | 16개 파일, **378/378 통과**(기존 278 + 3.0 단위 25·통합 36·발화 39) |
| `tsc -b` · `eslint .` | 오류 0 |
| `npm run build` | 통과. 첫 화면 JS 102.8KB gzip(예산 120KB), 3D 청크 경고는 기존과 같음 |
| `npm run check:layout` | 로그인·콘솔 × 360·768·1280 통과 |
| 데모 서버 직접 확인 | 대화로 복합 요청 → 작업 등록·3단계 실행·결과 요약·작업 카드, 작업함 AGENT TASKS 상세, 설정 연결된 서비스(360px 가로 넘침 없음, `#connectors` 바로가기) |
| 운영 배포(사용자 요청) | 브랜치 `feat/rang-3.0` 커밋 → 원격 D1 `0006_rang3.sql`(대기 목록에 이것 하나) → 배포 `382fc29c`. 새 표 8개 확인, `/api/health` `ready:true`, 새 API 로그인 없이 401 |
| 운영 화면 시험(읽기만) | 알람이 새 코드로 다시 걸려 가벼운 진단 자동 실행. "이번 주 일정 확인하고 중요한 것만 정리해 줘" → 작업 등록·실제 캘린더 읽기·2/2단계 완료·작업 카드, "랭 상태 점검해 줘" → 12개 항목(저하: HQ 열린 장애 1·브리핑 1개 지연·웹 푸시 구독 0대), "지금 어디까지 했어?"·"오늘 네가 실행한 일 보여 줘", 작업함 AGENT TASKS·ACTIVITY, 설정 새 섹션 5개(가로 넘침 없음) |
| **운영 미확인** | 승인이 필요한 작업 단계의 실제 실행, 멈춤·재개 실사용, 목표·제안 실제 생성(6시간 주기), 작업 알림 수신, AI 계획, 음성 명령 |

## 검증 결과 (2026-12-16, 로컬, Rang 2.0)
| 항목 | 결과 |
|---|---|
| `npm test` (vitest) | 10개 파일, **226/226 통과**(기존 114 + 2.0 단위·통합·발화 112) |
| `tsc -b` · `eslint .` | 오류 0 |
| `npm run build` | 통과(3D 청크 크기 경고는 기존과 같음) |
| `npm run check:layout` | 로그인·콘솔 × 360·768·1280 통과 |
| 데모 서버 직접 확인 | 오늘 할 일 정리, 루틴 만들기→승인→설정 목록, 작업함 RUNS·CHANGES, 기억 화면, 콘솔 오류 없음 |
| 운영 배포 | [PR #2](https://github.com/Logic-Phantom/Rang/pull/2) 병합 → 배포 `f4928c95`, 원격 D1 `0002_rang2.sql` 적용(새 표 5개 확인), `/api/health` `ready:true` |
| 운영 Google 캘린더 | OAuth 연결(PKCE·`calendar.events`) → 설정 "연결됨", 대화 "내일 일정"·"이번 주 일정"이 실제 기본 캘린더를 읽어 답함 |
| **운영 미확인** | 실제 GitHub run 추적(다음 재실행 승인 때), 일정 만들기·바꾸기·지우기, 실제 웹 읽기, 변화 감지 알림 실제 발송 |

## 검증 결과 (2026-12-15, 로컬, 디자인 개편 후)
| 항목 | 결과 |
|---|---|
| `npm test` (vitest) | 7개 파일, **114/114 통과** (디자인 규칙 10개: 대비·유채색·글자 크기·반경·이모지 포함) |
| `tsc -b` · `eslint .` | 오류 0 |
| `vite build` | 첫 화면 JS 87.2KB gzip(예산 120) · 3D 청크 164.2KB gzip(예산 200) · CSS 5.4KB gzip · 머리 모델 405KB |
| `npm run check:layout` | 로그인·콘솔 × 360·768·1280: 얼굴-UI 겹침 0, 탭 순서 정상, 가로 넘침 없음 |
| fps | 실제 GPU(Intel Iris Xe 통합 그래픽): 높음 60fps·렌더 1.9ms, 중간 30fps(상한). SwiftShader+CPU 4배 감속은 9~11fps. **휴대폰 실기기 측정 아님** |
| 화면 확인(브라우저) | 콘솔·작업함·기억·설정·로그인, 휴대폰 메뉴·대화 시트·예시 질문 전송, 화면 전환, 잡아 돌리기 |

디자인 개편 기록: [docs/REDESIGN.md](docs/REDESIGN.md) · 점검표 [docs/DESIGN_CHECK.md](docs/DESIGN_CHECK.md) · 스크린샷 `docs/shots/layout/{before,after}`, `docs/shots/chrome`

## 배포 상태
- 주소: https://rang.dlacoaud96.workers.dev (D1 `rang` 생성·마이그레이션 완료)
- 등록된 비밀: `ADMIN_PASSWORD_HASH`, `RANG_ENCRYPTION_KEY`, `RANG_SHARE_KEY`(MorningBrief 저장소 비밀에도 같은 값), `RANG_LINK_SECRET`(automatehq Worker에도 같은 값), `RANG_READ_TOKEN`, `RANG_DISPATCH_TOKEN`, `GEMINI_API_KEY`, `VAPID_PRIVATE_KEY`, `KAKAO_REST_API_KEY`, `KAKAO_CLIENT_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` → `/api/health`가 `ready:true`
- HQ Service Binding 연결됨(`env.HQ` → automatehq)
- Workers AI 기본·대체·후보 모델 3개 모두 이 계정에서 호출되고 한국어 질문에 맞는 도구를 고르는 것 확인([D-04](docs/DECISIONS.md))

### 배포 기록 (2026-12-15)
| 순서 | 내용 | 결과 |
|---|---|---|
| 1 | 1단계 첫 배포 | 로그인·콘솔·API 동작, `ready:true` |
| 2 | 디자인 개편 [PR #1](https://github.com/Logic-Phantom/Rang/pull/1) 병합 → 배포 `770896b4` | 흑백 화면·잡아 돌리기·픽셀 조립. 배포본에서 모델·글꼴·정지 이미지 200, PC·휴대폰 로그인 화면 정상, 서비스 워커 등록 |
| 3 | [MorningBrief PR #1](https://github.com/Logic-Phantom/MorningBrief/pull/1) 병합 | `state` 브랜치에 `rang/latest.json.enc` 생성 확인(카톡 없이 강제 실행 1회) |
| 4 | [AutoMateHQ PR #3](https://github.com/Logic-Phantom/AutoMateHQ/pull/3) 병합 → HQ 배포 `c746706c` | 랭 전용 스냅샷 `/api/v1/rang/snapshot`, 비밀값 없으면 404 |
| 5 | `RANG_READ_TOKEN` 등록(fine-grained, MorningBrief 하나·Contents 읽기 전용·만료 없음) | 콘솔 판독값 5칸 모두 실제 값(날씨·고정비·SOX·청약·HQ) |
| 6 | 파비콘 교체 → 배포 `7c1505dc` | 흑백 픽셀 R(`public/favicon.svg`·`.ico`, `scripts/favicon.mjs`), 서비스 워커 캐시 `rang-shell-v2`(지운 글꼴 경로 정리) |
| 7 | 웹 푸시 VAPID 키 생성(개인키는 비밀, 공개키는 `wrangler.jsonc`) → 배포 | `/api/push/key`가 공개키를 준다. 휴대폰 실제 수신은 미확인 |
| 8 | `GEMINI_API_KEY` 등록(사용자 백업의 기존 키 재사용) | 키 유효, 랭 대화에서 일반 질문에 Gemini가 실제로 답함(provider gemini). 다른 프로젝트와 무료 한도를 같이 쓴다 |
| 9 | `RANG_DISPATCH_TOKEN`(`rang-dispatch`, 저장소 4개 Actions 읽기·쓰기, 만료 없음) + 운영 재실행 대상 4개(자비스·고정비·칩플리·청약) → 배포 `2cb9a54e` | MorningBrief는 재실행 대상에서 뺌(기본값으로 돌리면 카톡이 다시 감). 실제 재실행은 미확인 |
| 10 | 카카오 개발자 콘솔에 **새 앱 `랭`**(ID 1695728) 생성: 카카오 로그인 켬, Redirect URI `/api/kakao/callback`, `talk_message` 선택 동의 → 키 2개 등록 | 기존 앱 9개는 건드리지 않음 |
| 11 | 카카오 콜백 401 수정(SameSite=Strict 쿠키가 교차 사이트 복귀에 안 실림 → 콜백은 1회용 state로 검증) → 배포 `2190e533` | 테스트 114개 통과(콜백 통합 테스트 2개 추가). 카카오 연결 `connected:true`, 리프레시 토큰 만료 2027-02-13 |
| 12 | 카카오 실제 발송 시험(1분 뒤 리마인더) → 배포 `51bd455d` | 첫 연결은 동의 화면에서 선택 항목 `talk_message`가 빠져 `-402 insufficient scopes`. 다시 연결해 동의 후 **카톡 수신 확인**(작업 상태 done). 마지막 발송 오류를 `/api/kakao/status`의 `lastError`로 남기게 함. 알림 문구 "테스트라고"→"테스트기" 오류 수정(명사 인용은 "라고"만 뗌) |
| 13 | 설정 → 알림에 카카오 연결 상태 추가 → 배포 `6726dd13` | 연결 여부·유지 날짜·마지막 실패 코드·다시 연결 버튼. 데모에서 PC·휴대폰 화면, 연결됨+`-402` 오류 상태까지 확인 |
| 14 | Rang 2.0 [PR #2](https://github.com/Logic-Phantom/Rang/pull/2) 병합 → 원격 D1 `0002_rang2.sql` → 배포 `f4928c95` (2026-12-16) | 새 표 5개 생성, 기존 데이터 변경 없음. `/api/health` `ready:true`, 새 API 는 로그인 보호(401) |
| 15 | Google 캘린더 설정(2026-12-16): Cloud 프로젝트 `rang`(결제 계정 없음), Calendar API 사용, 동의 화면 외부·테스트(테스트 사용자 본인), 웹 클라이언트 `rang-web` → 비밀 2개 등록 → 설정에서 연결 | "Google 캘린더 · 연결됨", 대화에서 내일·이번 주 일정 실제 조회(기본 캘린더) |
| 16 | 개인정보처리방침 페이지 `/privacy` 추가 → 배포 `d6adcb59` → Google 동의 화면 브랜딩(홈페이지·방침 링크) → **프로덕션 게시** → 다시 연결 | 테스트 상태의 7일 토큰 만료가 없어짐 |
| 18 | Rang 3.0 (2026-12-17): 브랜치 `feat/rang-3.0` → 원격 D1 `0006_rang3.sql` → 배포 `382fc29c` | 새 표 8개, 운영에서 작업 등록·상태 점검·활동 기록·작업함·설정 확인(읽기만) |
| 17 | 운영 실사용 시험(2026-12-16) → 고친 것 배포 `d129c6d5` | 계획·이번 주·빈 시간·실행 상태·변화·루틴 목록·조사·승인 카드(A3 일정, A1 루틴)·A4 차단·작업함·기억·설정 확인. 고침: ① 배포 뒤 Agenda 알람이 이전 코드의 6시간 뒤로 남아 **변화 감지가 한 번도 안 돎** → 콘솔을 열 때 알람이 없거나 늦으면 다시 건다(`/ensure`), 운영에서 감지·기준점·정리 실행 확인 ② 조사: 속성 값 속 `>`·제목·표 숫자가 문장으로 섞임, 단어 몇 개만 겹친 문장을 상충으로 봄, 난이도·추가 확인 줄 중복 ③ 일정 제목에 시각이 남음(“금요일 오후 3시에 치과” → “치과”) ④ 조사 받침(“3시은”, “보내기은(는)”) |

**배운 것**: PowerShell에서 `$값 | wrangler secret put`으로 넣으면 값 앞에 BOM(U+FEFF)이 붙어 GitHub 인증이 401로 실패한다. Git Bash에서 `printf '%s'`로 넣거나, `wrangler secret put` 실행 뒤 직접 붙여 넣는다. 확인 중 Worker 로그에 값이 찍혀 토큰을 재발급했다(이전 값 무효).

## 사용자가 직접 할 일
비밀은 **이름만** 적는다. 값은 직접 입력. 상세는 [docs/SETUP.md](docs/SETUP.md).
- [x] D1 생성 · `database_id` 반영 · 배포
- [x] `RANG_ENCRYPTION_KEY`
- [x] **관리자 비밀번호**: `npm run secret:password:put` (비밀번호를 두 번 입력하면 해시로 바꿔 바로 `ADMIN_PASSWORD_HASH`에 등록, 화면·파일에 남지 않음)
- [x] 연동 열쇠: `RANG_SHARE_KEY`, `RANG_LINK_SECRET`
- [x] **`RANG_READ_TOKEN`**: GitHub fine-grained 토큰 `rang-read`(저장소 MorningBrief 하나, Contents 읽기 전용, 만료 없음 — 안 쓰게 되면 GitHub 설정에서 삭제)
- [x] 선택 비밀: `GEMINI_API_KEY`, `VAPID_PRIVATE_KEY`(+ vars `VAPID_PUBLIC_KEY`), `RANG_DISPATCH_TOKEN`, `KAKAO_REST_API_KEY`, `KAKAO_CLIENT_SECRET`
- [x] MorningBrief PR 병합: https://github.com/Logic-Phantom/MorningBrief/pull/1 (랭 내보내기, 명세 [integrations/morningbrief](integrations/morningbrief/README.md))
- [x] AutoMateHQ PR 병합 + HQ 배포: https://github.com/Logic-Phantom/AutoMateHQ/pull/3 (읽기 스냅샷, 명세 [integrations/automatehq](integrations/automatehq/README.md))
- [x] 카카오 개발자 콘솔에 **새 앱** 만들기(기존 앱 변경 금지) → 앱 `랭`, 랭 설정에서 연결 완료
- [ ] 휴대폰에서 랭을 홈 화면에 추가하고 설정 → 알림 → 켜기(웹 푸시 구독은 기기에서만 할 수 있다)
- [x] **Rang 2.0 배포**: PR #2 병합 → `npm run deploy`(원격 D1 에 `0002_rang2.sql` — 열 추가·새 표만)
- [x] **Google 캘린더**: Cloud 프로젝트 `rang` → Calendar API → 동의 화면(외부·테스트, 테스트 사용자 본인만) → OAuth 클라이언트 `rang-web` → `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` 등록 → 설정에서 연결([SETUP 3-1](docs/SETUP.md))
- [x] Google 동의 화면을 **프로덕션**으로 게시(개인정보처리방침 `/privacy` 추가) → 연결이 7일마다 끊기지 않는다
- [x] **Rang 3.0 운영 반영**: 원격 D1 `0006_rang3.sql` → 배포 `382fc29c`(2026-12-17)
- [x] `feat/rang-3.0` 을 main 에 병합(PR #3, 2026-12-17). 카톡 알림 문구 정리(`141ff1d`, 배포 `4deb460a`)
- [ ] **Rang 2.0 운영 미확인 항목**(3.0 과 별개로 확인): 실제 GitHub run 추적, 일정 만들기·바꾸기·지우기, 실제 웹 읽기, 변화 알림 실제 수신

## 무료 한도 (추정)
| 자원 | 무료 한도 | 랭 설정 |
|---|---|---|
| Workers 요청 | 10만/일 | 1인 사용, 수백 건/일 예상 |
| Workers AI | 1만 뉴런/일 | `NEURON_DAILY_LIMIT=10000`, 80%부터 절약 모드(규칙·템플릿 답) |
| Gemini 무료 | 모델별 일일 제한 | `GEMINI_DAILY_LIMIT=200`, 일반 질문만 |
| D1 | 5GB · 읽기 500만/일 | 대화 원문 7일 후 요약·삭제 |
| Durable Objects | 무료 플랜 SQLite DO | 알람 1개(리마인더·루틴·실행 확인·30분 변화 감지·6시간 정리 중 가장 이른 것) |
| GitHub API | 토큰당 5,000/시간 | 실행 확인은 실행당 최대 30회, 백오프 15초→15분 |
| Google Calendar API | 무료(일일 할당량) | 필요할 때만 읽고 2분 캐시 |
| 조사 웹 읽기 | — | 하루 30개(`RESEARCH_DAILY_FETCH_LIMIT`), Workers AI 요약은 조사당 1회·예산 80% 미만일 때만 |

뉴런 계산은 공개 단가로 근사한 값이라 실제와 다를 수 있다. 대부분의 질문은 규칙 파서가 받아서 뉴런을 쓰지 않는다.

## 디자인 금지 목록
유채색 · UI 그라디언트 · 블러 유리 · 둥근 카드 · 원형 게이지 · 이모지 · 네온 글로우 · 회전 스피너 · 두상 위 글자 · 회색 글자 비활성 버튼 · 근거 없는 숫자 · 의미 없는 파티클 · AI 반짝이 아이콘 → **모두 없음**. 근거는 [docs/DESIGN_CHECK.md](docs/DESIGN_CHECK.md). 영문은 상태·모노 라벨에만 쓴다(이유도 같은 문서).

## 남은 위험 · 확인 안 한 것
- Workers AI 모델은 호출 확인됨. 도구 41개(말에 맞는 묶음만 전달)를 붙인 상태의 한국어 정확도는 아직 벤치마크 전
- Rang 2.0 운영에서 GitHub run 추적·일정 쓰기·웹 읽기는 아직 실제로 해 보지 않았다(캘린더 읽기만 확인)
- 동의 화면의 데이터 액세스 범위 저장이 콘솔에서 실패해 비워 뒀다. 랭이 연결할 때 `calendar.events`를 직접 요청하므로 동작에는 문제없고, 연결 때 "확인되지 않은 앱" 경고가 뜬다([고급] → 이동)
- Google 앱은 프로덕션이지만 Google 확인(심사)은 받지 않았다. 연결 때 "확인되지 않은 앱" 경고가 뜨고([고급] → 이동), 사용자 한도 100명(랭은 1명). 권한이 취소되거나 6개월 넘게 안 쓰면 랭이 "다시 연결 필요"로 알린다
- 조사의 DNS 리바인딩은 막지 못한다(Workers 는 원래 사설망에 닿지 않아 위험 낮음)
- 휴대폰 실기기 fps, iOS 웹 푸시 실제 수신, 워크플로 재실행 실제 실행, 카카오 인앱 브라우저 동작, 휴대폰 키보드가 올라왔을 때 로그인 화면
- 기억 검색은 임베딩 없이 2-글자 조각 점수(수백 개 규모 기준, DECISIONS D-19)
- 카카오 재연결 시 동의 화면의 "카카오톡 메시지 전송"이 체크돼 있어야 한다. 빠지면 발송이 `-402`로 실패하고 `/api/kakao/status`의 `lastError`에 남는다
- 카카오 리프레시 토큰은 약 60일 유효(2027-02-13). 그 안에 랭이 한 번이라도 카카오를 쓰면 자동 연장되고, 끊기면 설정에서 다시 연결한다
- 카카오 Client Secret은 설정 중 화면에 표시됐다. 걱정되면 카카오 콘솔에서 `코드 재발급` 후 `wrangler secret put KAKAO_CLIENT_SECRET`
- 연동 토큰 `rang-read`·`rang-dispatch`는 만료 없음으로 만들었다(사용자 선택). 권한을 최소로 줬지만, 랭을 접으면 GitHub 설정에서 지운다
- Rang 3.0 운영에서는 읽기 전용 흐름만 시험했다. 승인 단계·멈춤/재개·제안 생성은 가짜 응답 테스트와 로컬 데모로만 확인했다. 특히 AI 계획(Workers AI 가 만든 계획)은 실제 모델로 시험하지 않았다(규칙 템플릿 7개가 먼저 받는다)
- 3.0 음성 명령("잠깐 멈춰" 등)은 파서·통합 테스트로만 확인. 실제 마이크로 말해 본 것은 아니다
- 작업 알림(웹 푸시·카카오)은 기존 알림 함수를 쓰지만 3.0 작업 알림의 실제 수신은 미확인
- 이 저장소는 **공개**다. 개인 데이터를 커밋하지 않도록 주의([docs/PRIVACY.md](docs/PRIVACY.md))

## 라이선스
- 폰트: Pretendard (SIL OFL 1.1, `public/fonts/LICENSE-Pretendard.txt`), JetBrains Mono (SIL OFL 1.1, `public/fonts/JetBrainsMono-OFL.txt`).
- 머리 스캔: Lee Perry-Smith, "Infinite, 3D Head Scan" (CC BY 3.0, `public/models/LICENSE.md`). 앱 설정 → 만든 사람들에도 표기.
- three.js (MIT).
