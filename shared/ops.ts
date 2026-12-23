// 개인 운영 레이어(D-67) 공용 타입과 표시 이름: 액션 인박스 · 자동화 건강검진 · 결정과 약속.

// ---------------- 인박스 ----------------
export const IMPORTANCES = ['urgent', 'high', 'normal', 'low'] as const;
export type Importance = (typeof IMPORTANCES)[number];
export const IMPORTANCE_LABEL: Record<Importance, string> = { urgent: '긴급', high: '높음', normal: '보통', low: '낮음' };

/** closed: 원인이 사라져 시스템이 닫은 것. 사용자가 누른 완료(completed)와 섞지 않는다 */
export type InboxState = 'new' | 'in_progress' | 'snoozed' | 'completed' | 'dismissed' | 'closed';
export const INBOX_STATE_LABEL: Record<InboxState, string> = { new: '새 항목', in_progress: '진행 중', snoozed: '보류', completed: '완료', dismissed: '숨김', closed: '자동 종료' };

export const INBOX_TABS = ['unread', 'action', 'snoozed', 'done'] as const;
export type InboxTab = (typeof INBOX_TABS)[number];

export const INBOX_ACTIONS = ['read', 'start', 'snooze', 'complete', 'dismiss', 'reopen', 'importance'] as const;
export type InboxAction = (typeof INBOX_ACTIONS)[number];

export interface InboxItemView {
  id: string;
  kindLabel: string;
  title: string;
  summary: string | null;
  state: InboxState;
  unread: boolean;
  importance: Importance;
  /** 중요도를 이렇게 정한 이유(규칙 그대로) */
  importanceWhy: string[];
  /** 사용자가 직접 정했는지 */
  importanceSet: boolean;
  detectedAt: string;
  lastAt: string;
  dueAt: string | null;
  overdue: boolean;
  snoozeUntil: string | null;
  occurrences: number;
  sensitivity: 'normal' | 'private';
  /** old: 오래 갱신되지 않음, source_gone: 원본이 지워져 확인 불가 */
  stale: 'old' | 'source_gone' | null;
  /** 랭 안의 화면 */
  href: string;
  /** 바깥 원본(허용한 주소만) */
  sourceUrl: string | null;
  history: { at: string; actor: 'user' | 'system'; from: InboxState; to: InboxState }[];
}

export interface InboxSource {
  key: string;
  label: string;
  state: 'linked' | 'broken' | 'unlinked';
  detail: string | null;
}
export interface InboxView {
  tab: InboxTab;
  items: InboxItemView[];
  counts: Record<InboxTab, number>;
  /** 작업함에서 맡겨 두고 PC 를 기다리는 일 수(카드로 다시 만들지 않는다) */
  waitingCaptures: number;
  sources: InboxSource[];
}

// ---------------- 건강검진 ----------------
export const HEALTH_LABEL = {
  ok: '정상',
  ran: '실행 성공, 결과물 미확인',
  waiting: '대기',
  failed: '실패',
  failed_repeat: '반복 실패',
  missed: '실행 기록 없음',
  empty_output: '결과물 없음',
  stale: '오래된 데이터',
  source_error: '권한·API 이상',
  fallback: '모델 폴백',
  unknown: '판단 보류',
  unlinked: '미연결',
  unwatched: '미감시',
} as const;
export type HealthState = keyof typeof HEALTH_LABEL;
export const HEALTH_PROBLEMS: readonly HealthState[] = ['failed', 'failed_repeat', 'missed', 'empty_output', 'stale', 'source_error', 'fallback'];

export interface HealthRow {
  key: string;
  label: string;
  state: HealthState;
  /** 이렇게 판단한 근거 한두 문장 */
  reason: string;
  /** 권하는 조치(문제가 있을 때만). 랭이 대신 실행하지 않는다 */
  suggestion: string | null;
  /** 예정 시각(KST)과 기준 */
  schedule: string | null;
  lastRunAt: string | null;
  outputAt: string | null;
  sourceUrl: string | null;
}
export interface HealthView {
  checkedAt: string | null;
  rows: HealthRow[];
  /** 공통 실행 요약을 읽을 수 있는지와 이유 */
  summaryLink: { state: 'unlinked'; reason: string };
}

// ---------------- 결정·약속 ----------------
export type RecordKind = 'decision' | 'commitment';
export const DECISION_STATUS_LABEL = { candidate: '검토 후보', decided: '결정됨', review: '재검토', superseded: '대체됨' } as const;
export const COMMITMENT_STATUS_LABEL = { planned: '예정', doing: '진행 중', waiting: '대기', hold: '보류', done: '완료', cancelled: '취소' } as const;
export type DecisionStatus = keyof typeof DECISION_STATUS_LABEL;
export type CommitmentStatus = keyof typeof COMMITMENT_STATUS_LABEL;
export type RecordStatus = DecisionStatus | CommitmentStatus;
export const recordStatusLabel = (s: RecordStatus): string => ({ ...DECISION_STATUS_LABEL, ...COMMITMENT_STATUS_LABEL })[s];

export interface RecordFields {
  title: string;
  content: string;
  /** 결정한 이유 */
  reason: string;
  project: string;
  /** 다시 검토할 조건 */
  reviewCondition: string;
  /** 완료 결과 */
  result: string;
}
/** overdue: 기한이 지남, week: 7일 안에 확인, long_hold: 30일 넘게 멈춤 */
export type ReviewBucket = 'overdue' | 'week' | 'long_hold';

export interface RecordView extends RecordFields {
  id: string;
  kind: RecordKind;
  status: RecordStatus;
  sensitivity: 'normal' | 'private';
  /** 비공개라 목록에서 내용을 뺐다(열면 보인다) */
  withheld: boolean;
  dueDate: string | null;
  reviewDate: string | null;
  decidedAt: string | null;
  doneAt: string | null;
  supersededBy: string | null;
  createdAt: string;
  updatedAt: string;
  buckets: ReviewBucket[];
}
export interface RecordHistoryView {
  at: string;
  action: string;
  /** 바뀌기 전 값(바뀐 것만) */
  before: Partial<Record<string, string | null>>;
}
/** 저장 전 확인용 초안. 서버에 남지 않는다 */
export interface RecordDraft {
  kind: RecordKind;
  /** 확정이 아닌 표현이라 검토 후보로만 제안 */
  tentative: boolean;
  title: string;
  dueDate: string | null;
  reviewDate: string | null;
  sensitivity: 'normal' | 'private';
}
