# 개인정보·보안

## 원칙
1. 비밀 값(토큰·키·비밀번호 해시)은 코드·문서·로그·커밋에 넣지 않는다. 문서에는 **이름만** 쓴다. 모두 `wrangler secret put`으로만 등록한다.
2. Gemini 무료 등급은 입력이 학습에 쓰일 수 있으므로 **개인 데이터를 보내지 않는다.** 일반 상식 질문(`isGeneralQuestion`)만 보낸다.
3. Workers AI에도 민감 값 원문 대신 `{{v:key}}` 자리표시자만 보낸다. 답변 조립은 워커 안에서 한다. 마지막에 원문 누출 검사(`leaksRaw`)가 한 번 더 막는다.
4. A4 행동(결제, 비밀번호·인증번호 입력, 본인 외 사람에게 메시지 보내기)은 요청해도 항상 거절한다.

## 저장 위치
| 데이터 | 위치 | 보호 |
|---|---|---|
| 세션 | D1 `sessions` | 토큰 해시만 저장, HttpOnly·Secure·SameSite=Strict 쿠키 `rang_session`, CSRF 헤더 |
| 기억 | D1 `memories` | 사용자가 확인 카드에서 승인한 것만 저장. 화면에서 수정·삭제 |
| 대화 | D1 `conversation_turns` | 7일이 지나면 날짜별 의도·횟수만 `conversation_days`에 남기고 원문 삭제 |
| 보유 종목 | D1 `holdings` | 행마다 AES-GCM 암호화(AAD `rang-holding`) |
| 카카오 토큰 | D1 `settings` | AES-GCM 암호화 |
| 사용량 | D1 `usage_daily` | 숫자만 |
| 감사 로그 | D1 `audit_log` | 행동 이름·시각, 비밀 값은 `redact()` 후 |

## 로그
워커 로그는 `redact()`를 거친다(토큰·키 패턴 가림). 요청 본문은 로그에 남기지 않는다.

## 로그인
단일 사용자. 비밀번호는 PBKDF2 해시(`ADMIN_PASSWORD_HASH`)만 비밀로 등록. 15분에 5회 실패하면 잠근다. "모든 기기에서 로그아웃" 지원.

## 브라우저
CSP `default-src 'self'`, Permissions-Policy로 마이크는 자기 출처만. 서비스 워커는 `/api`를 캐시하지 않는다. 푸시는 페이로드 없이 보내고, 알림 내용은 로그인된 앱이 `/api/push/pending`으로 가져온다.

## 공개 저장소 주의
이 저장소는 공개다. `.dev.vars*`, `.env*`, `.secrets/`는 `.gitignore`에 있다. 데모 데이터는 가짜 값이다.
