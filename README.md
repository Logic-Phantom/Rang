# 랭 (Rang)

나를 아는 개인 비서. 검은 화면 위의 흑백 액체 크롬 두상이 듣고, 생각하고, 일하고, 말한다. 표면의 등고선이 계속 흐르고, 픽셀이 흩어졌다 다시 조립되며, 손으로 잡아 돌릴 수 있다.
아침 브리핑·고정비·시세·청약·HQ 상태를 묻고, 리마인더를 맡기고, 위험한 일은 승인 카드로 확인받는다. **월 0원(무료 등급만)** 을 목표로 한다.

![로그인 1280](docs/shots/layout/after/1280-login.png)

| 콘솔 | 생각 중 | 잡아 돌리기 | 휴대폰 |
|---|---|---|---|
| ![](docs/shots/layout/after/1280-console.png) | ![](docs/shots/chrome/1280-thinking.png) | ![](docs/shots/chrome/drag-spin.png) | ![](docs/shots/layout/after/360-console.png) |

## 무엇을 하나
- **얼굴 콘솔**: three.js 크롬 두상(머리 스캔 CC BY 3.0) + 뒤통수·옆머리 등고선 + 픽셀 조립. 상태 6종(대기·듣는 중·생각 중·작업 중·말하는 중·경보), 시선 추적, "랭아" 부르면 돌아보기, 마우스·손가락으로 잡아 돌리기. 글자는 두상 위에 겹치지 않는다.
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
src/face      얼굴 엔진(three.js 크롬 재질·스튜디오·합성 패스), 상태·품질·글리프 아틀라스
src/live      드래프트 레이어(커서 에이전트가 화면을 긋는다)
src/copy.ts   화면 문구 전부
src/app       화면: 콘솔 · 작업함 · 기억 · 설정 · 로그인
src/chat      SSE 스트림 → 메시지·얼굴 상태, 승인·기억 카드
src/voice     웨이크워드 · STT · TTS
worker/src    Hono API · 에이전트 루프 · 정책 · 볼트 · 근거 검사 · Agenda(DO) · 커넥터
shared        프론트·워커 공용 타입
tests         단위 · 한국어 발화 40개 회귀 · D1 통합
integrations  MorningBrief·AutoMateHQ에 "추가만" 한 코드 명세(2026-12-15 둘 다 병합·적용)
docs          HANDOFF · ARCHITECTURE · DECISIONS · PRIVACY · SETUP · DESIGN_CHECK · shots
```
**처음 보는 사람은 [docs/HANDOFF.md](docs/HANDOFF.md)부터**(구조·동작 원리·운영 런북·작업 기록·남은 일). 자세한 설계는 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), 프롬프트와 달라진 결정은 [docs/DECISIONS.md](docs/DECISIONS.md).

## 스택
Vite 8 · React 19 · TypeScript 6(strict) · three.js 0.187 · Cloudflare Workers(Hono 4, zod 4) · D1 · Durable Objects · Workers AI · Gemini(일반 질문만) · vitest. AutoMateHQ와 같은 뼈대.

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
- 등록된 비밀: `ADMIN_PASSWORD_HASH`, `RANG_ENCRYPTION_KEY`, `RANG_SHARE_KEY`(MorningBrief 저장소 비밀에도 같은 값), `RANG_LINK_SECRET`(automatehq Worker에도 같은 값), `RANG_READ_TOKEN`, `RANG_DISPATCH_TOKEN`, `GEMINI_API_KEY`, `VAPID_PRIVATE_KEY`, `KAKAO_REST_API_KEY`, `KAKAO_CLIENT_SECRET` → `/api/health`가 `ready:true`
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
유채색 · UI 그라디언트 · 블러 유리 · 둥근 카드 · 원형 게이지 · 이모지 · 네온 글로우 · 회전 스피너 · 두상 위 글자 · 회색 글자 비활성 버튼 · 근거 없는 숫자 · 의미 없는 파티클 · AI 반짝이 아이콘 → **모두 없음**. 근거는 [docs/DESIGN_CHECK.md](docs/DESIGN_CHECK.md). 영문은 상태·모노 라벨에만 쓴다(이유도 같은 문서).

## 남은 위험 · 확인 안 한 것
- Workers AI 모델은 호출 확인됨. 도구 16개를 붙인 상태의 한국어 정확도는 아직 벤치마크 전
- 휴대폰 실기기 fps, iOS 웹 푸시 실제 수신, 워크플로 재실행 실제 실행, 카카오 인앱 브라우저 동작, 휴대폰 키보드가 올라왔을 때 로그인 화면
- Google Calendar 연동은 스텁(A3 승인 카드까지만)
- 기억 200개 초과 시 임베딩 검색 미구현
- 카카오 재연결 시 동의 화면의 "카카오톡 메시지 전송"이 체크돼 있어야 한다. 빠지면 발송이 `-402`로 실패하고 `/api/kakao/status`의 `lastError`에 남는다
- 카카오 리프레시 토큰은 약 60일 유효(2027-02-13). 그 안에 랭이 한 번이라도 카카오를 쓰면 자동 연장되고, 끊기면 설정에서 다시 연결한다
- 카카오 Client Secret은 설정 중 화면에 표시됐다. 걱정되면 카카오 콘솔에서 `코드 재발급` 후 `wrangler secret put KAKAO_CLIENT_SECRET`
- 연동 토큰 `rang-read`·`rang-dispatch`는 만료 없음으로 만들었다(사용자 선택). 권한을 최소로 줬지만, 랭을 접으면 GitHub 설정에서 지운다
- 이 저장소는 **공개**다. 개인 데이터를 커밋하지 않도록 주의([docs/PRIVACY.md](docs/PRIVACY.md))

## 라이선스
- 폰트: Pretendard (SIL OFL 1.1, `public/fonts/LICENSE-Pretendard.txt`), JetBrains Mono (SIL OFL 1.1, `public/fonts/JetBrainsMono-OFL.txt`).
- 머리 스캔: Lee Perry-Smith, "Infinite, 3D Head Scan" (CC BY 3.0, `public/models/LICENSE.md`). 앱 설정 → 만든 사람들에도 표기.
- three.js (MIT).
