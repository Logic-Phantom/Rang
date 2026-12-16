// 프런트·Worker 공용 정의(타입·상수만 — zod 스키마는 shared/schemas.ts, 프런트 번들에 넣지 않음).
// 문자열 값은 D1에 그대로 저장되므로 바꾸지 않는다.

// ---------------- 얼굴 상태 ----------------
export const FACE_STATES = ['idle', 'listening', 'thinking', 'working', 'speaking', 'alert'] as const;
export type FaceState = (typeof FACE_STATES)[number];
export const FACE_STATE_LABEL: Record<FaceState, string> = {
  idle: '대기',
  listening: '듣는 중',
  thinking: '생각 중',
  working: '작업 중',
  speaking: '말하는 중',
  alert: '확인 필요',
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
  | { type: 'handoff'; title: string; links: SourceChip[]; checklist: string[]; /** 카드 첫 문장(없으면 기본 문구) */ lead?: string }
  | { type: 'budget'; saving: boolean }
  | { type: 'done'; provider: string };


// ---------------- 판독값(오늘 데이터) ----------------
export interface Readout {
  key: string;
  label: string;
  value: string;
  /** ok | stale(오늘 것 아님) | missing */
  state: 'ok' | 'stale' | 'missing';
  href: string | null;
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
export type ClaudeJobStatus = 'queued' | 'running' | 'done' | 'failed' | 'expired' | 'cancelled';
export const CLAUDE_JOB_STATUS_LABEL: Record<ClaudeJobStatus, string> = {
  queued: '기다리는 중',
  running: '찾는 중',
  done: '완료',
  failed: '실패',
  expired: '만료',
  cancelled: '취소됨',
};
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
}
export interface ClaudeRunnerStatusDto {
  /** 러너 토큰이 설정돼 있는가(없으면 claude.ai 링크만) */
  enabled: boolean;
  /** 최근 90초 안에 PC 러너가 물어왔는가 */
  online: boolean;
  seenAt: string | null;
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
