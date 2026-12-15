# 랭 (Rang)

나를 아는 개인 비서. 코발트 화면 위에서 ASCII·디더로 그려진 크롬 머리가 듣고, 생각하고, 일하고, 말한다.
아침 브리핑·고정비·시세·청약·HQ 상태를 묻고, 리마인더를 맡기고, 위험한 일은 승인 카드로 확인받는다. **월 0원(무료 등급만)** 을 목표로 한다.

![1280 생각 중](docs/shots/1280-thinking.png)

| 대기 | 듣는 중 | 작업 중 | 경보 |
|---|---|---|---|
| ![](docs/shots/360-idle.png) | ![](docs/shots/360-listening.png) | ![](docs/shots/360-working.png) | ![](docs/shots/360-alert.png) |

## 무엇을 하나
- **얼굴 콘솔**: WebGL2로 그린 SDF 머리 + ASCII/디더/혼합 셰이더. 상태 6종(대기·듣는 중·생각 중·작업 중·말하는 중·경보), 시선 추적, "랭아" 부르면 돌아보기. 큰 한국어 글자가 머리 뒤·앞으로 겹친다.
- **대화**: 규칙 파서가 먼저 처리(0뉴런) → 일반 상식만 Gemini → 나머지는 Workers AI 함수 호출(최대 4스텝). 답변의 숫자·링크는 근거가 있어야 나간다.
- **도구 16개**: 오늘 브리핑, 날씨, 고정비, 시세(SOX·보유 종목), 청약, HQ 상태, 리마인더, 기억 제안·회상, 워크플로 재실행(승인), 일정(스텁), 핸드오프, 통화 대본, 조사, 도움말.
- **승인 정책 A0~A4**: 읽기는 바로, 재실행·외부 쓰기는 카드로 승인, 결제·비밀번호·인증번호·남에게 메시지는 항상 거절.
- **기억**: 랭이 "기억할까요?" 카드를 띄우고 승인한 것만 저장. 화면에서 수정·삭제·고정.
- **알림**: Durable Object 알람 → 페이로드 없는 웹 푸시 / 카카오 "나에게 보내기".
- **음성**: 마이크 길게 누르기, 앱이 열려 있을 때 웨이크워드, 음성으로 물으면 음성으로 답(TTS 입 모양 연동).
- **PWA**: 홈 화면 설치, 앱 셸 오프라인.

## 바로 보기 (데모, 계정·비밀 불필요)
```powershell
npm install
npm run dev:demo
```
`http://localhost:5173` → 비밀번호 `demo`. 외부 호출 없이 픽스처로 동작한다. 얼굴만 보고 싶으면 `?debug=face`(키 1~6으로 상태 전환).

## 구조
```
src/face      얼굴 엔진(WebGL2 2패스), 상태·품질·글리프 아틀라스
src/app       화면: 콘솔 · 작업함 · 기억 · 설정 · 로그인
src/chat      SSE 스트림 → 메시지·얼굴 상태, 승인·기억 카드
src/voice     웨이크워드 · STT · TTS
worker/src    Hono API · 에이전트 루프 · 정책 · 볼트 · 근거 검사 · Agenda(DO) · 커넥터
shared        프론트·워커 공용 타입
tests         단위 · 한국어 발화 40개 회귀 · D1 통합
integrations  MorningBrief·AutoMateHQ에 "추가만" 할 코드 명세(미적용)
docs          ARCHITECTURE · DECISIONS · PRIVACY · SETUP · DESIGN_CHECK · shots
```
자세한 설계는 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), 프롬프트와 달라진 결정은 [docs/DECISIONS.md](docs/DECISIONS.md).

## 스택
Vite 8 · React 19 · TypeScript 6(strict) · Cloudflare Workers(Hono 4, zod 4) · D1 · Durable Objects · Workers AI · Gemini(일반 질문만) · vitest. AutoMateHQ와 같은 뼈대.

## 검증 결과 (2026-12-15, 로컬)
| 항목 | 결과 |
|---|---|
| `npm test` (vitest) | 6개 파일, **102/102 통과** (MorningBrief Python 암호문 교차 복호화 포함) |
| `tsc -b` · `eslint .` | 오류 0 |
| `vite build` | 초기 JS 81.6KB gzip · 얼굴 청크 8.1KB gzip · CSS 2.8KB gzip |
| `wrangler deploy --dry-run` | 번들 성공(배포 안 함) |
| 데모 실행(브라우저) | 로그인, 브리핑 수치 표시, "칩플리 다시 돌려줘" → A2 승인 카드, "내일 7시에 우산 챙기라고 알려줘" → 12월 16일(수) 오전 7시 예약, 경보 상태, 375px 모바일 확인 |
| 웨이크워드 오탐 | 규칙 기준 0/20, 정탐 8/8 |
| fps | 헤드리스 SwiftShader + CPU 4배 감속에서 30fps(medium). **실기기 측정 아님** |

## 배포 상태
- 주소: https://rang.dlacoaud96.workers.dev (2026-12-15 배포, D1 `rang` 생성·마이그레이션 완료)
- 등록된 비밀: `ADMIN_PASSWORD_HASH`, `RANG_ENCRYPTION_KEY`, `RANG_SHARE_KEY`(MorningBrief 저장소 비밀에도 같은 값), `RANG_LINK_SECRET`(automatehq Worker에도 같은 값) → `/api/health`가 `ready:true`
- HQ Service Binding 연결됨(`env.HQ` → automatehq)
- Workers AI 기본·대체·후보 모델 3개 모두 이 계정에서 호출되고 한국어 질문에 맞는 도구를 고르는 것 확인([D-04](docs/DECISIONS.md))

## 사용자가 직접 할 일
비밀은 **이름만** 적는다. 값은 직접 입력. 상세는 [docs/SETUP.md](docs/SETUP.md).
- [x] D1 생성 · `database_id` 반영 · 배포
- [x] `RANG_ENCRYPTION_KEY`
- [x] **관리자 비밀번호**: `npm run secret:password:put` (비밀번호를 두 번 입력하면 해시로 바꿔 바로 `ADMIN_PASSWORD_HASH`에 등록, 화면·파일에 남지 않음)
- [x] 연동 열쇠: `RANG_SHARE_KEY`, `RANG_LINK_SECRET`
- [ ] **`RANG_READ_TOKEN`**: GitHub fine-grained 토큰(저장소 MorningBrief 하나, Contents 읽기 전용)을 만들어 `node node_modules/wrangler/bin/wrangler.js secret put RANG_READ_TOKEN`
- [ ] 선택 비밀: `GEMINI_API_KEY`, `VAPID_PRIVATE_KEY`(+ vars `VAPID_PUBLIC_KEY`), `RANG_DISPATCH_TOKEN`, `KAKAO_REST_API_KEY`, `KAKAO_CLIENT_SECRET`
- [ ] MorningBrief PR 병합: https://github.com/Logic-Phantom/MorningBrief/pull/1 (랭 내보내기, 명세 [integrations/morningbrief](integrations/morningbrief/README.md))
- [ ] AutoMateHQ PR 병합 + HQ 배포: https://github.com/Logic-Phantom/AutoMateHQ/pull/3 (읽기 스냅샷, 명세 [integrations/automatehq](integrations/automatehq/README.md))
- [ ] 카카오 개발자 콘솔에 **새 앱** 만들기(기존 앱 변경 금지)

## 무료 한도 (추정)
| 자원 | 무료 한도 | 랭 설정 |
|---|---|---|
| Workers 요청 | 10만/일 | 1인 사용, 수백 건/일 예상 |
| Workers AI | 1만 뉴런/일 | `NEURON_DAILY_LIMIT=10000`, 80%부터 절약 모드(규칙·템플릿 답) |
| Gemini 무료 | 모델별 일일 제한 | `GEMINI_DAILY_LIMIT=200`, 일반 질문만 |
| D1 | 5GB · 읽기 500만/일 | 대화 원문 7일 후 요약·삭제 |
| Durable Objects | 무료 플랜 SQLite DO | 알람 1개(가장 이른 리마인더) |

뉴런 계산은 공개 단가로 근사한 값이라 실제와 다를 수 있다. 대부분의 질문은 규칙 파서가 받아서 뉴런을 쓰지 않는다.

## 디자인 금지 목록
보라색 · 그라데이션 · 블러 유리 카드 · 반복되는 둥근 흰 카드 · 원형 게이지 · 장식 이모지 · 영어 UI · AI 반짝이 아이콘 · 지어낸 숫자 · 의미 없는 파티클 → **모두 없음**. 근거는 [docs/DESIGN_CHECK.md](docs/DESIGN_CHECK.md).

## 남은 위험 · 확인 안 한 것
- Workers AI 모델은 호출 확인됨. 도구 16개를 붙인 상태의 한국어 정확도는 아직 벤치마크 전
- 실기기 fps, iOS 웹 푸시, 카카오 인앱 브라우저 동작
- Google Calendar 연동은 스텁(A3 승인 카드까지만)
- 기억 200개 초과 시 임베딩 검색 미구현
- 이 저장소는 **공개**다. 개인 데이터를 커밋하지 않도록 주의([docs/PRIVACY.md](docs/PRIVACY.md))

## 라이선스
폰트: Pretendard (SIL OFL 1.1, `public/fonts/LICENSE-Pretendard.txt`).
