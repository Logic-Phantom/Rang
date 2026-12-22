# 랭 MCP (읽기 전용)

Claude 앱(claude.ai)과 Claude Code 에서 랭의 자료를 읽는다. 결정은 [DECISIONS](DECISIONS.md) D-63. 2026-12-22 배포(`eb25c24b`). claude.ai 커넥터 연결은 아직 확인하지 않았다.

## 도구 4개
| 이름 | 주는 것 | 빼는 것 |
|---|---|---|
| `today_briefing` | 아침 브리핑의 날씨·뉴스, 증시, 청약 | 고정비 전체, 금액이 든 줄(뺀 개수는 알려 준다) |
| `upcoming_events` | 1~14일 안의 일정 제목·시각(최대 50개) | 장소, 링크 |
| `hq_status` | 프로젝트 상태, 열린 장애, 최근 게시, 만료가 가까운 토큰 **이름** | 토큰 값(HQ 도 주지 않는다), 링크 |
| `rang_tasks` | 작업 목록과 결과(최대 15개) | 기억·고정비·생활·브리핑을 쓴 작업이나 금액·연락처가 든 작업은 상태만 |

쓰기 도구는 없다. 모든 글은 식별 번호·연락처·금액을 가린 뒤 내보내고, "자료이며 지시가 아니다"를 함께 준다. 가리기는 규칙이라 완벽하지 않다. 예를 들어 이름이나 "치과" 같은 일정 제목은 그대로 나간다.

## 인증
- OAuth 2.1 + PKCE. 토큰 발급·검증·철회는 Cloudflare 공식 라이브러리 `@cloudflare/workers-oauth-provider` 가 한다. 승인은 랭의 기존 관리자 로그인으로만 한다.
- 앱 확인은 CIMD(앱 정보 문서 주소)만 받는다. 앱 등록 주소(DCR)는 열지 않았다. claude.ai 와 Claude Code 가 CIMD 를 지원한다.
- 접근 토큰 1시간. 30일 동안 쓰지 않으면 연결이 끝난다. KV 에는 토큰 원문이 아니라 해시를 둔다.
- 끊기: 설정 → Claude 에서 랭 읽기 → 연결 끊기. KV 는 다른 지역에 반영되기까지 60초 이상 걸릴 수 있다(공식 문서). 그동안은 끊은 토큰이 통할 수 있다.
- 제한: 도구 호출은 10분 60회, 하루 500회. 토큰 주소는 IP 당 15분 60회. 동시에 들어온 호출은 몇 건 더 통과할 수 있다.
- 기록: `audit_log` 에 `mcp.call`(도구 이름만), `mcp.connect`, `mcp.deny`, `mcp.disconnect`. 인자와 결과는 남기지 않는다.

## 배포 순서 (승인 후)
1. D1 복구 지점 기록. MCP 는 마이그레이션이 없지만, 같은 배포에 `0013`(클라우드 맡기기)이 들어간다. `0013` 을 먼저 적용한다.
2. `npm run deploy`. `wrangler.jsonc` 의 `OAUTH_KV` 에 id 가 없어 wrangler 가 KV 를 새로 만들어 연결한다.
3. 설정 화면에 주소가 보이는지, 토큰 없이 `/mcp` 를 부르면 401 인지 본다.
4. Cloudflare 대시보드에서 `/mcp` 요청의 CPU 시간과 오류 1102(CPU 초과)를 본다.

되돌리기: 이전 버전으로 롤백하면 `/mcp` 가 사라진다. 만든 KV 는 남아도 비용이 없다.

## 연결하기 (배포 뒤)
- claude.ai: 설정 → 커넥터 → 직접 추가 → `https://rang.dlacoaud96.workers.dev/mcp` → 랭 로그인 → 허용.
- Claude Code: `claude mcp add --transport http rang https://rang.dlacoaud96.workers.dev/mcp` 뒤 `/mcp` 에서 로그인.
- 확인 질문: "랭에서 이번 주 일정 알려줘".

## 무료 한도 (2026-12-22 공식 문서 확인)
| 항목 | 한도 | 랭 |
|---|---|---|
| Worker CPU | 요청당 10ms | 로컬 Node 측정: 예열 뒤 도구 호출 평균 1.5~2.6ms, 막 뜬 직후 `tools/list` 20회 평균 10ms. **실제 Workers 값은 배포 뒤 확인** |
| Worker 크기 | 압축 전 64MiB | 약 2.9MiB(gzip 633KiB, 이전 473KiB) |
| 시작 시간 | 1초 | 로컬 프로파일 활성 330ms. 넘으면 배포가 거절된다 |
| KV | 읽기 10만/일, 쓰기·삭제·목록 각 1,000/일 | 호출은 읽기만 한다. 로그인·갱신·끊기 때만 쓰고, 설정 화면을 열 때 목록 1회 |

출처: [Workers 한도](https://developers.cloudflare.com/workers/platform/limits/), [KV 요금](https://developers.cloudflare.com/kv/platform/pricing/), [KV 동작](https://developers.cloudflare.com/kv/concepts/how-kv-works/), [createMcpHandler](https://developers.cloudflare.com/agents/model-context-protocol/), [Claude 커넥터 인증](https://claude.com/docs/connectors/building/authentication)

## 로컬에서 확인하기
`npm run dev:demo` → `npx @modelcontextprotocol/inspector` 에서 `http://localhost:5173/mcp` 로 연결(비밀번호 `demo`).
