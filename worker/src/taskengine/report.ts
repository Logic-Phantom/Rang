// 완료 보고서(랭 3.0 §2, §11-6): AI 요약 없이 단계 결과만으로 만든다. 결과에 없는 숫자·사실은 쓰지 않는다.
// 실패·건너뛴 단계는 숨기지 않고 "확인 필요"로 남긴다.
import type { StepRow, TaskRow } from './store';

const firstLines = (t: string | null, n = 2, max = 140) =>
  (t ?? '')
    .split('\n')
    .map((l) => l.replace(/^—\s*/, '').trim())
    .filter(Boolean)
    .slice(0, n)
    .join(' / ')
    .slice(0, max);

/** 템플릿별 다음 행동: 단계 결과 문장에 있는 사실에서만 끌어낸다 */
function nextActions(task: TaskRow, steps: StepRow[]): string[] {
  const out: string[] = [];
  const text = (tool: string) => steps.find((s) => s.tool === tool && s.status === 'done')?.output_text ?? '';
  if (task.task_type === 'automation_check' || task.task_type === 'project_review') {
    if (/실패|추적 시간 초과|확인 불가/.test(text('workflow_status'))) out.push('실패한 실행은 작업함 RUNS 에서 “다시 시도”로 승인 카드를 만들어 다시 돌릴 수 있어요.');
    if (/장애\s*\d/.test(text('hq_status'))) out.push('열린 HQ 장애는 HQ 화면에서 원인을 확인해야 해요.');
    if (/토큰 만료 임박/.test(text('hq_status'))) out.push('만료가 다가온 토큰은 직접 재발급이 필요해요(랭은 비밀값을 바꾸지 않아요).');
    if (/\[중요\]/.test(text('changes_recent'))) out.push('작업함 CHANGES 의 중요 변화를 확인해 주세요.');
  }
  if (task.task_type === 'spending_review') {
    if (/지난달 대비 \+/.test(text('fixed_cost'))) out.push('지난달보다 늘었어요. 가장 큰 항목부터 해지·요금제 변경을 검토해 보세요(해지는 직접 진행).');
    if (text('fixed_cost')) out.push('결제 예정 항목 중 쓰지 않는 구독이 있으면 넘겨받기 카드로 공식 해지 페이지를 열 수 있어요.');
  }
  if (task.task_type === 'week_schedule' && text('daily_plan')) out.push('우선순위는 위 계획의 [가장 중요한 일]부터예요.');
  return out;
}

export function buildReport(task: TaskRow, steps: StepRow[]): string {
  const done = steps.filter((s) => s.status === 'done');
  const notDone = steps.filter((s) => s.status === 'skipped' || s.status === 'failed' || s.status === 'cancelled');
  const lines = [`${task.title} — ${done.length}/${steps.length}단계 완료`];
  for (const s of steps) {
    if (s.status === 'done') lines.push(`${s.seq}. ${s.title}: ${firstLines(s.output_text) || '완료'}`);
    else lines.push(`${s.seq}. ${s.title}: ${s.status === 'skipped' ? '건너뜀' : s.status === 'failed' ? '실패' : '취소'}${s.error ? ` (${s.error.slice(0, 80)})` : ''}`);
  }
  const next = nextActions(task, steps);
  if (next.length) lines.push('다음에 할 일:', ...next.map((n) => `— ${n}`));
  if (notDone.length) lines.push(`확인 필요: ${notDone.map((s) => s.title).join(', ')}`);
  return lines.join('\n').slice(0, 2000);
}
