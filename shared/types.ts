import type { Via } from './alerts';
import type { Freshness } from './freshness';
// 프런트·Worker 공용 정의(타입·상수만 — zod 스키마는 shared/schemas.ts, 프런트 번들에 넣지 않음).
// 문자열 값은 D1에 그대로 저장되므로 바꾸지 않는다.

// ---------------- 얼굴 상태 ----------------
// 랭 5.0(R50-06): 앞 6개(기존 상태·debug 1~6)는 그대로, 뒤에 찾기·승인 대기·검증·성공·오프라인을 더한다
export const FACE_STATES = ['idle', 'listening', 'thinking', 'working', 'speaking', 'alert', 'searching', 'waiting', 'verifying', 'success', 'offline'] as const;
export type FaceState = (typeof FACE_STATES)[number];
export const FACE_STATE_LABEL: Record<FaceState, string> = {
  idle: '대기',
  listening: '듣는 중',
  thinking: '생각 중',
  working: '작업 중',
  speaking: '말하는 중',
  alert: '확인 필요',
  searching: '찾는 중',
  waiting: '승인 대기',
  verifying: '확인 중',
  success: '완료 확인',
  offline: '오프라인',
};

// ---------------- 위험 등급 (AutoMateHQ policy.ts 와 같은 정의) ----------------
export const RISK_LEVELS = ['A0', 'A1', 'A2', 'A3', 'A4'] as const;
export type Risk = (typeof RISK_LEVELS)[number];
export const RISK_RANK: Record<Risk, number> = { A0: 0, A1: 1, A2: 2, A3: 3, A4: 4 };
export const RISK_LABEL: Record<Risk, string> = {
  A0: '읽기 전용',
  A1: '나에게만 영향',
  A2: '등록된 자동화 실행',
  A3: '외부 변경',
  A4: '차단',
};
export type ApprovalPolicy = 'none' | 'required' | 'blocked';

// ---------------- 작업 ----------------
export const TASK_STATUSES = ['planned', 'awaiting_approval', 'running', 'done', 'failed', 'cancelled'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  planned: '계획됨',
  awaiting_approval: '승인 대기',
  running: '실행 중',
  done: '완료',
  failed: '실패',
  cancelled: '취소됨',
};

export interface TaskEventDto {
  at: string;
  kind: string;
  text: string;
}
export interface TaskDto {
  id: string;
  title: string;
  status: TaskStatus;
  risk: Risk;
  /** 승인 카드 문구: 무엇을 / 어디에 / 되돌릴 수 있는지 */
  what: string;
  where: string;
  reversible: string;
  dueAt: string | null;
  createdAt: string;
  events: TaskEventDto[];
  /** 승인 응답에만: 실행 뒤 다시 읽어 확인한 결과(verified | mismatch | unknown | pending | not_needed) */
  verify?: string | null;
}

// ---------------- 출처 칩 ----------------
export interface SourceChip {
  label: string;
  href: string | null;
}

// ---------------- 기억 ----------------
export const MEMORY_KINDS = ['preference', 'person', 'plan', 'fact'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export const MEMORY_KIND_LABEL: Record<MemoryKind, string> = {
  preference: '취향',
  person: '사람',
  plan: '계획',
  fact: '사실',
};
export interface MemoryDto {
  id: string;
  kind: MemoryKind;
  text: string;
  source: 'user_said' | 'user_confirmed';
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

// ---------------- 대화 스트림(SSE) ----------------
export type ChatEvent =
  | { type: 'state'; state: FaceState; tool?: string }
  | { type: 'delta'; text: string }
  | { type: 'sources'; sources: SourceChip[] }
  | { type: 'approval'; task: TaskDto }
  | { type: 'memory_confirm'; kind: MemoryKind; text: string; category?: MemoryCategory; importance?: MemoryImportance; expiresAt?: string | null; conflict?: { id: string; text: string } | null }
  | { type: 'handoff'; title: string; links: SourceChip[]; checklist: string[]; /** 카드 첫 문장(없으면 기본 문구) */ lead?: string; /** 바로 열 것: 새 탭으로 열 https 주소, 또는 랭의 화면(/settings …)(D-90) */ open?: string }
  // 맥 파일 찾기(D-93): 브라우저가 맥의 도우미에 묻는다. query 가 비면 folder 를 연다. drive 는 맥에 없을 때 열 드라이브 검색 주소
  | { type: 'files'; query: string; folder?: import('./openApp').MacFolder; kind?: import('./openApp').FileKind; drive?: string }
  | { type: 'budget'; saving: boolean }
  | { type: 'done'; provider: string; /** 지금 모드에서는 소리로 읽지 않는다(회의·수면·프라이버시). 모드를 모르는 위젯 앱이 본다(D-87) */ mute?: boolean }
  // 랭 3.0: 장기 작업 카드(진행 단계·현재 상태). 기존 이벤트는 그대로
  | { type: 'agent_task'; task: AgentTaskDto }
  // 랭 4.5(R45-03): 이어 말하기 상태(목록·고른 대상·초안). null 이면 지움
  | { type: 'dialog'; state: import('./dialog').DialogStateDto | null };


// ---------------- 판독값(오늘 데이터) ----------------
export interface Readout {
  key: string;
  label: string;
  value: string;
  /** ok | stale(오늘 것 아님) | missing */
  state: 'ok' | 'stale' | 'missing';
  href: string | null;
  /** 랭 4.1: 출처·관측 시각·최신/지연/만료/확인 불가 */
  freshness?: Freshness;
}

// ---------------- 설정 ----------------
export interface SettingsDto {
  honorific: string;
  speech: 'formal' | 'casual';
  wakeWord: boolean;
  tts: boolean;
  glyphSet: 'latin' | 'hangul';
  renderMode: 'ascii' | 'dither' | 'mixed';
}
export const DEFAULT_SETTINGS: SettingsDto = {
  honorific: '',
  speech: 'formal',
  wakeWord: false,
  tts: true,
  glyphSet: 'latin',
  renderMode: 'mixed',
};

// =====================================================================
// 랭 2.0 (추가만 한다. 위 정의는 바꾸지 않는다)
// =====================================================================

// ---------------- 기억 2.0 ----------------
export const MEMORY_CATEGORIES = ['profile', 'preference', 'project', 'schedule', 'habit', 'temporary'] as const;
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];
export const MEMORY_CATEGORY_LABEL: Record<MemoryCategory, string> = {
  profile: '기본 정보',
  preference: '선호',
  project: '프로젝트',
  schedule: '일정·계획',
  habit: '습관',
  temporary: '임시',
};
export const MEMORY_IMPORTANCE = ['critical', 'high', 'normal', 'low'] as const;
export type MemoryImportance = (typeof MEMORY_IMPORTANCE)[number];
export const MEMORY_IMPORTANCE_LABEL: Record<MemoryImportance, string> = { critical: '매우 중요', high: '중요', normal: '보통', low: '낮음' };

/** MemoryDto 에 붙는 2.0 필드(목록 API 가 함께 돌려준다) */
export interface MemoryMeta {
  category: MemoryCategory;
  importance: MemoryImportance;
  expiresAt: string | null;
  lastUsedAt: string | null;
  useCount: number;
}
export type MemoryDto2 = MemoryDto & MemoryMeta;

/** 기억 저장 전 검사 결과: 같은 내용이 이미 있거나(중복), 같은 대상에 다른 값이 있으면(충돌) 알려 준다 */
export interface MemoryCheckDto {
  duplicate: MemoryDto2 | null;
  conflict: MemoryDto2 | null;
  suggested: { category: MemoryCategory; importance: MemoryImportance; expiresAt: string | null };
}

// ---------------- 워크플로 실행 추적 ----------------
export const EXECUTION_STATUSES = ['pending_approval', 'dispatching', 'accepted', 'queued', 'in_progress', 'completed', 'failed', 'cancelled', 'timed_out', 'unknown'] as const;
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];
export const EXECUTION_ACTIVE: ExecutionStatus[] = ['dispatching', 'accepted', 'queued', 'in_progress'];
export const EXECUTION_STATUS_LABEL: Record<ExecutionStatus, string> = {
  pending_approval: '승인 대기',
  dispatching: '요청 중',
  accepted: '요청 접수',
  queued: '대기열',
  in_progress: '실행 중',
  completed: '완료',
  failed: '실패',
  cancelled: '취소됨',
  timed_out: '추적 시간 초과',
  unknown: '확인 불가',
};
export interface WorkflowExecutionDto {
  id: string;
  taskId: string | null;
  workflowId: string;
  workflowName: string;
  repository: string;
  branch: string;
  status: ExecutionStatus;
  requestedAt: string;
  dispatchedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  runId: number | null;
  runUrl: string | null;
  conclusion: string | null;
  error: string | null;
  retryCount: number;
  retryOf: string | null;
  initiatedBy: 'user_approval' | 'auto_allowed' | 'retry';
  /** 실패했고 허용 목록에 있으며 같은 워크플로가 돌고 있지 않으면 true(실행은 여전히 승인 필요) */
  retryable: boolean;
}

// ---------------- 변화 감지 ----------------
export const CHANGE_CATEGORIES = ['automation', 'workflow', 'fixedcost', 'market', 'cheongyak', 'system'] as const;
export type ChangeCategory = (typeof CHANGE_CATEGORIES)[number];
export const CHANGE_CATEGORY_LABEL: Record<ChangeCategory, string> = {
  automation: '자동화',
  workflow: '실행 결과',
  fixedcost: '고정비',
  market: '시장·종목',
  cheongyak: '청약',
  system: '시스템',
};
export type ChangeSeverity = 'critical' | 'normal' | 'info';
export interface ChangeEventDto {
  id: string;
  category: ChangeCategory;
  kind: string;
  severity: ChangeSeverity;
  title: string;
  detail: string | null;
  href: string | null;
  detectedAt: string;
  notifyState: 'pending' | 'sent' | 'muted' | 'skipped';
  acknowledgedAt: string | null;
  /** 모닝브리핑·HQ 카톡으로 이미 오는 내용(D-84) */
  via?: Via | null;
}

/** 알림 정책(설정 → 알림 정책). 서버가 판단한다. */
export interface NotifyPrefsDto {
  categories: Record<ChangeCategory, boolean>;
  quietEnabled: boolean;
  /** KST 시(0~23). start > end 면 자정을 넘긴다 */
  quietStart: number;
  quietEnd: number;
  /** 중요 장애는 조용한 시간에도 보낸다 */
  criticalAtNight: boolean;
  /** 시장·보유 종목 변동률 기준(%) */
  marketThreshold: number;
  /** 고정비 전월 대비 변동 기준(%) */
  fixedcostThreshold: number;
  /** 청약 관심 조건(지역·단지명 등 키워드). 비어 있으면 모든 신규 항목 */
  cheongyakKeywords: string[];
}
export const DEFAULT_NOTIFY_PREFS: NotifyPrefsDto = {
  categories: { automation: true, workflow: true, fixedcost: true, market: true, cheongyak: true, system: true },
  quietEnabled: true,
  quietStart: 23,
  quietEnd: 7,
  criticalAtNight: false,
  marketThreshold: 3,
  fixedcostThreshold: 10,
  cheongyakKeywords: [],
};

// ---------------- 반복 루틴 ----------------
export type RoutineSchedule =
  | { type: 'daily'; time: string; until?: string | null }
  | { type: 'weekdays'; time: string; until?: string | null }
  | { type: 'weekends'; time: string; until?: string | null }
  | { type: 'weekly'; days: number[]; time: string; until?: string | null }
  | { type: 'monthly_day'; day: number; time: string; until?: string | null }
  | { type: 'monthly_nth'; nth: number; weekday: number; time: string; until?: string | null }
  | { type: 'interval'; minutes: number; anchor: string; until?: string | null };
export const ROUTINE_ACTIONS = ['message', 'daily_plan', 'week_plan', 'briefing', 'calendar_week', 'automation_report', 'reminders_review', 'fixedcost_check'] as const;
export type RoutineAction = (typeof ROUTINE_ACTIONS)[number];
export const ROUTINE_ACTION_LABEL: Record<RoutineAction, string> = {
  message: '알림',
  daily_plan: '오늘 할 일 정리',
  week_plan: '이번 주 확인할 것',
  briefing: '아침 브리핑',
  calendar_week: '다음 주 일정 정리',
  automation_report: '자동화 결과 정리',
  reminders_review: '리마인더 확인',
  fixedcost_check: '고정비 확인',
};
export interface RoutineDto {
  id: string;
  title: string;
  kind: 'notify' | 'task';
  action: RoutineAction;
  message: string | null;
  schedule: RoutineSchedule;
  scheduleText: string;
  timezone: string;
  paused: boolean;
  skipNext: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: string | null;
}
export interface RoutineRunDto {
  id: number;
  routineId: string;
  routineTitle: string;
  scheduledFor: string;
  status: 'running' | 'done' | 'failed' | 'skipped' | 'missed';
  startedAt: string;
  finishedAt: string | null;
  result: string | null;
}

// ---------------- 캘린더 ----------------
export interface CalendarStatusDto {
  /** 서버에 Google OAuth 클라이언트가 설정됐는지(GOOGLE_CLIENT_ID·GOOGLE_CLIENT_SECRET) */
  configured: boolean;
  connected: boolean;
  needsReauth: boolean;
  /** 연결된 계정의 기본 캘린더 이름(이메일은 보내지 않음) */
  calendar: string | null;
  lastError: { at: string; detail: string } | null;
  redirectUri: string | null;
  demo: boolean;
}
export interface CalendarEventDto {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  recurring: boolean;
  location: string | null;
  href: string | null;
}

// ---------------- 오늘의 실행 계획 ----------------
export type PlanSection = 'top' | 'schedule' | 'easy_to_miss' | 'check' | 'optional';
export interface PlanItemDto {
  id: string;
  section: PlanSection;
  kind: string;
  title: string;
  detail: string | null;
  at: string | null;
  score: number;
  href: string | null;
  /** 모닝브리핑·HQ 카톡으로 이미 오는 내용. 화면에는 보이고 카톡으로는 보내지 않는다(D-84) */
  via?: Via | null;
}
export interface DailyPlanDto {
  range: 'today' | 'week';
  generatedAt: string;
  summary: string;
  items: PlanItemDto[];
  /** 원천별 상태: ok | stale | missing | disconnected. 마지막 갱신 시각 */
  sources: { key: string; label: string; state: 'ok' | 'stale' | 'missing' | 'disconnected'; updatedAt: string | null; note: string | null }[];
}

// ---------------- Claude 맡기기(D-28) ----------------
export type ClaudeMode = 'web' | 'chrome';
/** 누가 처리하나: 내 PC 의 러너 | Claude 클라우드(루틴) */
export type ClaudeExecutor = 'pc' | 'cloud';
export type ClaudeJobStatus = 'queued' | 'running' | 'done' | 'failed' | 'expired' | 'cancelled';
export const CLAUDE_JOB_STATUS_LABEL: Record<ClaudeJobStatus, string> = {
  queued: '기다리는 중',
  running: '찾는 중',
  done: '완료',
  failed: '실패',
  expired: '만료',
  cancelled: '취소됨',
};
/** 어디서 맡겼나: 대화·승인 카드 / 작업함의 맡기기 칸 */
export type ClaudeJobOrigin = 'chat' | 'capture';
/** 작업함에서 맡길 때 고르는 방식: 빠른 요약(클라우드) / 원문 정독(PC 러너) */
export type CaptureMode = 'quick' | 'deep';
export interface ClaudeJobDto {
  id: string;
  taskId: string | null;
  mode: ClaudeMode;
  prompt: string;
  status: ClaudeJobStatus;
  result: string | null;
  sources: SourceChip[];
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  executor: ClaudeExecutor;
  /** 클라우드 세션 주소(claude.ai 만) */
  sessionUrl: string | null;
  origin: ClaudeJobOrigin;
  /** PC 를 기다리는 기한(작업함에서 맡긴 정독만) */
  waitUntil: string | null;
  /** claude.ai 에서 다시 묻기. 개인 내용이 있으면 질문을 넣지 않은 새 대화 주소 */
  askUrl: string;
}
export interface ClaudeRunnerStatusDto {
  /** 러너 토큰이 설정돼 있는가(없으면 claude.ai 링크만) */
  enabled: boolean;
  /** 최근 90초 안에 PC 러너가 물어왔고 Claude 로그인도 살아 있는가 */
  online: boolean;
  /** 러너는 켜졌지만 일을 못 하는 까닭(login: Claude 로그인 만료) */
  problem: 'login' | null;
  seenAt: string | null;
  /** PC 가 꺼져 있을 때 대신 쓰는 Claude 클라우드(루틴): 설정 여부와 오늘 남은 횟수 */
  cloud: { enabled: boolean; left: number; limit: number };
}

// ---------------- MCP 연결(D-63) ----------------
export interface McpConnectionDto {
  id: string;
  name: string;
  /** 앱을 만든 곳(확인된 도메인). 확인할 수 없으면 null */
  domain: string | null;
  /** 이 앱에 허용한 도구의 이름(화면용) */
  tools: string[];
  createdAt: string;
  expiresAt: string | null;
}
export interface McpStatusDto {
  enabled: boolean;
  /** Claude 에 넣을 주소 */
  url: string | null;
  connections: McpConnectionDto[];
}

// ---------------- 내 정보(D-29) ----------------
export type KnowledgeSourceKey = 'portfolio' | 'blog' | 'github' | 'morningbrief' | 'hq' | 'gdrive';
export interface KnowledgeStatusDto {
  sources: { portfolio: string[]; blog: string[]; github: string[] };
  counts: Partial<Record<KnowledgeSourceKey, number>>;
  lastSyncAt: string | null;
  /** 아직 본문(README·글)을 읽지 않은 문서 수 */
  pending: number;
  errors: Record<string, string>;
  /** 구글 연결에 드라이브 읽기 권한이 있는가 */
  drive: boolean;
}

// =====================================================================
// 랭 3.0 (추가만 한다. 위 정의는 바꾸지 않는다)
// =====================================================================

// ---------------- Task Engine ----------------
export const AGENT_TASK_STATUSES = ['draft', 'planning', 'pending_approval', 'queued', 'running', 'waiting_user', 'paused', 'completed', 'failed', 'cancelled', 'expired'] as const;
export type AgentTaskStatus = (typeof AGENT_TASK_STATUSES)[number];
export const AGENT_TASK_STATUS_LABEL: Record<AgentTaskStatus, string> = {
  draft: '초안',
  planning: '계획 중',
  pending_approval: '승인 대기',
  queued: '대기 중',
  running: '진행 중',
  waiting_user: '확인 필요',
  paused: '멈춤',
  completed: '완료',
  failed: '실패',
  cancelled: '취소됨',
  expired: '만료',
};
/** 끝난 상태: 더 이상 실행·전이가 없다 */
export const AGENT_TASK_TERMINAL: AgentTaskStatus[] = ['completed', 'failed', 'cancelled', 'expired'];
export type AgentStepStatus = 'pending' | 'running' | 'waiting_approval' | 'waiting_user' | 'done' | 'failed' | 'skipped' | 'cancelled';
export const AGENT_STEP_STATUS_LABEL: Record<AgentStepStatus, string> = {
  pending: '대기',
  running: '실행 중',
  waiting_approval: '승인 대기',
  waiting_user: '확인 필요',
  done: '완료',
  failed: '실패',
  skipped: '건너뜀',
  cancelled: '취소됨',
};
export type AgentTaskSource = 'chat' | 'voice' | 'suggestion' | 'goal' | 'api';
export interface AgentStepDto {
  id: string;
  seq: number;
  title: string;
  tool: string;
  toolLabel: string;
  risk: Risk;
  requiresApproval: boolean;
  status: AgentStepStatus;
  output: string | null;
  error: string | null;
  attempts: number;
  approvalTaskId: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  /** 사용자에게 넘긴 단계(로그인·직접 확인)의 안내 */
  handoff?: { title: string; links: SourceChip[]; checklist: string[] } | null;
  /** 랭 4.1: 선행 단계 번호(null = 이전 방식), 필수 여부, 실행 후 검증 상태 */
  dependsOn?: number[] | null;
  required?: boolean;
  verifyStatus?: StepVerifyStatus | string | null;
  verifyDetail?: string | null;
}
export interface AgentTaskDto {
  id: string;
  title: string;
  description: string;
  taskType: string;
  status: AgentTaskStatus;
  priority: number;
  source: AgentTaskSource;
  goalId: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  nextRunAt: string | null;
  deadline: string | null;
  currentStep: number;
  totalSteps: number;
  summary: string | null;
  error: string | null;
  retryCount: number;
  approvalState: 'none' | 'waiting' | 'approved' | 'rejected';
  waitingReason: string | null;
  lastActivityAt: string;
  /** 랭 4.1: 최종 결과(상태 11종과 별개). 부분 완료·거절·확인 불가는 성공이 아니다 */
  outcome?: TaskOutcome | null;
  steps: AgentStepDto[];
}

// ---------------- Connector & Permission Hub ----------------
export type ConnectorStatus = 'connected' | 'needs_connection' | 'auth_expired' | 'rate_limited' | 'temporary_error' | 'disabled';
export const CONNECTOR_STATUS_LABEL: Record<ConnectorStatus, string> = {
  connected: '연결됨',
  needs_connection: '연결 필요',
  auth_expired: '인증 만료',
  rate_limited: '사용량 제한',
  temporary_error: '일시적 오류',
  disabled: '꺼짐',
};
export type PermissionMode = 'allow' | 'ask' | 'deny';
export const PERMISSION_MODE_LABEL: Record<PermissionMode, string> = { allow: '허용', ask: '매번 승인', deny: '거부' };
export interface ConnectorActionDto {
  id: string;
  label: string;
  tools: string[];
  risk: Risk;
  /** 이 액션에 고를 수 있는 모드(A3 는 허용이 없다, A4 는 항상 차단) */
  modes: PermissionMode[];
  mode: PermissionMode;
  /** 사용자가 바꾼 값인지(아니면 기본값) */
  custom: boolean;
  expiresAt: string | null;
  once: boolean;
}
export interface ConnectorDto {
  id: string;
  name: string;
  category: string;
  description: string;
  authType: 'none' | 'oauth' | 'token' | 'binding' | 'runner';
  status: ConnectorStatus;
  enabled: boolean;
  usageLimit: string | null;
  lastConnectedAt: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  manageHref: string | null;
  actions: ConnectorActionDto[];
}

// ---------------- 목표 · 제안 ----------------
export const GOAL_CATEGORIES = ['study', 'health', 'money', 'project', 'life', 'general'] as const;
export type GoalCategory = (typeof GOAL_CATEGORIES)[number];
export const GOAL_CATEGORY_LABEL: Record<GoalCategory, string> = { study: '공부·자격증', health: '건강', money: '돈', project: '프로젝트', life: '생활', general: '일반' };
export type GoalStatus = 'active' | 'paused' | 'done' | 'dropped';
export const GOAL_STATUS_LABEL: Record<GoalStatus, string> = { active: '진행 중', paused: '멈춤', done: '달성', dropped: '그만둠' };
export interface GoalStepDto {
  id: string;
  seq: number;
  title: string;
  status: 'todo' | 'done' | 'skipped';
  doneAt: string | null;
  doneBy: 'user' | 'task' | null;
  taskId: string | null;
}
export interface GoalDto {
  id: string;
  title: string;
  description: string;
  category: GoalCategory;
  status: GoalStatus;
  priority: number;
  createdAt: string;
  targetDate: string | null;
  /** 끝낸 단계 / 전체 단계(건너뛴 단계 제외). 단계가 없으면 null — 지어내지 않는다 */
  progress: { done: number; total: number; percent: number } | null;
  nextAction: string | null;
  completedAt: string | null;
  steps: GoalStepDto[];
  relatedTaskIds: string[];
}
export type SuggestionStatus = 'new' | 'accepted' | 'dismissed' | 'snoozed' | 'expired' | 'converted_to_task';
export interface SuggestionDto {
  id: string;
  kind: string;
  title: string;
  reason: string;
  source: Record<string, unknown>;
  relatedGoalId: string | null;
  relatedTaskId: string | null;
  priority: number;
  status: SuggestionStatus;
  createdAt: string;
  expiresAt: string | null;
  /** 수락하면 작업으로 만들 수 있는가 */
  actionable: boolean;
}
export interface ProactivePrefsDto {
  enabled: boolean;
  kinds: Record<string, boolean>;
  /** 하루 새 제안 최대 수 */
  maxPerDay: number;
}
export const DEFAULT_PROACTIVE_PREFS: ProactivePrefsDto = {
  enabled: true,
  kinds: { goal_stalled: true, goal_deadline: true, task_stuck: true, automation_failing: true, fixedcost_up: true, approval_waiting: true, anniversary_prep: true },
  maxPerDay: 3,
};
export interface TaskNotifyPrefsDto {
  /** 사용자 확인이 필요할 때(승인·직접 확인) 알림 */
  waiting: boolean;
  completed: boolean;
  failed: boolean;
}
export const DEFAULT_TASK_NOTIFY_PREFS: TaskNotifyPrefsDto = { waiting: true, completed: false, failed: true };

// ---------------- 활동 기록 · 자기 진단 ----------------
export interface ActivityDto {
  id: number;
  at: string;
  kind: string;
  actor: 'user' | 'rang' | 'system';
  taskId: string | null;
  goalId: string | null;
  suggestionId: string | null;
  tool: string | null;
  summary: string;
}
export type HealthState = 'healthy' | 'degraded' | 'disconnected' | 'error' | 'unknown';
export const HEALTH_STATE_LABEL: Record<HealthState, string> = { healthy: '정상', degraded: '저하', disconnected: '연결 안 됨', error: '오류', unknown: '확인 불가' };
export interface HealthCheckDto {
  key: string;
  label: string;
  state: HealthState;
  detail: string;
  /** 사람이 할 일(자동으로 고치지 않는다) */
  fix: string | null;
  /** 무엇을 보고 판단했는지. 예전 점검에는 없다 */
  basis?: string;
  /** 마지막으로 실제 성공을 확인한 시각. 모르면 null */
  lastOkAt?: string | null;
}
export interface DiagnosticsDto {
  at: string;
  mode: 'quick' | 'full';
  overall: HealthState;
  checks: HealthCheckDto[];
  usage: { neurons: number; neuronLimit: number; gemini: number; geminiLimit: number; fetches: number; fetchLimit: number };
}
/** 콘솔 요약: 진행 중 작업·확인 필요·제안·시스템 이상(외부 호출 없이 DB 만) */
export interface AgentOverviewDto {
  running: { id: string; title: string; status: AgentTaskStatus; currentStep: number; totalSteps: number }[];
  waiting: { id: string; title: string; reason: string | null }[];
  suggestion: { id: string; title: string; reason: string } | null;
  system: { overall: HealthState; at: string | null; issues: string[] };
}

// ---------------- 랭 4.1 ----------------
export type StepVerifyStatus = 'not_needed' | 'pending' | 'verified' | 'mismatch' | 'unknown' | 'blocked';
export type TaskOutcome = 'succeeded' | 'partial' | 'rejected' | 'failed' | 'unknown' | 'cancelled';
export const STEP_VERIFY_LABEL: Record<StepVerifyStatus, string> = {
  not_needed: '',
  pending: '추적 중',
  verified: '확인됨',
  mismatch: '결과 다름',
  unknown: '확인 불가',
  blocked: '선행 단계 때문에 막힘',
};
export const TASK_OUTCOME_LABEL: Record<TaskOutcome, string> = {
  succeeded: '모두 확인됨',
  partial: '부분 완료',
  rejected: '거절됨',
  failed: '실패',
  unknown: '확인 불가',
  cancelled: '취소됨',
};
