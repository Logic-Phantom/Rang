# 랭 아키텍처

## 한 장 요약

```
[브라우저 PWA]                         [Cloudflare Worker: rang]
 React 19 + Vite                         Hono 4 + zod 4
 ├ FaceStage (WebGL2 2패스)  ──SSE──►    /api/chat ─► agent/loop.ts
 │   headScene: SDF 머리 레이마칭             ├ parser.ts (규칙 파서, 0뉴런)
 │   asciiPass: 글리프/디더/혼합               ├ gemini.ts (일반 질문만, 원문 금지)
 ├ Console / Tasks / Memory / Settings        ├ workersAi.ts (함수 호출 ≤4스텝)
 ├ voice: 웨이크워드·STT·TTS                   ├ policy.ts (A0~A4)
 └ sw.js (셸 캐시 + 페이로드 없는 푸시)         ├ vault.ts ({{v:key}} 자리표시자)
                                              └ grounding.ts (숫자·URL 근거 검사)
                                         D1  : 세션·기억·작업·대화·보유종목·사용량·감사
                                         DO  : Agenda (알람으로 리마인더·대화 압축)
                                         외부: MorningBrief(state 브랜치, 암호문)
                                               AutoMateHQ(Service Binding, 읽기 전용)
                                               Yahoo 시세 · 카카오 나에게 보내기 · Web Push
```

## 얼굴 렌더링

- **패스 1 `headScene.ts`**: GLB 없이 SDF(부호 거리 함수)로 머리를 만든다. 두개골·얼굴·턱·광대·눈썹·눈두덩·눈·코·입술·귀·목을 smooth-union으로 합치고, 입 틈은 `uMouth`(TTS 경계 시뮬레이션)로 벌어진다. 스튜디오 환경 반사 + 스펙큘러 + AO, 마지막에 `smoothstep(0.06,0.92,lum)`으로 대비를 올린다. 출력 RGBA = (밝기, 마스크, 프레넬, 입 가중치). 저해상도 텍스처(`sceneDiv`)로 렌더한다.
- **패스 2 `asciiPass.ts`**: 셀 단위로 밝기를 글리프 아틀라스 인덱스에 대응시킨다. 모드는 `ascii`, `dither`(Bayer 8×8), `mixed`(윤곽·어두운 곳은 글리프, 안쪽은 디더). 머리 마스크 밖은 투명이라 뒤의 큰 글자가 머리 "뒤로" 지나간다.
- **상태 6종** `states.ts`: idle·listening·thinking·working·speaking·alert. 파라미터(ripple, scramble, scan, mouth, alert, flow, drift, exposure)를 τ=0.15s 지수 보간한다.
- **품질 단계** `quality.ts`: high(60fps·셀 6) / medium(30fps·셀 8) / low(정지). 처음 2초 프레임 시간 중앙값으로 자동 강등. 탭 숨김·화면 밖이면 멈추고, `prefers-reduced-motion`이면 정지 화면.
- **시선**: 포인터 또는 `DeviceOrientation`(iOS는 첫 터치에 권한 요청). 웨이크워드에 스프링 "돌아보기".
- WebGL2가 없으면 `StaticFace`(정지 글리프)로 대체한다. 3D 청크는 `import()`로 지연 로드(약 8KB gzip).

## 에이전트 루프 (`worker/src/agent/loop.ts`)

1. **예산 확인**: KST 하루 기준 뉴런·Gemini 요청 수(D1 `usage_daily`). 80% 이상이면 절약 모드(LLM 생략, 규칙·템플릿 답변).
2. **규칙 파서** `parser.ts`: 날씨·고정비·시세·청약·리마인더·기억·재실행 등 자주 쓰는 말은 LLM 없이 도구로 바로 간다.
3. **일반 질문**(`isGeneralQuestion`)만 Gemini로. 개인 데이터는 넣지 않는다.
4. 그 밖에는 **Workers AI 함수 호출**(최대 4스텝). 도구 결과의 민감 값은 `vault.mask()`로 `{{v:key}}` 자리표시자가 되어 모델에 들어가고, 답변에서 `unmask()`로 되돌린다. 최종 답에 원문이 그대로 새면 `leaksRaw` → `VAULT_LEAK`로 막는다.
5. **정책** `policy.ts`(HQ에서 이식): A0 읽기 / A1 기록 / A2 재실행 등 승인 필요 / A3 외부 쓰기 승인 필요 / A4 결제·비밀번호·인증번호·타인에게 메시지 — 항상 차단.
6. **근거 검사** `grounding.ts`: 답변의 숫자·URL이 도구 근거에 없으면 "확인 필요"로 바꾼다.
7. **SSE 이벤트**: `state`(얼굴 상태) · `delta` · `sources` · `approval` · `memory_confirm` · `handoff` · `budget` · `done`.

## 데이터 연동

| 대상 | 방식 | 비밀 이름 |
|---|---|---|
| MorningBrief | GitHub Contents API로 `state` 브랜치 `rang/latest.json.enc` 읽기 → AES-256-GCM 복호화(AAD `rang-export`) | `RANG_READ_TOKEN`, `RANG_SHARE_KEY` |
| AutoMateHQ | Service Binding `GET /api/v1/rang/snapshot`, 헤더 `x-rang-link` | `RANG_LINK_SECRET` |
| 워크플로 재실행 | GitHub `workflow_dispatch` (A2, 승인 후) | `RANG_DISPATCH_TOKEN` |
| 시세 | Yahoo chart 엔드포인트, `.KS` → `.KQ` 순 | 없음 |
| 카카오 | 자체 OAuth 앱 "나에게 보내기", 토큰은 AES-GCM 암호화해 settings에 | `KAKAO_REST_API_KEY`, `KAKAO_CLIENT_SECRET` |
| 웹 푸시 | 페이로드 없는 푸시(VAPID ES256), SW가 `/api/push/pending` 조회 | `VAPID_PRIVATE_KEY` |

오늘(KST) 데이터가 아니면 digest를 버리고 "확인 필요"로 답한다. 지어낸 숫자를 막기 위함이다.

## 디렉터리

```
src/face      얼굴 엔진(WebGL2) · 상태 · 품질 · 글리프 아틀라스
src/app       화면(App, FaceStage, Console, Tasks, Memory, Settings, Login)
src/chat      SSE → 메시지/얼굴 상태, 승인·기억 카드
src/voice     웨이크워드 · STT · TTS(입 모양 시뮬레이션)
src/pwa       푸시 구독
shared        프론트·워커 공용 타입(zod 없음) / schemas.ts(워커 전용 zod)
worker/src    app · routes · agent · agenda(DO) · connectors · security · migrations
tests         unit · agent(한국어 발화 40개 회귀) · integration(D1 하니스)
integrations  기존 저장소에 "추가만" 할 코드의 명세(아직 적용 안 함)
```

`public/models/`는 쓰지 않는다(GLB 대신 SDF, DECISIONS D-03).
