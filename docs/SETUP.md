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
| `KAKAO_REST_API_KEY`, `KAKAO_CLIENT_SECRET` | 카카오 개발자 콘솔의 **새 앱**(기존 앱 변경 금지) | 카카오 쓸 때 |

```powershell
npx wrangler secret put ADMIN_PASSWORD_HASH
```
(다른 이름도 같은 방식)

카카오 앱 Redirect URI: `{PUBLIC_BASE_URL}/api/kakao/callback`, 동의 항목 `talk_message`.

## 4. 배포 (사용자 승인 후)
```powershell
npm run deploy
```
= 빌드 → 원격 D1 마이그레이션 → `wrangler deploy`.

## 5. 연동 (각 저장소에서 별도 브랜치·승인 후)
- MorningBrief: `integrations/morningbrief/README.md`
- AutoMateHQ: `integrations/automatehq/README.md` → 적용 후 `wrangler.jsonc`의 `services` 주석 해제
- 재실행 대상 워크플로: vars `RANG_WORKFLOWS` (JSON 배열 `[{key,label,repo,workflow,ref}]`)

## 6. 휴대폰
배포 주소를 열고 "홈 화면에 추가". iOS 푸시는 16.4 이상 + 홈 화면 앱에서만 된다(실기기 미확인). 카카오톡 인앱 브라우저에서는 마이크·푸시가 막혀 외부 브라우저 안내가 뜬다.
