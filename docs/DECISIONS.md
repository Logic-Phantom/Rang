# 결정 기록 (DECISIONS)

슈퍼프롬프트와 다르게 갔거나, 프롬프트가 열어 둔 선택을 정한 것들. **검증됨 / 추정 / 미검증**을 구분해 적는다.

## D-01 스택은 AutoMateHQ를 그대로 따른다
Vite 8 + React 19 + TS 6 strict, Worker는 Hono 4 + zod 4 + D1, 테스트는 vitest. `db.ts`·`http.ts`·`crypto.ts`·`session.ts`·`redact.ts`·D1 테스트 헬퍼는 HQ에서 복사 후 이름(키 이름, AAD, 쿠키 이름)만 바꿨다. 기존 저장소 자체는 건드리지 않았다.

## D-02 Tailwind·react-router·차트 라이브러리를 뺐다
화면이 5개뿐이고 디자인이 "큰 글자 + 얼굴" 위주라 수제 CSS(2.8KB gzip)와 40줄짜리 라우터로 충분하다. 초기 JS 81.5KB gzip(검증됨: `vite build`). zod도 프론트 번들에 들어가던 것을 `shared/schemas.ts`로 분리해 워커 전용으로 만들었다(104KB → 81.5KB).

## D-03 GLB + Three.js 대신 SDF 레이마칭 머리 (프롬프트와 다름)
프롬프트는 CC0 머리 모델(GLB)을 `public/models/`에 두는 안을 제시했다. 대신 WebGL2 프래그먼트 셰이더에서 수학으로 머리를 만들었다.
- 이유: 라이선스·출처 확인 부담 0, 모델 다운로드 0바이트, Three.js(약 150KB gzip) 불필요, 3D 청크 8KB gzip. ASCII/디더 2패스라 세밀한 폴리곤이 필요 없다.
- 대가: 사실적인 얼굴보다는 조각상에 가깝다. CC0 머리 후보는 **조사하지 않았다**. 나중에 바꾸려면 `headScene.ts`만 메시 렌더로 교체하면 된다(출력 RGBA 규약 유지).
- `public/models/`는 만들지 않았다.

## D-04 Workers AI 모델 (호출 확인됨, 품질 벤치마크는 남음)
2026-12-15 이 계정(무료 플랜)에서 임시 Worker로 같은 질문("내일 우산 챙겨야 해?" + `weather` 도구 1개)을 보내 확인했다.

| 모델 | 호출 | 도구 선택 | 응답 시간(1회) |
|---|---|---|---|
| `@cf/zai-org/glm-4.7-flash` (기본) | 됨 | `weather(day=tomorrow)` + 한국어 안내 문장 | 0.8초 |
| `@cf/google/gemma-4-26b-a4b-it` (대체) | 됨 | `weather(day=tomorrow)` | 4.2초 |
| `@cf/openai/gpt-oss-20b` (후보) | 됨 | `weather(day=tomorrow)` | 0.5초 |

- 세 모델 모두 OpenAI 호환 형식(`choices[].message.tool_calls`)으로 답하고, 랭의 `readAiResponse`가 이 형식을 읽는다.
- 응답 `usage.neurons`에 실제 사용량이 온다(예: gpt-oss-20b 210토큰 ≈ 4.4뉴런). 이제 예산 계산은 이 값을 쓰고, 없을 때만 단가 추정으로 대신한다.
- 한 문장·도구 1개 시험이다. 도구 16개를 붙인 상태의 정확도는 `tests/agent/utterances.ko.jsonl` 40문장으로 따로 재야 한다.

## D-05 웨이크워드는 앱이 열려 있을 때만
브라우저는 백그라운드 마이크를 허용하지 않는다. "랭아"는 앱이 화면에 있고 설정에서 켰을 때만 듣는다. 잠금 화면·다른 앱에서는 동작하지 않는다(OS 제약).

## D-06 웨이크워드 오탐 0/20 (규칙 기준, 검증됨)
문장 맨 앞의 `랭/랭아/랭야/rang/lang` 뒤에 공백·구두점·끝이 올 때만 깨어난다. "랭킹", "오랭지", "블랭크" 등 20문장 오탐 0, 정탐 8/8 (`tests/unit/wake.test.ts`). 실제 음성 인식 결과(STT 오인식)에 대한 오탐률은 측정하지 않았다.

## D-07 TTS 입 모양은 시뮬레이션
`speechSynthesis`는 오디오 신호를 주지 않아 `boundary` 이벤트 + 의사 난수 진폭으로 입을 움직인다. 녹음 재생(STT 대체 경로)에는 실제 `AnalyserNode` 레벨을 쓴다.

## D-08 Cron 대신 Durable Object 알람
무료 플랜 Cron 개수 제한과 정밀도를 피하려고 `Agenda` DO가 가장 이른 리마인더(최대 6시간 뒤)에 알람을 건다. 리마인더 생성·취소 때 `pokeAgenda`로 다시 계산한다.

## D-09 기억 검색은 키워드부터
기억이 200개를 넘기 전까지는 LIKE + 고정 항목으로 충분하다고 판단. 넘으면 `@cf/baai/bge-m3` 임베딩을 붙인다(미구현).

## D-10 MorningBrief는 랭 전용 암호문만 읽는다
MorningBrief의 기존 산출물을 그대로 읽지 않고, `state` 브랜치에 `rang/latest.json.enc`(AES-256-GCM, AAD `rang-export`)를 **추가로** 쓰게 하는 안. GitHub 토큰은 저장소 하나·Contents 읽기 전용. MorningBrief 쪽 변경은 `integrations/morningbrief/` 명세만 있고 **적용하지 않았다**.

## D-11 HQ는 Service Binding + 읽기 전용 스냅샷
공개 URL이 아니라 Service Binding으로만 부른다. HQ 쪽 라우트 추가안은 `integrations/automatehq/`에 명세만. `wrangler.jsonc`의 `services` 블록은 주석 처리돼 있다.

## D-12 저장소 공개 범위 (프롬프트와 다름)
프롬프트는 비공개 저장소를 전제했지만 `Logic-Phantom/Rang`은 **PUBLIC**으로 만들어져 있었다. 코드·문서에는 비밀 값이 없고(이름만), 데모 데이터는 MorningBrief 픽스처에서 만든 가짜 값이다. 그래도 공개 저장소이므로 개인 일정·보유 종목 등을 커밋하지 않도록 주의한다. 비공개 전환은 사용자가 GitHub 설정에서 결정할 일.

## D-13 데모 모드
`npm run dev:demo`는 AI 바인딩·DO 없이 로컬 D1과 픽스처로 돌아간다. 원격 호출이 없으니 무료 한도를 쓰지 않는다. 화면에 "데모 데이터" 표시가 붙는다.

## 하지 않은 것 / 확인하지 않은 것
- MorningBrief·AutoMateHQ 쪽 브랜치 작업 (명세만)
- Google Calendar OAuth (`calendar_create`는 A3 스텁)
- iOS 웹 푸시 실기기 확인 (iOS 16.4+, 홈 화면 추가 필요)
- 실제 기기 fps. 측정값은 헤드리스 SwiftShader + CPU 4배 감속에서 "30fps · 렌더 0.5ms · medium"뿐
- Cloudflare 배포, D1 생성, 비밀 등록
