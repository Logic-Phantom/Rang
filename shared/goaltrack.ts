// 랭 6.0(R60-02) 목표 추적과 반복 문제 — 공용 타입.
// 근거 있는 완료만 진척에 넣고, 근거 없이 “끝냄”으로 적은 것은 따로 보여 준다.

export interface TrackStepDto {
  id: string;
  seq: number;
  title: string;
  status: 'todo' | 'done' | 'skipped';
  /** 완료 근거가 있는가(연결된 작업이 끝남 또는 적어 둔 근거) */
  backed: boolean;
  proof: string | null;
  estimateMin: number | null;
  dueDate: string | null;
  evidence: string | null;
  taskId: string | null;
  task: { title: string; status: string; result: string } | null;
  overdueDays: number;
}
export interface GoalNeedDto {
  goalId: string;
  stepId: string | null;
  title: string;
  need: 'estimate' | 'target' | 'steps';
  ask: string;
}
export interface CapacityDto {
  /** 이 날까지의 빈 시간 */
  until: string;
  /** 마감이 멀어 앞쪽 며칠만 계산했으면 true */
  partial: boolean;
  freeMin: number;
  /** 마감이 같거나 이른 다른 목표까지 합친 필요 시간 */
  needMin: number;
  enough: boolean;
}
export interface BottleneckDto {
  kind: 'overdue' | 'waiting' | 'failed' | 'declined' | 'idle' | 'capacity';
  text: string;
  evidence: string;
  href: string;
}
export interface GoalTrackDto {
  id: string;
  title: string;
  targetDate: string | null;
  verified: { done: number; total: number; percent: number } | null;
  /** 근거 없이 끝냄으로 적은 단계 수 */
  claimed: number;
  /** 남은 소요(분): 적어 둔 것만 더한다. 모르는 단계 수는 unknownEstimates */
  remainingMin: number;
  unknownEstimates: number;
  capacity: CapacityDto | null;
  bottlenecks: BottleneckDto[];
  steps: TrackStepDto[];
}
export interface PlanBlockDto {
  goalId: string;
  goalTitle: string;
  stepId: string;
  stepTitle: string;
  start: string;
  end: string;
}
export interface GoalPlanDto {
  from: string;
  to: string;
  blocks: PlanBlockDto[];
  /** 계획 전 → 후 */
  diff: { goalId: string; title: string; remainingMin: number; plannedMin: number; leftMin: number }[];
  freeBeforeMin: number;
  freeAfterMin: number;
}
export interface GoalReviewDto {
  today: string;
  goals: GoalTrackDto[];
  needs: GoalNeedDto[];
  plan: GoalPlanDto | null;
  /** 캘린더를 못 읽었으면 이유(계획을 만들지 않는다) */
  calendarNote: string | null;
  taskOptions: { id: string; title: string; status: string }[];
}

export interface RepeatFailureDto {
  key: string;
  service: string;
  task: string;
  stage: string;
  count: number;
  firstAt: string;
  lastAt: string;
  /** 마지막 실패 뒤 성공한 시각. 없으면 미해결 */
  recoveredAt: string | null;
  /** 복구된 구간들의 평균(분). 복구가 한 번도 없으면 null */
  avgRecoveryMin: number | null;
  unresolved: boolean;
}
export interface RepeatBehaviorDto {
  key: string;
  kind: 'postpone' | 'ignore';
  label: string;
  count: number;
  firstAt: string;
  lastAt: string;
}
export interface PreferenceConflictDto {
  key: string;
  title: string;
  before: string;
  after: string;
  ask: string;
  changeLabel: string;
}
export interface PatternsDto {
  since: string;
  failures: RepeatFailureDto[];
  unknownRuns: number;
  behaviors: RepeatBehaviorDto[];
  conflicts: PreferenceConflictDto[];
}

/** 분 → "3시간 30분" */
export function durKo(min: number): string {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return h ? `${h}시간${m ? ` ${m}분` : ''}` : `${m}분`;
}
