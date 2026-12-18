// R50-01 상황 판단: 사실 → 연관 항목 → 충돌/기회 → 우선순위 → 제안. AI 없이 규칙으로만 계산한다.
export const INSIGHT_RULES = ['schedule_conflict', 'weather_outing', 'return_window', 'anniversary_tasks', 'subscription_dup', 'price_total', 'automation_stale_brief', 'goal_free_time'] as const;
export type InsightRuleId = (typeof INSIGHT_RULES)[number];
export const INSIGHT_RULE_LABEL: Record<InsightRuleId, string> = {
  schedule_conflict: '일정·준비시간 충돌',
  weather_outing: '날씨와 외출',
  return_window: '반품 기한과 빈 시간',
  anniversary_tasks: '기념일 준비와 미완료 작업',
  subscription_dup: '구독 갱신과 고정비 중복',
  price_total: '배송비 포함 목표가',
  automation_stale_brief: '자동화 실패와 오래된 브리핑',
  goal_free_time: '목표 정체와 가능한 작업 시간',
};

/** 근거 하나: 어떤 데이터(종류·id)의 어느 버전(etag·수정 시각·값)을 언제 기준으로 봤는지 */
export interface InsightEvidence {
  type: 'event' | 'life' | 'date' | 'task' | 'price' | 'brief' | 'workflow' | 'goal' | 'alert' | 'setting';
  id: string;
  version: string;
  label: string;
  asOf: string | null;
  href: string | null;
}
export type InsightImpact = 'high' | 'medium' | 'low';
export const INSIGHT_IMPACT_LABEL: Record<InsightImpact, string> = { high: '피해 가능 큼', medium: '불편', low: '참고' };

export interface InsightAction {
  label: string;
  /** open: 화면 이동, chat: 대화로 보내기(승인이 필요한 일은 그 대화에서 카드), none: 정보만 */
  kind: 'open' | 'chat' | 'none';
  href?: string;
  text?: string;
}

export interface InsightDto {
  id: string;
  ruleId: InsightRuleId;
  ruleLabel: string;
  title: string;
  /** 확인된 사실(근거에서 바로 나온 것) */
  facts: string[];
  /** 연관 항목·충돌/기회 판단 */
  finding: string;
  evidence: InsightEvidence[];
  asOf: string;
  impact: InsightImpact;
  deadline: string | null;
  /** 확정이 아닌 부분(오래된 값·모르는 값·추론). null 이면 근거만으로 확정 */
  uncertainty: string | null;
  action: InsightAction | null;
  /** 이 제안이 저절로 사라지는 조건 */
  release: string;
  dedupeKey: string;
  versionKey: string;
  status: 'open' | 'dismissed' | 'accepted' | 'released';
  /** 정렬 순서(0 이 먼저) */
  order: number;
}

export interface InsightPrefsDto {
  on: boolean;
  /** 하루 새로 보여 줄 최대 수 */
  maxPerDay: number;
  /** 같은 조건이면 이 순서가 먼저(사용자 우선순위) */
  ruleOrder: InsightRuleId[];
  rules: Partial<Record<InsightRuleId, boolean>>;
  /** 일정 앞 준비 시간(분). 사용자가 넣은 값만 쓴다(없으면 준비시간 충돌은 보지 않음) */
  prepMinutes: number | null;
}
export const DEFAULT_INSIGHT_PREFS: InsightPrefsDto = { on: true, maxPerDay: 5, ruleOrder: [...INSIGHT_RULES], rules: {}, prepMinutes: null };

export interface InsightListDto {
  /** 오늘 상위 3개 */
  top: InsightDto[];
  more: InsightDto[];
  asOf: string;
  /** 읽지 못한 원천·꺼진 규칙 등(그대로 보여 줌) */
  notes: string[];
}
