// R41-01 단계 의존성 그래프와 최종 결과 계산(순수 함수, 단위 시험 대상).
// - dependsOn: 선행 단계 번호(1부터). 없는 번호·자기 참조·순환은 거절한다.
// - 선행 단계가 거절·실패·확인 불가면 기본적으로 막는다. 의존이 없는 단계와 결과 요약은 계속 간다.
// - 부분 완료·거절·확인 불가는 성공으로 세지 않는다.

export type OnFail = 'block' | 'stop';

export interface GraphStepInput {
  dependsOn?: number[];
  required?: boolean;
  onFailure?: OnFail;
  onRejected?: OnFail;
}

export type GraphError = { code: 'unknown_ref' | 'self_ref' | 'cycle' | 'bad_ref'; message: string; step: number };

/** 단계 번호(1부터)를 기준으로 검사하고, 선행이 먼저 오도록(안정) 정렬한 순서를 돌려준다 */
export function validateGraph(steps: GraphStepInput[]): { ok: true; order: number[] } | { ok: false; error: GraphError } {
  const n = steps.length;
  for (let i = 0; i < n; i++) {
    for (const d of steps[i]!.dependsOn ?? []) {
      if (!Number.isInteger(d)) return { ok: false, error: { code: 'bad_ref', step: i + 1, message: `${i + 1}단계의 선행 단계 번호가 올바르지 않아요.` } };
      if (d === i + 1) return { ok: false, error: { code: 'self_ref', step: i + 1, message: `${i + 1}단계가 자기 자신을 기다리게 되어 있어요.` } };
      if (d < 1 || d > n) return { ok: false, error: { code: 'unknown_ref', step: i + 1, message: `${i + 1}단계가 없는 단계(${d})를 기다리게 되어 있어요.` } };
    }
  }
  // Kahn 정렬(같은 조건이면 원래 순서)
  const indeg = steps.map((s) => new Set(s.dependsOn ?? []).size);
  const order: number[] = [];
  const done = new Set<number>();
  while (order.length < n) {
    const next = steps.findIndex((_, i) => !done.has(i + 1) && indeg[i] === 0);
    if (next < 0) {
      const stuck = steps.findIndex((_, i) => !done.has(i + 1));
      return { ok: false, error: { code: 'cycle', step: stuck + 1, message: `단계끼리 서로를 기다리는 순환이 있어요(${stuck + 1}단계부터).` } };
    }
    done.add(next + 1);
    order.push(next + 1);
    steps.forEach((s, i) => {
      if (!done.has(i + 1) && new Set(s.dependsOn ?? []).has(next + 1)) indeg[i]!--;
    });
  }
  return { ok: true, order };
}

/** 실행 중 단계 상태(저장소 값 그대로) */
export interface RunStep {
  seq: number;
  status: string; // pending | running | waiting_approval | waiting_user | done | failed | skipped | cancelled
  error?: string | null;
  dependsOn: number[] | null;
  required: boolean;
  onFailure: OnFail;
  onRejected: OnFail;
  verifyStatus: string | null; // not_needed | pending | verified | mismatch | unknown | blocked | null(이전 방식)
}

export const REJECTED_MARK = '사용자가 거절함';
export const BLOCKED_MARK = '선행 단계';

/** 단계 하나의 결과 분류 */
export type StepResult = 'success' | 'rejected' | 'failed' | 'unknown' | 'blocked' | 'skipped' | 'open' | 'cancelled';
export function stepResult(s: RunStep): StepResult {
  if (s.status === 'done') {
    if (s.verifyStatus === 'mismatch' || s.verifyStatus === 'unknown' || s.verifyStatus === 'pending') return 'unknown';
    return 'success';
  }
  if (s.status === 'failed') return 'failed';
  if (s.status === 'cancelled') return 'cancelled';
  if (s.status === 'skipped') {
    if ((s.error ?? '').includes(REJECTED_MARK)) return 'rejected';
    if (s.verifyStatus === 'blocked' || (s.error ?? '').startsWith(BLOCKED_MARK)) return 'blocked';
    return 'skipped';
  }
  return 'open';
}

/** 단계가 지금 돌 수 있는지: ready | wait(선행이 아직) | blocked(선행이 성공 못 함) */
export function readiness(step: RunStep, all: RunStep[]): { state: 'ready' } | { state: 'wait' } | { state: 'blocked'; reason: string } {
  if (!step.dependsOn?.length) return { state: 'ready' };
  for (const d of step.dependsOn) {
    const dep = all.find((x) => x.seq === d);
    if (!dep) return { state: 'blocked', reason: `${BLOCKED_MARK} ${d}을(를) 찾을 수 없어 실행하지 않음` };
    const r = stepResult(dep);
    if (r === 'open') return { state: 'wait' };
    if (r === 'success') continue;
    const why = r === 'rejected' ? '거절됨' : r === 'failed' ? '실패' : r === 'unknown' ? '확인 불가' : r === 'cancelled' ? '취소됨' : '실행 안 됨';
    return { state: 'blocked', reason: `${BLOCKED_MARK} ${d}이(가) ${why}이라 실행하지 않음` };
  }
  return { state: 'ready' };
}

/** 이 단계 결과 때문에 작업 전체를 멈춰야 하는지 */
export function stopsTask(s: RunStep): boolean {
  const r = stepResult(s);
  if (r === 'failed') return s.onFailure === 'stop';
  if (r === 'rejected') return s.onRejected === 'stop';
  return false;
}

export type Outcome = 'succeeded' | 'partial' | 'rejected' | 'failed' | 'unknown' | 'cancelled';

/** 최종 결과: 필수 단계 기준. 조건 불일치로 건너뛴(이전 run_if) 단계는 세지 않는다 */
export function computeOutcome(steps: RunStep[], cancelled = false): { outcome: Outcome; counts: Record<StepResult, number> } {
  const counts: Record<StepResult, number> = { success: 0, rejected: 0, failed: 0, unknown: 0, blocked: 0, skipped: 0, open: 0, cancelled: 0 };
  for (const s of steps.filter((x) => x.required)) counts[stepResult(s)]++;
  if (cancelled) return { outcome: 'cancelled', counts };
  const bad = counts.rejected + counts.failed + counts.unknown + counts.blocked + counts.open + counts.cancelled;
  if (bad === 0) return { outcome: 'succeeded', counts };
  if (counts.success > 0) return { outcome: 'partial', counts };
  if (counts.failed > 0) return { outcome: 'failed', counts };
  if (counts.rejected > 0) return { outcome: 'rejected', counts };
  if (counts.unknown > 0) return { outcome: 'unknown', counts };
  return { outcome: 'failed', counts };
}

export const OUTCOME_LABEL: Record<Outcome, string> = {
  succeeded: '모두 확인됨',
  partial: '부분 완료',
  rejected: '거절됨',
  failed: '실패',
  unknown: '확인 불가',
  cancelled: '취소됨',
};
