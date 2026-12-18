// R60-02 목표 추적·반복 문제(E11: 목표 지연 + 반복 실패 + 선호 충돌 → 근거와 대안, 수락 전 변경 0)
import { describe, expect, it } from 'vitest';
import type { GoalReviewDto, PatternsDto } from '../../shared/goaltrack';
import type { GoalDto } from '../../shared/types';
import { groupFailures, normalizeStage } from '../../worker/src/goaltrack/patterns';
import { nextWeek } from '../../worker/src/goaltrack/track';
import { gatherInput } from '../../worker/src/proactive/suggestions';
import { connectCalendar, fakeGcal, GCAL_ENV } from '../helpers/fakeGcal';
import { answerText, createHarness } from '../helpers/harness';

type H = Awaited<ReturnType<typeof createHarness>>;
const NOW = new Date('2026-12-18T01:00:00Z'); // 금 10:00 KST
const data = async <T>(r: Response | Promise<Response>) => ((await (await r).json()) as { data: T }).data;
const kst = (s: string) => new Date(`${s}+09:00`).toISOString();

/** 다음 주 월요일은 종일 회의(09~21), 화요일 10~11시 회의 */
const EVENTS = [
  { id: 'mon', etag: '"1"', summary: '워크숍', start: { dateTime: '2026-12-21T09:00:00+09:00' }, end: { dateTime: '2026-12-21T21:00:00+09:00' } },
  { id: 'tue', etag: '"1"', summary: '회의', start: { dateTime: '2026-12-22T10:00:00+09:00' }, end: { dateTime: '2026-12-22T11:00:00+09:00' } },
];
async function setup() {
  const g = fakeGcal(EVENTS);
  const h = await createHarness({ now: NOW, fetch: g.fn, env: GCAL_ENV });
  await h.login();
  await connectCalendar(h);
  return { h, g };
}
const review = (h: H) => data<GoalReviewDto>(h.request('GET', '/api/goal-review'));
const meta = (h: H, g: GoalDto, i: number, b: Record<string, unknown>) => h.request('PUT', `/api/goal-review/${g.id}/steps/${g.steps[i]!.id}`, b);
const newGoal = (h: H, title: string, targetDate: string | null, steps: string[]) => data<GoalDto>(h.request('POST', '/api/goals', { title, targetDate, steps }));
let seq = 0;
const exec = (h: H, at: string, status: string, error: string | null = null, wf = 'chiply') => {
  const id = `x${++seq}`;
  h.db.raw.prepare(`INSERT INTO workflow_executions (execution_id, workflow_id, workflow_name, workflow_file, repository, branch, status, requested_at, completed_at, error_message, initiated_by, idempotency_key, created_at, updated_at) VALUES (?,?,?,'d.yml','o/r','main',?,?,?,?,'user_approval',?,?,?)`).run(id, wf, wf === 'chiply' ? '칩플리' : '자비스', status, at, at, error, id, at, at);
};

describe('R60-02 순수 계산', () => {
  it('실패 단계 정규화: 번호·해시·시각이 달라도 같은 단계, 다른 단계는 나눈다', () => {
    expect(normalizeStage('작업 “build” · 단계 “Install deps v1.2.3” failure')).toBe(normalizeStage('작업 “build” · 단계 “Install deps v1.2.9” failure'));
    expect(normalizeStage('작업 “build” · 단계 “Test” failure')).not.toBe(normalizeStage('작업 “build” · 단계 “Deploy” failure'));
    expect(normalizeStage('commit 9f8e7d6c5b 실패')).toBe(normalizeStage('commit 1a2b3c4d5e 실패'));
    expect(normalizeStage(null, 'timed_out')).toBe('시간 초과');
    expect(normalizeStage('HTTP 503')).toBe('서비스 응답 오류');
    expect(normalizeStage('')).toBe('단계 확인 불가');
  });
  it('복구 시간은 첫 실패→다음 성공, 성공 뒤 다시 실패하면 미해결', () => {
    const e = (at: string, ok: boolean, group = 'g') => ({ group, service: 's', task: 't', at, ok, stage: ok ? '' : 'Test' });
    const [a] = groupFailures([e('2026-12-01T00:00:00Z', false), e('2026-12-01T01:00:00Z', false), e('2026-12-01T03:00:00Z', true)]);
    expect(a).toMatchObject({ count: 2, avgRecoveryMin: 180, unresolved: false, recoveredAt: '2026-12-01T03:00:00Z' });
    const [b] = groupFailures([e('2026-12-01T00:00:00Z', false), e('2026-12-01T01:00:00Z', true), e('2026-12-02T00:00:00Z', false)]);
    expect(b).toMatchObject({ count: 2, avgRecoveryMin: 60, unresolved: true, recoveredAt: null });
    // 다른 작업의 성공은 복구가 아니다
    expect(groupFailures([e('2026-12-01T00:00:00Z', false), e('2026-12-01T01:00:00Z', true, 'other')])[0]!.unresolved).toBe(true);
  });
  it('다음 주: 월요일·일요일·연말 경계', () => {
    expect(nextWeek(new Date(kst('2026-12-21T10:00:00'))).from.toISOString()).toBe(kst('2026-12-28T00:00:00')); // 월
    expect(nextWeek(new Date(kst('2026-12-27T23:00:00'))).from.toISOString()).toBe(kst('2026-12-28T00:00:00')); // 일
    expect(nextWeek(new Date(kst('2026-12-30T10:00:00'))).from.toISOString()).toBe(kst('2027-01-04T00:00:00'));
  });
});

describe('R60-02 목표 추적', () => {
  it('근거 있는 완료만 진척에 넣고, 근거 없는 완료는 따로. 모르는 소요는 한 번에 하나만 묻는다', async () => {
    const { h } = await setup();
    const g = await newGoal(h, '정보처리기사', '2026-12-31', ['범위 정리', '기출 3회', '접수']);
    await h.request('PUT', `/api/goals/${g.id}/steps/${g.steps[0]!.id}`, { status: 'done' });
    let r = await review(h);
    expect(r.goals[0]).toMatchObject({ verified: { done: 0, total: 3 }, claimed: 1, unknownEstimates: 2, remainingMin: 0, capacity: null });
    expect(r.needs.filter((n) => n.need === 'estimate')).toHaveLength(1);
    expect(r.needs[0]!.ask).toContain('기출 3회');
    expect(r.plan).toBeNull(); // 모르는 소요로 계획을 지어내지 않는다
    await meta(h, g, 0, { evidence: '범위표 노션에 정리함' });
    r = await review(h);
    expect(r.goals[0]).toMatchObject({ verified: { done: 1, total: 3 }, claimed: 0 });
    expect((await meta(h, g, 1, { dueDate: '2026-02-30' })).status).toBe(400);
    expect((await meta(h, g, 1, { evidence: '비밀번호는 hunter2' })).status).toBe(409);
    expect((await h.request('PUT', `/api/goal-review/${g.id}/steps/nope`, { estimateMin: 30 })).status).toBe(404);
  });

  it('일부만 되거나 거절된 작업, 시간만 잡은 작업은 완료 근거가 아니다', async () => {
    const { h } = await setup();
    const g = await newGoal(h, '앱 출시', null, ['배포', '공개', '주간 일정 잡기']);
    const t = (id: string, outcome: string, tool: string) => {
      const at = NOW.toISOString();
      h.db.raw.prepare(`INSERT INTO agent_tasks (id, title, task_type, status, outcome, source, created_at, updated_at, completed_at, idempotency_key, last_activity_at) VALUES (?,?,'ai_plan','completed',?,'chat',?,?,?,?,?)`).run(id, id, outcome, at, at, at, id, at);
      h.db.raw.prepare(`INSERT INTO agent_task_steps (id, task_id, seq, title, tool, args_hash, risk, status, output_json) VALUES (?,?,1,'s',?,'h','A3','done','{"facts":{"ok":true}}')`).run(`s_${id}`, id, tool);
    };
    t('partial', 'partial', 'workflow_rerun');
    t('booked', 'succeeded', 'schedule_apply');
    t('booked2', 'succeeded', 'schedule_apply');
    await meta(h, g, 0, { taskId: 'partial' });
    await meta(h, g, 1, { taskId: 'booked' });
    await meta(h, g, 2, { taskId: 'booked2' });
    const r = await review(h);
    expect(r.goals[0]!.steps.map((s) => s.backed)).toEqual([false, false, true]);
    expect(r.goals[0]!.steps[0]!.task!.result).toBe('부분 완료');
    expect((await meta(h, g, 0, { taskId: 'ghost' })).status).toBe(409);
  });

  it('E11 지연 이유(근거)·빈 시간 비교·다음 주 계획 전후 차이 → 수락해도 승인 전 쓰기 0, 거절 뒤 다시 수락은 새 작업', async () => {
    const { h, g: cal } = await setup();
    const g = await newGoal(h, '정보처리기사', '2026-12-27', ['기출 3회', '접수']);
    await meta(h, g, 0, { estimateMin: 240, dueDate: '2026-12-15' });
    await meta(h, g, 1, { estimateMin: 30 });
    h.db.raw.prepare(`UPDATE goals SET created_at = ?`).run('2026-12-01T00:00:00Z');
    const text = answerText(await h.chat('이번 달 목표가 밀린 이유와 다음 주 계획 알려줘'));
    expect(text).toContain('기한이 지난 단계 1개: 기출 3회(3일)');
    expect(text).toContain('근거: 마지막 진행 2026-12-01');
    expect(text).toContain('남은 4시간 30분 → 이대로 하면 0분');
    const r = await review(h);
    const b = r.plan!.blocks;
    expect(b.map((x) => [x.start, x.end])).toEqual([
      [kst('2026-12-22T11:00:00'), kst('2026-12-22T13:00:00')], // 월 종일 막힘, 화 9~10은 2시간이 안 됨
      [kst('2026-12-23T09:00:00'), kst('2026-12-23T11:00:00')],
      [kst('2026-12-24T09:00:00'), kst('2026-12-24T09:30:00')],
    ]);
    expect(r.plan!.freeBeforeMin - r.plan!.freeAfterMin).toBe(270);
    expect(r.goals[0]!.capacity).toMatchObject({ enough: true, needMin: 270 });
    expect(h.db.count('agent_tasks')).toBe(0);
    expect(h.db.count('tasks')).toBe(0);
    expect(cal.state.posts).toBe(0);

    const accept = async () => data<{ task: { id: string; status: string }; created: boolean }>(h.request('POST', '/api/goal-review/accept', { goalId: g.id, stepId: b[0]!.stepId, start: b[0]!.start, end: b[0]!.end }));
    const a1 = await accept();
    expect(a1).toMatchObject({ created: true, task: { status: 'pending_approval' } });
    expect(await accept()).toMatchObject({ created: false, task: { id: a1.task.id } }); // 두 번 눌러도 하나
    expect(cal.state.posts).toBe(0);
    const card = () => h.db.raw.prepare(`SELECT id FROM tasks WHERE status = 'awaiting_approval' AND tool = 'schedule_apply'`).get() as { id: string };
    expect((await h.request('POST', `/api/tasks/${card().id}/reject`)).status).toBe(200);
    expect(cal.state.posts).toBe(0);
    const a2 = await accept();
    expect(a2.created).toBe(true);
    expect(a2.task.id).not.toBe(a1.task.id);
    expect((await h.request('POST', `/api/tasks/${card().id}/approve`)).status).toBe(200);
    expect(cal.state.posts).toBe(1);
    // 시간을 잡았다고 단계가 끝난 것은 아니다
    const after = await review(h);
    expect(after.goals[0]!.verified!.done).toBe(0);
    // 같은 시간은 이제 빈 시간이 아니다
    const res = await h.request('POST', '/api/goal-review/accept', { goalId: g.id, stepId: g.steps[1]!.id, start: b[0]!.start, end: b[0]!.end });
    expect(res.status).toBe(409);
  });

  it('빈 시간이 모자라면 마감이 이른 목표까지 합쳐 알린다. 캘린더가 없으면 계획 대신 이유', async () => {
    const { h } = await setup();
    const a = await newGoal(h, '목표 하나', '2026-12-18', ['가']);
    const b = await newGoal(h, '목표 둘', '2026-12-18', ['나']);
    await meta(h, a, 0, { estimateMin: 400 });
    await meta(h, b, 0, { estimateMin: 400 });
    const r = await review(h);
    // 오늘 10~21시 = 660분 < 800분
    expect(r.goals.map((g) => g.capacity)).toEqual([expect.objectContaining({ freeMin: 660, needMin: 800, enough: false }), expect.objectContaining({ needMin: 800, enough: false })]);
    expect(r.goals[0]!.bottlenecks.map((x) => x.kind)).toContain('capacity');

    const h2 = await createHarness({ now: NOW });
    await h2.login();
    const g = await newGoal(h2, '목표', null, ['가']);
    await meta(h2, g, 0, { estimateMin: 60 });
    const r2 = await review(h2);
    expect(r2.plan).toBeNull();
    expect(r2.calendarNote).toContain('확인할 수 없어요');
  });
});

describe('R60-02 반복 문제', () => {
  it('E11 같은 실패 단계로 묶고 해결된 것은 새 장애로 제안하지 않는다. 확인 불가는 따로 센다', async () => {
    const { h } = await setup();
    const fail = '작업 “run” · 단계 “Fetch prices” failure';
    exec(h, kst('2026-12-14T07:00:00'), 'failed', fail);
    exec(h, kst('2026-12-15T07:00:00'), 'failed', fail);
    exec(h, kst('2026-12-16T07:00:00'), 'completed');
    exec(h, kst('2026-12-16T07:00:00'), 'failed', '작업 “a” · 단계 “Login” failure', 'jarvis');
    exec(h, kst('2026-12-17T07:00:00'), 'failed', '작업 “a” · 단계 “Login” failure', 'jarvis');
    exec(h, kst('2026-12-17T08:00:00'), 'unknown', null, 'jarvis');
    const p = await data<PatternsDto>(h.request('GET', '/api/patterns'));
    expect(p.unknownRuns).toBe(1);
    expect(p.failures.map((f) => [f.task, f.stage, f.count, f.unresolved])).toEqual([
      ['자비스', 'Login', 2, true],
      ['칩플리', 'Fetch prices', 2, false],
    ]);
    expect(p.failures[1]!.avgRecoveryMin).toBe(2 * 24 * 60);
    expect((await gatherInput(h.env, h.clock.now)).failedRuns.map((f) => f.name)).toEqual(['자비스']);
    const t = answerText(await h.chat('자꾸 실패하는 거 뭐야?'));
    expect(t).toContain('아직 해결 안 된 반복 실패');
    expect(t).toContain('자비스 · Login: 2번');
  });

  it('미루기·무시는 누른 것만 센다', async () => {
    const { h } = await setup();
    const alert = (status: string, ignored = 0, kind = 'price') => {
      const id = `al${++seq}`;
      h.db.raw.prepare(`INSERT INTO alert_items (id, cause_key, kind, priority, title, status, first_at, last_at, ignored_count) VALUES (?,?,?,'P2','t',?,?,?,?)`).run(id, id, kind, status, NOW.toISOString(), NOW.toISOString(), ignored);
      return id;
    };
    alert('open', 5); // 안 본 것
    const a = alert('open');
    const b = alert('open');
    for (const id of [a, b]) expect((await h.request('POST', `/api/alerts/${id}/action`, { action: 'snooze30' })).status).toBe(200);
    const p1 = await data<PatternsDto>(h.request('GET', '/api/patterns'));
    expect(p1.behaviors).toEqual([expect.objectContaining({ kind: 'postpone', count: 2 })]);
    for (const id of [a, b]) await h.request('POST', `/api/alerts/${id}/action`, { action: 'ignore' });
    const p2 = await data<PatternsDto>(h.request('GET', '/api/patterns'));
    expect(p2.behaviors.find((x) => x.kind === 'ignore')!.count).toBe(2);
  });

  it('E11 선호 충돌: 근거 기간을 비교해 묻고, 고르기 전에는 그대로. 바꾸면 기억 하나만 고친다', async () => {
    const { h } = await setup();
    const at = NOW.toISOString();
    h.db.raw.prepare(`INSERT INTO memories (id, kind, text, source, pinned, created_at, updated_at) VALUES ('m1','preference','평일 오전 8시쯤 브리핑 확인(관찰 후 확인)','user_confirmed',0,?,?)`).run(at, at);
    const ob = (id: string, key: string, label: string, status: string, a: string, b: string, mem: string | null) => h.db.raw.prepare(`INSERT INTO observations (id, key, kind, label, count, days_json, evidence, first_at, last_at, status, memory_id, expires_at) VALUES (?,?,'routine_intent',?,4,?,'e',?,?,?,?,'2027-12-31T00:00:00Z')`).run(id, key, label, JSON.stringify(['2026-12-14', '2026-12-15', '2026-12-16']), a, b, status, mem);
    ob('o1', 'briefing@8', '평일 오전 8시쯤 브리핑 확인', 'confirmed', '2026-11-02T23:00:00Z', '2026-11-20T23:00:00Z', 'm1');
    ob('o2', 'briefing@21', '평일 오후 9시쯤 브리핑 확인', 'proposed', '2026-12-14T12:00:00Z', '2026-12-16T12:00:00Z', null);
    const p = await data<PatternsDto>(h.request('GET', '/api/patterns'));
    expect(p.conflicts).toHaveLength(1);
    expect(p.conflicts[0]!.before).toContain('2026-11-03~2026-11-21');
    expect(p.conflicts[0]!.after).toContain('2026-12-14~2026-12-16');
    const text = () => (h.db.raw.prepare(`SELECT text FROM memories WHERE id = 'm1'`).get() as { text: string }).text;
    expect(text()).toContain('오전 8시'); // 보기만 해서는 안 바뀐다
    expect((await h.request('POST', '/api/patterns/conflict', { key: 'habit:o1:nope', choice: 'change' })).status).toBe(409);
    const after = await data<PatternsDto>(h.request('POST', '/api/patterns/conflict', { key: p.conflicts[0]!.key, choice: 'change' }));
    expect(after.conflicts).toHaveLength(0);
    expect(text()).toContain('오후 9시');
    expect(h.db.count('memories')).toBe(1);
  });

  it('높게 정한 알림을 계속 무시하면 묻고, 그대로 두면 새 근거가 쌓일 때까지 다시 묻지 않는다', async () => {
    const { h } = await setup();
    h.db.raw.prepare(`INSERT INTO alert_prefs (kind, muted, priority, updated_at) VALUES ('price',0,'P1','2026-12-01T00:00:00Z')`).run();
    for (let i = 0; i < 3; i++) h.db.raw.prepare(`INSERT INTO alert_items (id, cause_key, kind, priority, title, status, first_at, last_at) VALUES (?,?,'price','P1','t','dismissed',?,?)`).run(`z${i}`, `z${i}`, `2026-12-1${i}T00:00:00Z`, `2026-12-1${i}T00:00:00Z`);
    const p = await data<PatternsDto>(h.request('GET', '/api/patterns'));
    expect(p.conflicts.map((c) => c.key)).toEqual(['alert:price']);
    const kept = await data<PatternsDto>(h.request('POST', '/api/patterns/conflict', { key: 'alert:price', choice: 'keep' }));
    expect(kept.conflicts).toHaveLength(0);
    expect((h.db.raw.prepare(`SELECT priority FROM alert_prefs WHERE kind = 'price'`).get() as { priority: string }).priority).toBe('P1');
  });

  it('기능을 끄면 이유와 함께 404, 대화도 이유를 말한다', async () => {
    const { h } = await setup();
    expect((await h.request('PUT', '/api/features/goaltrack', { on: false })).status).toBe(200);
    expect((await h.request('GET', '/api/goal-review')).status).toBe(404);
    expect((await h.request('GET', '/api/patterns')).status).toBe(404);
    expect((await h.request('GET', '/api/goals')).status).toBe(200);
  });
});
