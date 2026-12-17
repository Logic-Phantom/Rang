// 작업 상태 전이 규칙(랭 3.0 §2-3). 전이는 항상 "지금 상태가 from 중 하나일 때만" 조건부 UPDATE 로 한다(경합·중복 방지).
import type { AgentTaskStatus } from '../../../shared/types';

export const TRANSITIONS: Record<AgentTaskStatus, AgentTaskStatus[]> = {
  draft: ['planning', 'queued', 'cancelled'],
  planning: ['queued', 'failed', 'cancelled'],
  // 어떤 단계가 승인 카드를 기다린다
  pending_approval: ['queued', 'paused', 'cancelled', 'expired', 'failed'],
  queued: ['running', 'paused', 'cancelled', 'expired'],
  running: ['queued', 'pending_approval', 'waiting_user', 'paused', 'completed', 'failed', 'cancelled'],
  // 사용자에게 넘긴 단계(직접 확인·로그인 필요·결과 확인)
  waiting_user: ['queued', 'paused', 'cancelled', 'expired', 'failed'],
  // 멈춘 작업은 자동으로 돌지 않는다. 사용자가 재개해야 queued 로 간다
  paused: ['queued', 'cancelled', 'expired'],
  // 실패는 사용자가 "다시 해"라고 할 때만 마지막 체크포인트부터 다시
  failed: ['queued'],
  completed: [],
  cancelled: [],
  expired: [],
};

export function canTransition(from: AgentTaskStatus, to: AgentTaskStatus): boolean {
  return TRANSITIONS[from]?.includes(to) ?? false;
}

/** to 로 갈 수 있는 출발 상태 목록 */
export function sourcesFor(to: AgentTaskStatus): AgentTaskStatus[] {
  return (Object.keys(TRANSITIONS) as AgentTaskStatus[]).filter((s) => TRANSITIONS[s].includes(to));
}

/** 사용자 조작별로 허용되는 출발 상태 */
export const CONTROL_FROM = {
  pause: ['queued', 'running', 'waiting_user', 'pending_approval'] as AgentTaskStatus[],
  resume: ['paused'] as AgentTaskStatus[],
  cancel: ['draft', 'planning', 'queued', 'running', 'waiting_user', 'pending_approval', 'paused'] as AgentTaskStatus[],
  retry: ['failed'] as AgentTaskStatus[],
};

/** 아직 끝나지 않아 사용자가 "그 작업"이라고 부를 수 있는 상태 */
export const OPEN_STATUSES: AgentTaskStatus[] = ['draft', 'planning', 'queued', 'running', 'waiting_user', 'pending_approval', 'paused'];
