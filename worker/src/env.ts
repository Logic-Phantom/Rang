import type { Db } from './lib/db';

export interface DurableNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(input: string, init?: RequestInit): Promise<Response> };
}

/** Workers AI 바인딩에서 실제로 쓰는 부분 */
export interface AiLike {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

/** 다른 Worker로 가는 Service Binding */
export interface ServiceLike {
  fetch(input: string | Request, init?: RequestInit): Promise<Response>;
}

/** Worker 바인딩·환경 변수. 비밀 값은 모두 `wrangler secret put` 으로만 넣는다(이 파일·문서에는 이름만). */
export interface Env {
  DB: Db;
  ASSETS?: { fetch(request: Request): Promise<Response> };
  AI?: AiLike;
  HQ?: ServiceLike;
  AGENDA?: DurableNamespaceLike;
  /** MCP 연결(OAuth) 저장소. 이름은 라이브러리가 정한 것이다. 없으면 MCP 를 끈다 */
  OAUTH_KV?: unknown;
  APP_MODE: 'live' | 'demo';
  PUBLIC_BASE_URL?: string;
  ALLOWED_ORIGINS?: string;
  /** Workers AI 기본·대체 모델(벤치마크 후 확정, docs/DECISIONS.md D-04) */
  AI_MODEL?: string;
  AI_FALLBACK_MODEL?: string;
  /** 요약·글쓰기용(생각 단계 없는 모델) */
  AI_WRITER_MODEL?: string;
  /** JARVIS와 같은 별칭과 대체 순서 */
  GEMINI_MODEL?: string;
  GEMINI_FALLBACK_MODEL?: string;
  /** 하루 예산 */
  NEURON_DAILY_LIMIT?: string;
  GEMINI_DAILY_LIMIT?: string;
  /** Claude 클라우드(루틴)에 하루(KST)에 맡길 수 있는 횟수. 기본 5, 0이면 끔 */
  CLAUDE_ROUTINE_DAILY_LIMIT?: string;
  /** 대화창에서 Claude 답을 기다리는 시간(ms, 시험용으로 0). 기본 INLINE_WAIT_MS */
  CLAUDE_WAIT_MS?: string;
  /** MorningBrief state 브랜치의 랭 내보내기 위치 */
  MORNINGBRIEF_REPO?: string;
  MORNINGBRIEF_PATH?: string;
  /** 재실행을 허용할 워크플로 목록(JSON: [{key,label,repo,workflow,ref}]) */
  RANG_WORKFLOWS?: string;
  VAPID_PUBLIC_KEY?: string;
  /** Google 캘린더 OAuth 클라이언트 ID(공개 값이라 vars 또는 secret 둘 다 가능). 없으면 캘린더 기능만 꺼진다 */
  GOOGLE_CLIENT_ID?: string;
  /** 쓸 캘린더(기본 primary) */
  GOOGLE_CALENDAR_ID?: string;
  /** 조사 도구의 하루 외부 페이지 가져오기 한도(기본 60) */
  RESEARCH_DAILY_FETCH_LIMIT?: string;
  /** 랭 4.0: 이미지 글자 읽기에 쓸 Workers AI 비전 모델. 없으면 이미지 읽기를 끄고 직접 입력으로 안내한다(D-42) */
  LIFE_VISION_MODEL?: string;

  // ---- secrets ----
  ADMIN_PASSWORD_HASH?: string;
  RANG_ENCRYPTION_KEY?: string;
  RANG_ENCRYPTION_KEY_PREVIOUS?: string;
  RANG_READ_TOKEN?: string;
  RANG_SHARE_KEY?: string;
  RANG_LINK_SECRET?: string;
  RANG_DISPATCH_TOKEN?: string;
  /** PC 러너(scripts/claude-runner.mjs)가 Claude 맡기기 줄에 들어오는 토큰. 없으면 맡기기를 끄고 claude.ai 링크만 준다 */
  RANG_RUNNER_TOKEN?: string;
  /** PC 가 꺼져 있을 때 웹 조사를 맡길 Claude 루틴의 호출 주소와 토큰. 하나라도 없으면 클라우드 맡기기를 끈다(docs/CLAUDE_ROUTINE.md) */
  CLAUDE_ROUTINE_FIRE_URL?: string;
  CLAUDE_ROUTINE_TOKEN?: string;
  /** 랭 4.1: 외부 무료 스케줄러가 감시 엔드포인트를 부를 때 쓰는 비밀(Authorization: Bearer). 없으면 외부 감시 끔 */
  RANG_WATCH_SECRET?: string;
  GEMINI_API_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  KAKAO_REST_API_KEY?: string;
  KAKAO_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_SECRET?: string;
}

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface AppDeps {
  fetch: FetchFn;
  now: () => Date;
}

export const defaultDeps: AppDeps = {
  fetch: (input, init) => fetch(input, init),
  now: () => new Date(),
};
