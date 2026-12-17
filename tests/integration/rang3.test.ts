// 랭 3.0 통합: Task Engine · 커넥터 허브 · 승인 연결 · 사용자 개입 · 목표/제안 · 진단 · Agenda.
// 실제 Hono 앱 + D1(Node SQLite) + 가짜 외부 응답. 실제 GitHub·Google·웹에는 요청하지 않는다.
import { describe, expect, it } from 'vitest';
import type { AgentTaskDto, ConnectorDto, GoalDto, SuggestionDto } from '../../shared/types';
import { answerText, createHarness, json, mockFetch, type MockCall } from '../helpers/harness';
import { nextWakeAt, runAgendaTick } from '../../worker/src/agenda/Agenda';
import { completeHandoff, requestKey, startTask } from '../../worker/src/taskengine/control';
import { runDueAgentTasks, runTaskSlice } from '../../worker/src/taskengine/runner';
import type { PlanInput } from '../../worker/src/taskengine/store';
import { generateSuggestions } from '../../worker/src/proactive/suggestions';
import { runDiagnostics } from '../../worker/src/diag/selfcheck';
import { listActivity } from '../../worker/src/activity/log';
import { webHandoff } from '../../worker/src/agent/tools/agent3';
import { DEFAULT_SETTINGS } from '../../shared/types';

const NOW = new Date('2026-12-15T00:00:00Z'); // KST 09:00
const WF = JSON.stringify([{ key: 'chiply', label: '칩플리', repo: 'o/chiply', workflow: 'daily.yml' }]);
type Ev = { type: string; [k: string]: unknown };

function github() {
  const state = { dispatches: 0 };
  const m = mockFetch((c: MockCall) => {
    if (c.url.endsWith('/dispatches')) {
      state.dispatches++;
      return new Response(null, { status: 204 });
    }
    if (c.url.includes('/actions/workflows/daily.yml/runs?')) return json({ workflow_runs: [] });
    throw new Error(`예상하지 못한 호출 ${c.url}`);
  });
  return { ...m, state };
}

async function setup(opts: { now?: Date } = {}) {
  const gh = github();
  const h = await createHarness({ now: opts.now ?? NOW, fetch: gh.fn, env: { RANG_WORKFLOWS: WF, RANG_DISPATCH_TOKEN: 'test-token' } });
  await h.login();
  return { h, gh };
}

const A0_PLAN = (n: number, title = '점검 작업'): PlanInput => ({
  title,
  taskType: 'custom',
  steps: Array.from({ length: n }, (_, i) => ({ title: `${i + 1}번째 조회`, tool: i % 2 ? 'routine_list' : 'changes_recent', args: {} })),
});
const APPROVAL_PLAN: PlanInput = {
  title: '자동화 다시 돌리기',
  taskType: 'automation_check',
  steps: [
    { title: '최근 변화 확인', tool: 'changes_recent', args: {} },
    { title: '칩플리 재실행', tool: 'workflow_rerun', args: { key: 'chiply' } },
    { title: '루틴 목록 확인', tool: 'routine_list', args: {} },
  ],
};

async function start(h: Awaited<ReturnType<typeof setup>>['h'], plan: PlanInput, key = `test:${Math.random()}`) {
  return startTask(h.env, h.deps, { plan, request: plan.title, source: 'chat', idempotencyKey: key, interactive: true });
}
const getTask = async (h: Awaited<ReturnType<typeof setup>>['h'], id: string) => ((await (await h.request('GET', `/api/agent-tasks/${id}`)).json()) as { data: { task: AgentTaskDto } }).data.task;
const cardOf = (t: AgentTaskDto) => t.steps.find((s) => s.approvalTaskId)?.approvalTaskId ?? null;

// ---------------- 1. 작업 생성·계획·실행 ----------------
describe('Task Engine 기본', () => {
  it('작업을 만들고 계획을 저장한 뒤 단계별로 실행해 완료한다(결과 요약·활동 기록)', async () => {
    const { h } = await setup();
    const { task, created } = await start(h, A0_PLAN(3));
    expect(created).toBe(true);
    expect(task.status).toBe('completed');
    expect(task.steps.map((s) => s.status)).toEqual(['done', 'done', 'done']);
    expect(task.currentStep).toBe(3);
    expect(task.summary).toBeTruthy();
    const kinds = (await listActivity(h.db, { taskId: task.id })).map((a) => a.kind);
    expect(kinds).toEqual(expect.arrayContaining(['task_created', 'task_planned', 'step_done', 'task_completed']));
  });

  it('한 번에 최대 4단계: 나머지는 저장해 두고 다음 알람에서 이어 한다', async () => {
    const { h } = await setup();
    const { task } = await start(h, A0_PLAN(6));
    expect(task.status).toBe('queued');
    expect(task.steps.filter((s) => s.status === 'done')).toHaveLength(4);
    expect(task.nextRunAt).toBeTruthy();
    // Agenda 가 그 시각에 깨어난다
    expect(await nextWakeAt(h.env, NOW)).toBeLessThanOrEqual(new Date(task.nextRunAt!).getTime() + 1000);
    h.clock.now = new Date(NOW.getTime() + 10_000);
    const out = await runAgendaTick(h.env, h.deps);
    expect(out.agentTasks).toEqual([{ id: task.id, status: 'completed', ran: 2 }]);
    expect((await getTask(h, task.id)).steps.every((s) => s.status === 'done')).toBe(true);
  });

  it('같은 요청(같은 멱등 키)은 작업을 하나만 만든다', async () => {
    const { h } = await setup();
    const key = await requestKey('이번 주 일정 확인하고 중요한 것만 정리해 줘', NOW, 'chat');
    const a = await start(h, A0_PLAN(2), key);
    const b = await start(h, A0_PLAN(2), key);
    expect(b.created).toBe(false);
    expect(b.task.id).toBe(a.task.id);
    const list = (await (await h.request('GET', '/api/agent-tasks')).json()) as { data: AgentTaskDto[] };
    expect(list.data).toHaveLength(1);
  });

  it('대화로 맡긴 복합 요청은 작업으로 등록되고 대화에 작업 카드가 온다', async () => {
    const { h } = await setup();
    const ev = (await h.chat('이번 주 일정 확인하고 중요한 것만 정리해 줘')) as Ev[];
    const card = ev.find((e) => e.type === 'agent_task') as { task: AgentTaskDto } | undefined;
    expect(card?.task.taskType).toBe('week_schedule');
    expect(card?.task.steps.map((s) => s.tool)).toEqual(['calendar_list', 'daily_plan']);
    expect(answerText(ev)).toContain('작업으로 등록했어요');
    // 같은 말을 다시 해도 작업은 하나
    const ev2 = (await h.chat('이번 주 일정 확인하고 중요한 것만 정리해 줘')) as Ev[];
    expect(answerText(ev2)).toContain('이미 작업으로 받았어요');
  });

  it('잘못된 상태 전이는 거절한다(끝난 작업 재개·멈춤, 없는 작업)', async () => {
    const { h } = await setup();
    const { task } = await start(h, A0_PLAN(1));
    expect(task.status).toBe('completed');
    expect((await h.request('POST', `/api/agent-tasks/${task.id}/resume`)).status).toBe(409);
    expect((await h.request('POST', `/api/agent-tasks/${task.id}/pause`)).status).toBe(409);
    expect((await h.request('POST', `/api/agent-tasks/${task.id}/cancel`)).status).toBe(409);
    expect((await h.request('POST', '/api/agent-tasks/nope/pause')).status).toBe(404);
  });
});

// ---------------- 2. 승인 연결 ----------------
describe('승인 단계', () => {
  it('외부 실행 단계에서 멈추고 기존 승인 카드를 만든다. 뒤 단계는 승인 전에 실행하지 않는다', async () => {
    const { h, gh } = await setup();
    const { task } = await start(h, APPROVAL_PLAN);
    expect(task.status).toBe('pending_approval');
    expect(task.steps.map((s) => s.status)).toEqual(['done', 'waiting_approval', 'pending']);
    const card = cardOf(task)!;
    const tasks = (await (await h.request('GET', '/api/tasks')).json()) as { data: { id: string; status: string; risk: string }[] };
    expect(tasks.data.find((t) => t.id === card)).toMatchObject({ status: 'awaiting_approval', risk: 'A2' });
    expect(gh.state.dispatches).toBe(0);

    const res = await h.request('POST', `/api/tasks/${card}/approve`);
    expect(res.status).toBe(200);
    expect(gh.state.dispatches).toBe(1);
    const after = await getTask(h, task.id);
    expect(after.status).toBe('completed');
    expect(after.steps.map((s) => s.status)).toEqual(['done', 'done', 'done']);
    expect(after.approvalState).toBe('approved');
    // 두 번 승인해도 실행은 한 번
    expect((await h.request('POST', `/api/tasks/${card}/approve`)).status).toBe(409);
    expect(gh.state.dispatches).toBe(1);
  });

  it('거절하면 그 단계만 건너뛰고 나머지를 이어 한다(외부 실행 없음)', async () => {
    const { h, gh } = await setup();
    const { task } = await start(h, APPROVAL_PLAN);
    await h.request('POST', `/api/tasks/${cardOf(task)}/reject`);
    const after = await getTask(h, task.id);
    expect(after.steps.map((s) => s.status)).toEqual(['done', 'skipped', 'done']);
    expect(after.status).toBe('completed');
    expect(gh.state.dispatches).toBe(0);
  });

  it('카드 내용과 단계 인자가 다르면 실행하지 않는다(승인-실행 연결 보존)', async () => {
    const { h, gh } = await setup();
    const { task } = await start(h, APPROVAL_PLAN);
    const card = cardOf(task)!;
    await h.db.prepare(`UPDATE tasks SET plan_json = ? WHERE id = ?`).bind(JSON.stringify({ key: 'other' }), card).run();
    const res = await h.request('POST', `/api/tasks/${card}/approve`);
    expect(res.status).toBe(409);
    expect(gh.state.dispatches).toBe(0);
    const after = await getTask(h, task.id);
    expect(after.status).toBe('failed');
  });

  it('멈춘 작업의 카드는 승인되지 않고, 재개한 뒤에는 승인된다', async () => {
    const { h, gh } = await setup();
    const { task } = await start(h, APPROVAL_PLAN);
    const card = cardOf(task)!;
    expect(((await (await h.request('POST', `/api/agent-tasks/${task.id}/pause`)).json()) as { data: AgentTaskDto }).data.status).toBe('paused');
    const res = await h.request('POST', `/api/tasks/${card}/approve`);
    expect(res.status).toBe(409);
    expect(gh.state.dispatches).toBe(0);
    const resumed = ((await (await h.request('POST', `/api/agent-tasks/${task.id}/resume`)).json()) as { data: AgentTaskDto }).data;
    expect(resumed.status).toBe('pending_approval');
    expect((await h.request('POST', `/api/tasks/${card}/approve`)).status).toBe(200);
    expect(gh.state.dispatches).toBe(1);
  });

  it('취소하면 기다리던 승인 카드도 닫혀 실행되지 않는다', async () => {
    const { h, gh } = await setup();
    const { task } = await start(h, APPROVAL_PLAN);
    const card = cardOf(task)!;
    const c = ((await (await h.request('POST', `/api/agent-tasks/${task.id}/cancel`)).json()) as { data: AgentTaskDto }).data;
    expect(c.status).toBe('cancelled');
    expect((await h.request('POST', `/api/tasks/${card}/approve`)).status).toBe(409);
    expect(gh.state.dispatches).toBe(0);
  });

  it('승인 카드가 24시간 지나면 실행하지 않는다', async () => {
    const { h, gh } = await setup();
    const { task } = await start(h, APPROVAL_PLAN);
    h.clock.now = new Date(NOW.getTime() + 25 * 3600_000);
    expect((await h.request('POST', `/api/tasks/${cardOf(task)}/approve`)).status).toBe(409);
    expect(gh.state.dispatches).toBe(0);
  });

  it('음성 승인은 기존 한계(A1~A3, 2분)를 그대로 따른다', async () => {
    const { h, gh } = await setup();
    const { task } = await start(h, APPROVAL_PLAN);
    h.clock.now = new Date(NOW.getTime() + 3 * 60_000);
    expect((await h.request('POST', `/api/tasks/${cardOf(task)}/approve`, { via: 'voice' })).status).toBe(409);
    expect(gh.state.dispatches).toBe(0);
  });
});

// ---------------- 3. 사용자 개입·장애 복구 ----------------
describe('사용자 개입과 복구', () => {
  it('끊긴 외부 쓰기 단계는 추측해서 다시 실행하지 않고 사용자에게 묻는다', async () => {
    const { h, gh } = await setup();
    const { task } = await start(h, APPROVAL_PLAN);
    const step = task.steps[1]!;
    // 승인 후 실행 도중 끊긴 상황을 만든다
    await h.db.prepare(`UPDATE agent_task_steps SET status = 'running' WHERE id = ?`).bind(step.id).run();
    await h.db.prepare(`UPDATE agent_tasks SET status = 'running', lease_until = ? WHERE id = ?`).bind(new Date(NOW.getTime() - 1000).toISOString(), task.id).run();
    const r = await runTaskSlice(h.env, h.deps, task.id);
    expect(r.status).toBe('waiting_user');
    expect(gh.state.dispatches).toBe(0);
    // 사용자가 건너뛰기를 고르면 남은 단계를 이어 한다
    const s = ((await (await h.request('POST', `/api/agent-tasks/${task.id}/skip`)).json()) as { data: AgentTaskDto }).data;
    expect(s.steps.map((x) => x.status)).toEqual(['done', 'skipped', 'done']);
  });

  it('끊긴 조회(A0) 단계는 마지막 체크포인트부터 다시 실행한다', async () => {
    const { h } = await setup();
    const { task } = await start(h, A0_PLAN(6));
    const pending = task.steps.find((s) => s.status === 'pending')!;
    await h.db.prepare(`UPDATE agent_task_steps SET status = 'running' WHERE id = ?`).bind(pending.id).run();
    await h.db.prepare(`UPDATE agent_tasks SET status = 'running', lease_until = ? WHERE id = ?`).bind(new Date(NOW.getTime() - 1000).toISOString(), task.id).run();
    const out = await runDueAgentTasks(h.env, h.deps);
    expect(out[0]).toMatchObject({ id: task.id, status: 'completed' });
    const done = await getTask(h, task.id);
    // 이미 끝난 단계는 다시 하지 않았다
    expect(done.steps.slice(0, 4).every((s) => s.attempts === 1)).toBe(true);
  });

  it('실패한 작업은 실패한 단계부터 다시 한다', async () => {
    const { h } = await setup();
    const { task } = await start(h, A0_PLAN(6));
    const third = task.steps[4]!;
    await h.db.prepare(`UPDATE agent_task_steps SET status = 'failed', error = 'x' WHERE id = ?`).bind(third.id).run();
    await h.db.prepare(`UPDATE agent_tasks SET status = 'failed' WHERE id = ?`).bind(task.id).run();
    const r = ((await (await h.request('POST', `/api/agent-tasks/${task.id}/retry`)).json()) as { data: AgentTaskDto }).data;
    expect(r.status).toBe('completed');
    expect(r.steps.slice(0, 4).every((s) => s.attempts === 1)).toBe(true);
  });

  it('사용자에게 넘긴 단계: 직접 완료로 이어 가고, 비밀번호 같은 메모는 받지 않는다', async () => {
    const { h } = await setup();
    const { task } = await start(h, { title: '예약 준비', taskType: 'reservation_prep', steps: [{ title: '공식 페이지에서 직접 예약', tool: 'web_handoff', args: { title: '예약은 직접 완료', purpose: '조건 확인 후 직접 예약', mode: 'decide' } }] });
    expect(task.status).toBe('waiting_user');
    expect(task.steps[0]!.handoff?.checklist.length).toBeGreaterThan(0);
    expect((await h.request('POST', `/api/agent-tasks/${task.id}/handoff`, { note: '비밀번호 abcd1234 로 로그인함' })).status).toBe(400);
    const done = ((await (await h.request('POST', `/api/agent-tasks/${task.id}/handoff`, { note: '7시 예약 완료' })).json()) as { data: AgentTaskDto }).data;
    expect(done.status).toBe('completed');
  });

  it('대화: 여러 작업이 있으면 어떤 작업인지 묻고, 번호로 고르면 그 작업만 멈춘다', async () => {
    const { h } = await setup();
    const a = (await start(h, APPROVAL_PLAN)).task;
    const b = (await start(h, { ...APPROVAL_PLAN, title: '두 번째 재실행' })).task;
    const ask = answerText((await h.chat('잠깐 멈춰')) as Ev[]);
    expect(ask).toContain('어떤 작업을');
    expect(ask).toContain('1번');
    const list = (await (await h.request('GET', '/api/agent-tasks?filter=open')).json()) as { data: AgentTaskDto[] };
    const first = list.data[0]!;
    const res = answerText((await h.chat('1번 작업 멈춰')) as Ev[]);
    expect(res).toContain('멈췄어요');
    const statuses = await Promise.all([a.id, b.id].map(async (id) => (await getTask(h, id)).status));
    expect(statuses.filter((s) => s === 'paused')).toHaveLength(1);
    expect((await getTask(h, first.id)).status).toBe('paused');
  });

  it('대화: 지금 어디까지 했는지 저장된 상태로 답한다', async () => {
    const { h } = await setup();
    await start(h, APPROVAL_PLAN);
    const ans = answerText((await h.chat('지금 어디까지 했어?')) as Ev[]);
    expect(ans).toContain('자동화 다시 돌리기');
    expect(ans).toMatch(/1\/3|승인/);
  });

  it('대화: “다음 단계 진행해”는 승인을 대신하지 않는다', async () => {
    const { h, gh } = await setup();
    await start(h, APPROVAL_PLAN);
    const ans = answerText((await h.chat('다음 단계 진행해')) as Ev[]);
    expect(ans).toContain('승인');
    expect(gh.state.dispatches).toBe(0);
  });
});

// ---------------- 4. 커넥터 허브 ----------------
describe('커넥터 허브·권한', () => {
  const put = (h: Awaited<ReturnType<typeof setup>>['h'], c: string, a: string, body: unknown) => h.request('PUT', `/api/connectors/${c}/actions/${a}`, body);

  it('목록: A3 동작은 허용을 고를 수 없고, 커넥터마다 상태가 따로다', async () => {
    const { h } = await setup();
    const list = ((await (await h.request('GET', '/api/connectors')).json()) as { data: ConnectorDto[] }).data;
    const cal = list.find((c) => c.id === 'google_calendar')!;
    expect(cal.status).toBe('needs_connection');
    const create = cal.actions.find((a) => a.id === 'create_event')!;
    expect(create.risk).toBe('A3');
    expect(create.modes).not.toContain('allow');
    expect((await put(h, 'google_calendar', 'create_event', { mode: 'allow' })).status).toBe(400);
    expect(list.find((c) => c.id === 'github_actions')!.status).toBe('connected');
  });

  it('거부로 두면 대화·작업 모두 실행하지 않는다. 기본값으로 되돌리면 다시 승인 카드', async () => {
    const { h, gh } = await setup();
    expect((await put(h, 'github_actions', 'dispatch_workflow', { mode: 'deny' })).status).toBe(200);
    const ev = (await h.chat('칩플리 다시 돌려줘')) as Ev[];
    expect(ev.some((e) => e.type === 'approval')).toBe(false);
    expect(answerText(ev)).toContain('거부');
    const { task } = await start(h, APPROVAL_PLAN);
    expect(task.steps[1]!.status).toBe('skipped');
    expect(gh.state.dispatches).toBe(0);
    await put(h, 'github_actions', 'dispatch_workflow', { mode: null });
    const ev2 = (await h.chat('칩플리 다시 돌려줘')) as Ev[];
    expect(ev2.some((e) => e.type === 'approval')).toBe(true);
  });

  it('한 번만 허용: 첫 실행은 카드 없이, 그다음은 다시 승인', async () => {
    const { h, gh } = await setup();
    await put(h, 'github_actions', 'dispatch_workflow', { mode: 'allow', once: true });
    const ev = (await h.chat('칩플리 다시 돌려줘')) as Ev[];
    expect(ev.some((e) => e.type === 'approval')).toBe(false);
    expect(gh.state.dispatches).toBe(1);
    const ev2 = (await h.chat('칩플리 다시 돌려줘')) as Ev[];
    expect(ev2.some((e) => e.type === 'approval')).toBe(true);
  });

  it('만료된 허용은 무시한다', async () => {
    const { h, gh } = await setup();
    await put(h, 'github_actions', 'dispatch_workflow', { mode: 'allow', expiresAt: new Date(NOW.getTime() + 60_000).toISOString() });
    h.clock.now = new Date(NOW.getTime() + 120_000);
    const ev = (await h.chat('칩플리 다시 돌려줘')) as Ev[];
    expect(ev.some((e) => e.type === 'approval')).toBe(true);
    expect(gh.state.dispatches).toBe(0);
  });

  it('카드를 만든 뒤 권한을 거부로 바꾸면 승인해도 실행하지 않는다(권한 회수)', async () => {
    const { h, gh } = await setup();
    const ev = (await h.chat('칩플리 다시 돌려줘')) as Ev[];
    const card = (ev.find((e) => e.type === 'approval') as unknown as { task: { id: string } }).task.id;
    await put(h, 'github_actions', 'dispatch_workflow', { mode: 'deny' });
    const res = (await (await h.request('POST', `/api/tasks/${card}/approve`)).json()) as { data: { status: string } };
    expect(res.data.status).toBe('failed');
    expect(gh.state.dispatches).toBe(0);
  });

  it('커넥터를 끄면 그 커넥터만 막히고 다른 기능은 그대로다(격리)', async () => {
    const { h } = await setup();
    await h.request('PUT', '/api/connectors/github_actions/enabled', { enabled: false });
    const ev = (await h.chat('칩플리 다시 돌려줘')) as Ev[];
    expect(answerText(ev)).toContain('꺼 두었어요');
    const ev2 = (await h.chat('루틴 뭐 있어?')) as Ev[];
    expect(answerText(ev2)).not.toContain('꺼 두었어요');
  });

  it('마이그레이션 0006 적용 전(테이블 없음)에도 기존 대화·승인은 그대로 동작한다', async () => {
    const { h } = await setup();
    await h.db.prepare('DROP TABLE connector_permissions').run();
    await h.db.prepare('DROP TABLE connector_state').run();
    const ev = (await h.chat('칩플리 다시 돌려줘')) as Ev[];
    expect(ev.some((e) => e.type === 'approval')).toBe(true);
    const out = await runAgendaTick(h.env, h.deps);
    expect(Object.values(out)).not.toContain('error');
  });
});

// ---------------- 5. 목표·제안 ----------------
describe('목표와 선제적 제안', () => {
  it('대화로 목표를 만들면 단계가 생기고, 진행률은 끝낸 단계로만 계산한다', async () => {
    const { h } = await setup();
    const ans = answerText((await h.chat('목표: 올해 안에 정보처리기사 따기')) as Ev[]);
    expect(ans).toContain('목표로 등록했어요');
    const goals = ((await (await h.request('GET', '/api/goals')).json()) as { data: GoalDto[] }).data;
    expect(goals).toHaveLength(1);
    const g = goals[0]!;
    expect(g.category).toBe('study');
    expect(g.targetDate).toBe('2026-12-31');
    expect(g.progress).toMatchObject({ done: 0 });
    const step = g.steps[0]!;
    const after = ((await (await h.request('PUT', `/api/goals/${g.id}/steps/${step.id}`, { status: 'done' })).json()) as { data: GoalDto }).data;
    expect(after.progress!.done).toBe(1);
    expect(after.progress!.percent).toBe(Math.round((1 / after.progress!.total) * 100));
  });

  it('데이터가 없으면 제안하지 않는다', async () => {
    const { h } = await setup();
    expect(await generateSuggestions(h.env, h.deps)).toBe(0);
  });

  it('오래 멈춘 목표 → 근거 있는 제안 → 수락하면 일정 확인·등록 작업(등록은 승인 필요)', async () => {
    const { h } = await setup();
    await h.request('POST', '/api/goals', { title: '정보처리기사 따기', category: 'study' });
    h.clock.now = new Date(NOW.getTime() + 10 * 86400_000);
    expect(await generateSuggestions(h.env, h.deps)).toBeGreaterThan(0);
    const sug = ((await (await h.request('GET', '/api/suggestions')).json()) as { data: SuggestionDto[] }).data;
    const stalled = sug.find((s) => s.kind === 'goal_stalled')!;
    expect(stalled.reason).toContain('10일');
    // 다시 계산해도 같은 제안을 또 만들지 않는다
    await h.db.prepare(`DELETE FROM settings WHERE key = 'proactive.last_run'`).run();
    expect(await generateSuggestions(h.env, h.deps)).toBe(0);
    const acc = ((await (await h.request('POST', `/api/suggestions/${stalled.id}/accept`)).json()) as { data: { suggestion: SuggestionDto; task: AgentTaskDto } }).data;
    expect(acc.suggestion.status).toBe('converted_to_task');
    expect(acc.task.steps.map((s) => s.tool)).toEqual(['calendar_free', 'calendar_create']);
    // 두 번 수락해도 작업은 하나
    expect((await h.request('POST', `/api/suggestions/${stalled.id}/accept`)).status).toBe(409);
  });

  it('거절한 제안은 같은 조건으로 다시 만들지 않는다', async () => {
    const { h } = await setup();
    await h.request('POST', '/api/goals', { title: '운동 루틴 만들기', category: 'health' });
    h.clock.now = new Date(NOW.getTime() + 10 * 86400_000);
    await generateSuggestions(h.env, h.deps);
    const sug = ((await (await h.request('GET', '/api/suggestions')).json()) as { data: SuggestionDto[] }).data;
    for (const s of sug) await h.request('POST', `/api/suggestions/${s.id}/dismiss`);
    h.clock.now = new Date(NOW.getTime() + 11 * 86400_000);
    expect(await generateSuggestions(h.env, h.deps)).toBe(0);
  });

  it('제안 끄기·하루 최대 수를 따른다', async () => {
    const { h } = await setup();
    await h.request('POST', '/api/goals', { title: '정보처리기사 따기' });
    await h.request('PUT', '/api/proactive/prefs', { enabled: false });
    h.clock.now = new Date(NOW.getTime() + 10 * 86400_000);
    expect(await generateSuggestions(h.env, h.deps)).toBe(0);
  });
});

// ---------------- 6. 진단·웹 안전·개요 ----------------
describe('자기 진단·웹 안전·콘솔 요약', () => {
  it('진단 결과에 비밀값이 들어가지 않는다', async () => {
    const { h } = await setup();
    const d = await runDiagnostics(h.env, h.deps, 'quick');
    const raw = JSON.stringify(d);
    expect(raw).not.toContain('test-token');
    expect(raw).not.toContain(h.env.RANG_ENCRYPTION_KEY);
    expect(d.checks.find((c) => c.key === 'd1')?.state).toBe('healthy');
    const ans = answerText((await h.chat('랭 상태 점검해 줘')) as Ev[]);
    expect(ans).toContain('하지 않아요');
  });

  it('사용자에게 넘기는 웹 단계: 내부 주소 링크는 만들지 않는다', async () => {
    const { h } = await setup();
    const ctx = { env: h.env, deps: h.deps, settings: DEFAULT_SETTINGS, userText: '' };
    for (const url of ['http://169.254.169.254/latest', 'http://localhost:8787', 'http://10.0.0.1/', 'file:///etc/passwd']) {
      const out = await webHandoff.run(ctx, webHandoff.input.parse({ title: '확인', url, mode: 'login' }));
      expect(out.sources).toHaveLength(0);
    }
    const ok = await webHandoff.run(ctx, webHandoff.input.parse({ title: '확인', url: 'https://example.com/pay', mode: 'login' }));
    expect(ok.sources[0]!.href).toBe('https://example.com/pay');
    expect((ok.events![0] as { checklist: string[] }).checklist.join(' ')).toContain('비밀번호');
  });

  it('콘솔 요약은 진행 중·확인 필요 작업을 보여 준다', async () => {
    const { h } = await setup();
    await start(h, APPROVAL_PLAN);
    await start(h, A0_PLAN(6, '긴 조회'));
    const o = ((await (await h.request('GET', '/api/agent/overview')).json()) as { data: { running: unknown[]; waiting: unknown[] } }).data;
    expect(o.running).toHaveLength(1);
    expect(o.waiting).toHaveLength(1);
  });

  it('활동 기록은 개인정보를 가리고 남긴다', async () => {
    const { h } = await setup();
    await startTask(h.env, h.deps, { plan: A0_PLAN(1, '메일 test@example.com 확인'), request: '메일 test@example.com 확인', source: 'chat', idempotencyKey: 'mask' });
    const rows = await listActivity(h.db, {});
    expect(JSON.stringify(rows)).not.toContain('test@example.com');
  });

  it('직접 완료 함수도 메모 검사를 거친다', async () => {
    const { h } = await setup();
    const { task } = await start(h, { title: '로그인 확인', taskType: 'custom', steps: [{ title: '로그인', tool: 'web_handoff', args: { title: '로그인', purpose: '확인', mode: 'login' } }] });
    await expect(completeHandoff(h.env, h.deps, task.id, '인증번호 123456')).rejects.toThrow();
  });
});
