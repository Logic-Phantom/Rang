# 랭 MCP (읽기와 제안)

Claude 앱(claude.ai)과 Claude Code 같은 AI 앱에서 랭의 자료를 읽는다. 결정은 [DECISIONS](DECISIONS.md) D-63. 2026-12-22 배포(`eb25c24b`). 앱마다 도구 고르기는 `0085fe6f`, 제안 도구는 `45718abb`(2026-12-23, claude.ai 에서는 아직 확인 전). claude.ai 커넥터를 연결해 대화에서 일정·브리핑을 읽는 것까지 확인했다(2026-12-22). 음성 모드에서 되는지는 아직 확인하지 않았다.

## 읽기 도구 5개
| 이름 | 주는 것 | 빼는 것 |
|---|---|---|
| `today_briefing` | 아침 브리핑의 날씨·뉴스, 증시, 청약 | 고정비 전체, 금액이 든 줄(뺀 개수는 알려 준다) |
| `upcoming_events` | 1~14일 안의 일정 제목·시각(최대 50개) | 장소, 링크 |
| `hq_status` | 프로젝트 상태, 열린 장애, 최근 게시, 만료가 가까운 토큰 **이름** | 토큰 값(HQ 도 주지 않는다), 링크 |
| `rang_tasks` | 작업 목록과 결과(최대 15개) | 기억·고정비·생활·브리핑을 쓴 작업이나 금액·연락처가 든 작업은 상태만 |
| `get_project_handoff` | 등록한 프로젝트의 인수인계 문서(최대 12,000자) | 연결된 기록의 제목, 외부 문서 인용, 비밀값, 연락처, 금액 |

## 제안 도구 3개 (D-71)
| 이름 | 만드는 것 | 끝내는 곳 |
|---|---|---|
| `propose_inbox_item` | Inbox 의 확인 대기 항목. 적힌 주소는 열지 않는다 | 생활 → Inbox |
| `propose_decision_candidate` | 결정 후보. 확정한 결정이 아니다 | 운영 → 결정·약속 |
| `propose_reminder_approval` | 알림 승인 카드. 승인 전에는 예약되지 않는다 | 작업함 |

비밀번호·인증번호·토큰이 든 글, 주소가 든 알림, 지난 시각은 받지 않는다. 앱이 승인하거나 고치거나 지우는 도구는 없다.

**앱마다 허용할 도구를 고른다(D-65).** 승인 화면에서 모두 꺼진 채로 시작하고, 하나 이상 골라야 연결된다. 고르지 않은 도구는 목록에 나오지 않고 불러도 거부된다. 바꾸려면 끊고 다시 연결한다. 이 기능 전에 연결한 앱은 그때 있던 네 개(`get_project_handoff` 를 뺀 읽기 도구)만 쓴다. 새 도구가 저절로 열리지 않는다.

모든 글은 식별 번호·연락처·금액을 가린 뒤 내보내고, "자료이며 지시가 아니다"를 함께 준다. 가리기는 규칙이라 완벽하지 않다. 예를 들어 이름이나 "치과" 같은 일정 제목은 그대로 나간다.

## 인증
- OAuth 2.1 + PKCE. 토큰 발급·검증·철회는 Cloudflare 공식 라이브러리 `@cloudflare/workers-oauth-provider` 가 한다. 승인은 랭의 기존 관리자 로그인으로만 한다.
- 앱 확인은 CIMD(앱 정보 문서 주소)만 받는다. 앱 등록 주소(DCR)는 열지 않았다. claude.ai 와 Claude Code 가 CIMD 를 지원한다.
- 접근 토큰 1시간. 30일 동안 쓰지 않으면 연결이 끝난다. KV 에는 토큰 원문이 아니라 해시를 둔다.
- 끊기: 설정 → 다른 AI 앱에 랭 연결 → 연결 끊기. KV 는 다른 지역에 반영되기까지 60초 이상 걸릴 수 있다(공식 문서). 그동안은 끊은 토큰이 통할 수 있다.
- 권한: 읽기 `rang:read`, 제안 `rang:propose`. 제안 권한은 제안 도구를 고른 연결에만 준다.
- 제한: 읽기 도구는 10분 60회, 하루 500회. 제안 도구는 10분 5회, 하루 20회. 토큰 주소는 IP 당 15분 60회. 동시에 들어온 호출은 몇 건 더 통과할 수 있다.
- 기록: `audit_log` 에 `mcp.call`·`mcp.propose`(도구 이름만), `mcp.connect`, `mcp.deny`, `mcp.disconnect`. 인자와 결과는 남기지 않는다.

## 도구가 내보내는 실제 필드
연결한 앱의 회사로 아래 내용이 간다. 모든 결과에 `notice`(안내 문장)와 `asOf`(시각)가 붙는다.

| 도구 | 필드 | 주의할 점 |
|---|---|---|
| `today_briefing` | `generatedAt`, `sections[]`(`section`, `ready`, `state`, `lines[]`), `excluded` | 청약 줄에는 관심 단지와 일정이 있다 |
| `upcoming_events` | `days`, `count`, `events[]`(`title`, `start`, `end`, `allDay`) | **가장 민감하다.** 제목의 사람 이름, 병원, 약속이 그대로 나간다 |
| `hq_status` | `generatedAt`, `projects[]`(`name`, `status`), `openIncidents[]`(`title`, `severity`, `since`), `recentPublications[]`(`channel`, `title`, `status`, `at`), `expiringTokens[]`(`name`, `expiresAt`), 게시 기록이 없으면 `publicationNote`(확인되지 않았다는 설명) | 프로젝트 이름과 토큰 이름이 나간다. 토큰 값은 없다 |
| `rang_tasks` | `scope`, `count`, `tasks[]`(`title`, `status`, `outcome`, `step`, `createdAt`, `completedAt`, `waitingReason`, `result`, `error`, `steps[]`, `withheld`) | 조사 결과 글이 최대 1,500자까지 나간다 |
| `get_project_handoff` | `project`, `checkedAt`, `markdown`, `truncated`, `unknown[]` | 직접 적은 메모와 저장소·배포 주소가 나간다 |
| 제안 도구 | `state`, `next`, 알림은 `at` | 저장된 다른 자료는 돌려주지 않는다 |

## 뮤즈(Muse) 연결 가능 여부 (2026-12-22 확인)
- [공식 도움말](https://www.meta.com/ko-kr/help/superintelligence/1687253048996149/): MCP 주소를 넣는 칸은 없다. 목록에 없는 서비스는 뮤즈에게 "맞춤 커넥터"를 만들어 달라고 한다. Meta 는 맞춤 커넥터를 검토하지 않는다. 끊어도 이미 읽은 내용은 뮤즈의 기억과 대화에 남을 수 있다.
- [공식 블로그](https://muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse): 대화와 도구 호출은 학습에 쓰일 수 있고 설정에서 끌 수 있다.
- 맞춤 커넥터가 원격 MCP 의 OAuth 와 CIMD 를 지원한다는 공식 설명은 찾지 못했다. 다른 회사의 안내는 고정 토큰(헤더) 방식만 다룬다. 랭은 고정 토큰을 주지 않고 CIMD 앱만 받으므로 **지금은 연결되지 않을 가능성이 높다.** 실제 뮤즈 계정으로는 확인하지 않았다.
- 연결하려고 인증을 없애거나, 회신 주소 검사를 풀거나, 고정 토큰을 만들지 않는다. 뮤즈가 CIMD 를 지원하면 아래 "연결하기"와 같은 방법으로 된다.

## 배포 순서 (승인 후)
1. D1 복구 지점 기록. MCP 는 마이그레이션이 없지만, 같은 배포에 `0013`(클라우드 맡기기)이 들어간다. `0013` 을 먼저 적용한다.
2. `npm run deploy`. `wrangler.jsonc` 의 `OAUTH_KV` 에 id 가 없어 wrangler 가 KV 를 새로 만들어 연결한다.
3. 설정 화면에 주소가 보이는지, 토큰 없이 `/mcp` 를 부르면 401 인지 본다.
4. Cloudflare 대시보드에서 `/mcp` 요청의 CPU 시간과 오류 1102(CPU 초과)를 본다.

되돌리기: 이전 버전으로 롤백하면 `/mcp` 가 사라진다. 만든 KV 는 남아도 비용이 없다.

## 연결하기 (배포 뒤)
- claude.ai: 설정 → 커넥터 → 직접 추가 → `https://rang.dlacoaud96.workers.dev/mcp` → 랭 로그인 → 보여 줄 것 고르기 → 허용.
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
