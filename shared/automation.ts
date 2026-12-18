// R50-03 조건부 자동화: 허용된 trigger + typed conditions + action + 쿨다운 + 시간대. 임의 코드·eval·자유 URL 없음.
import type { RoutineSchedule } from './types';

export type AutomationTrigger = { type: 'schedule'; schedule: RoutineSchedule } | { type: 'watch'; everyMin: number };
export type AutomationCondition =
  | { type: 'rain_today'; minPct: number }
  | { type: 'has_outing_today' }
  | { type: 'workflow_fail_streak'; key: string | null; count: number }
  | { type: 'fixedcost_increase'; minIncreaseMinor: number; currency: 'KRW' }
  | { type: 'price_total_at_most'; watchId: string | null; maxMinor: number; currency: 'KRW' };
export type AutomationAction =
  | { type: 'notify'; text: string }
  | { type: 'notify_before_outing'; leadMin: number }
  | { type: 'next_week_summary' }
  | { type: 'rerun_workflow'; key: string };
export interface AutomationWindow {
  startH: number;
  endH: number;
}
export interface AutomationSpec {
  trigger: AutomationTrigger;
  conditions: AutomationCondition[];
  action: AutomationAction;
  window: AutomationWindow | null;
}
export const AUTOMATION_TEMPLATES = ['rain_outing', 'workflow_fail_twice', 'fixedcost_up', 'price_under', 'friday_next_week'] as const;
export type AutomationTemplate = (typeof AUTOMATION_TEMPLATES)[number];
export const AUTOMATION_TEMPLATE_LABEL: Record<AutomationTemplate, string> = {
  rain_outing: '비 오는 날 외출 전 알림',
  workflow_fail_twice: '자동화 연속 2회 실패 알림',
  fixedcost_up: '고정비 전월 대비 10만 원 이상 증가',
  price_under: '재고 있고 총액 10만 원 이하',
  friday_next_week: '금요일 다음 주 일정 요약',
};
export const AUTOMATION_TEMPLATE_TEXT: Record<AutomationTemplate, string> = {
  rain_outing: '비 오면 외출 1시간 전에 알려줘',
  workflow_fail_twice: '자동화가 2번 연속 실패하면 알려줘',
  fixedcost_up: '고정비가 지난달보다 10만 원 이상 늘면 알려줘',
  price_under: '가격 감시 상품이 재고 있고 배송비 포함 10만 원 이하면 알려줘',
  friday_next_week: '매주 금요일 오후 5시에 다음 주 일정 요약해서 알려줘',
};

export interface AutomationDto {
  id: string;
  name: string;
  template: string | null;
  spec: AutomationSpec;
  preview: string;
  enabled: boolean;
  cooldownMin: number;
  maxRuns: number | null;
  runCount: number;
  lastMet: boolean | null;
  lastEvalAt: string | null;
  lastFiredAt: string | null;
  /** 이 자동화가 하는 일의 위험 등급(A2·A3 는 승인 카드까지만) */
  risk: 'A1' | 'A2';
}
export interface AutomationRunDto {
  id: string;
  automationId: string;
  mode: 'live' | 'dry';
  outcome: 'fired' | 'skipped' | 'failed' | 'approval';
  detail: string;
  taskId: string | null;
  at: string;
}
export interface AutomationDraftDto {
  name: string;
  template: AutomationTemplate | null;
  spec: AutomationSpec;
  preview: string;
  cooldownMin: number;
  maxRuns: number | null;
  /** 해석에서 확정하지 못한 부분(예: 상품 이름 모름 → 전체 감시) */
  notes: string[];
}
