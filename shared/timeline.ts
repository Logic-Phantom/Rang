// R45-02 통합 타임라인·검색 공용 타입
export const TIMELINE_CATEGORIES = ['schedule', 'task', 'purchase', 'deadline', 'approval', 'run', 'change'] as const;
export type TimelineCategory = (typeof TIMELINE_CATEGORIES)[number];
export const TIMELINE_CATEGORY_LABEL: Record<TimelineCategory, string> = {
  schedule: '일정',
  task: '할 일·알림',
  purchase: '구매',
  deadline: '마감',
  approval: '승인',
  run: '실행',
  change: '변화',
};
/** 예정(아직) · 완료(실제로 끝남) · 실패 · 취소 · 기록(지난 일정·변화 등) */
export const TIMELINE_PHASES = ['planned', 'done', 'failed', 'cancelled', 'info'] as const;
export type TimelinePhase = (typeof TIMELINE_PHASES)[number];
export const TIMELINE_PHASE_LABEL: Record<TimelinePhase, string> = { planned: '예정', done: '완료', failed: '실패', cancelled: '취소', info: '기록' };

export interface TimelineEntryDto {
  /** 같은 사건을 접는 키(task:id, cal:id, life:id:역할 …) */
  key: string;
  at: string;
  /** 날짜 전용(마감·종일 일정): 현지 날짜를 그대로 보여 준다 */
  date: string | null;
  category: TimelineCategory;
  phase: TimelinePhase;
  status: string;
  title: string;
  source: string;
  ref: { type: string; id: string };
  href: string | null;
  /** 접힌 같은 사건 수(활동 기록 등) */
  folded: number;
}
export interface TimelinePageDto {
  items: TimelineEntryDto[];
  nextCursor: string | null;
  range: { from: string; to: string };
  /** 일부 출처를 못 읽었으면 이유 */
  notes: string[];
}

export const SEARCH_TYPES = ['memory', 'conversation', 'life', 'inbox', 'task', 'run', 'schedule', 'activity', 'person', 'date'] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];
export const SEARCH_TYPE_LABEL: Record<SearchType, string> = {
  memory: '기억',
  conversation: '대화 요약',
  life: '생활 장부',
  inbox: 'Inbox',
  task: '작업함',
  run: '실행',
  schedule: '일정',
  activity: '활동',
  person: '사람',
  date: '중요한 날',
};
export interface SearchHitDto {
  type: SearchType;
  id: string;
  title: string;
  snippet: string | null;
  at: string | null;
  href: string | null;
  score: number;
  /** 왜 나왔는지(보증 2027-12-10까지 등) */
  reason: string | null;
}
export interface SearchScopeDto {
  range: { from: string; to: string; label: string } | null;
  types: SearchType[];
  conditions: string[];
  terms: string[];
  /** 검색하지 못한 곳·이유(범위 제한 표시) */
  excluded: string[];
}
export interface SearchResultDto {
  hits: SearchHitDto[];
  scope: SearchScopeDto;
}
