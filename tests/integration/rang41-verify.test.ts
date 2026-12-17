// 랭 4.1 R41-01 실행 검증과 단계 의존성(통합). 실제 Hono 앱 + D1(Node SQLite) + 상태를 가진 가짜 Google 캘린더.
import { describe, expect, it } from 'vitest';
import type { AgentTaskDto } from '../../shared/types';
import { createHarness } from '../helpers/harness';
import { connectCalendar, fakeGcal, GCAL_ENV, type FakeEvent } from '../helpers/fakeGcal';
import { pauseTask, resumeTask, startTask } from '../../worker/src/taskengine/control';
import { runTaskSlice } from '../../worker/src/taskengine/runner';
import { PlanGraphError, type PlanInput } from '../../worker/src/taskengine/store';
import { executeApproved } from '../../worker/src/agent/loop';
import { DEFAULT_SETTINGS } from '../../shared/types';

const NOW = new Date('2026-12-15T00:00:00Z'); // KST 12/15(화) 09:00
const DENTIST: FakeEvent = { id: 'e1', etag: '"3"', summary: '치과 정기 검진', start: { dateTime: '2026-12-16T10:30:00+09:00' }, end: { dateTime: '2026-12-16T11:30:00+09:00' } };

async function setup(events: FakeEvent[] = [DENTIST]) {
  const g = fakeGcal(events);
  const h = await createHarness({ now: NOW, fetch: g.fn, env: GCAL_ENV });
  await h.login();
  await connectCalendar(h);
  return { h, g };
}
type H = Awaited<ReturnType<typeof setup>>['h'];
const getTask = async (h: H, id: string) => ((await (await h.request('GET', `/api/agent-tasks/${id}`)).json()) as { data: { task: AgentTaskDto } }).data.task;
const start = (h: H, plan: PlanInput, key = `t:${Math.random()}`) => startTask(h.env, h.deps, { plan, request: plan.title, source: 'chat', idempotencyKey: key, interactive: true });
const cardFrom = (ev: { type: string; [k: string]: unknown }[]) => (ev.find((e) => e.type === 'approval') as unknown as { task: { id: string } }).task.id;
const cardOf = (t: AgentTaskDto) => t.steps.find((s) => s.status === 'waiting_approval')?.approvalTaskId ?? null;

describe('R41-01 단계 의존성', () => {
  it('없는 참조·자기 참조·순환은 작업을 만들지 않는다', async () => {
    const { h } = await setup();
    const base = { title: '검사', taskType: 'custom' };
    await expect(start(h, { ...base, steps: [{ title: 'a', tool: 'routine_list', args: {}, dependsOn: [3] }] })).rejects.toBeInstanceOf(PlanGraphError);
    await expect(start(h, { ...base, steps: [{ title: 'a', tool: 'routine_list', args: {}, dependsOn: [1] }] })).rejects.toBeInstanceOf(PlanGraphError);
    await expect(
      start(h, {
        ...base,
        steps: [
          { title: 'a', tool: 'routine_list', args: {}, dependsOn: [2] },
          { title: 'b', tool: 'changes_recent', args: {}, dependsOn: [1] },
        ],
      }),
    ).rejects.toBeInstanceOf(PlanGraphError);
    expect(h.db.count('agent_tasks')).toBe(0);
  });

  it('일정 변경을 거절하면 그 변경 시각의 리마인더는 0건, 독립 단계와 요약은 계속', async () => {
    const { h, g } = await setup();
    const { task } = await start(h, {
      title: '치과 미루고 알림',
      taskType: 'custom',
      steps: [
        { title: '치과 일정 오후 3시로', tool: 'calendar_update', args: { query: '치과', when: '내일 오후 3시' } },
        { title: '바뀐 시각 30분 전 알림', tool: 'reminder', args: { when: '내일 오후 2시 30분', message: '치과 가기' }, dependsOn: [1] },
        { title: '루틴 확인(독립)', tool: 'routine_list', args: {}, dependsOn: [] },
      ],
    });
    const card = cardOf(task)!;
    expect(card).toBeTruthy();
    expect((await h.request('POST', `/api/tasks/${card}/reject`)).status).toBe(200);
    const t = await getTask(h, task.id);
    expect(t.steps[1]!.status).toBe('skipped');
    expect(t.steps[1]!.verifyStatus).toBe('blocked');
    expect(t.steps[2]!.status).toBe('done');
    expect(h.db.count('tasks', "tool = 'reminder' AND status = 'planned'")).toBe(0);
    expect(g.state.patches).toBe(0);
    expect(t.outcome).toBe('partial'); // 거절 + 막힘 + 독립 성공 → 성공 아님
    expect(t.outcome).not.toBe('succeeded');
  });

  it('승인한 변경은 캐시 없이 다시 조회해 확인(verified)하고, 그 뒤 의존 단계가 돈다', async () => {
    const { h, g } = await setup();
    const { task } = await start(h, {
      title: '치과 미루기',
      taskType: 'custom',
      steps: [
        { title: '치과 일정 오후 3시로', tool: 'calendar_update', args: { query: '치과', when: '내일 오후 3시' } },
        { title: '알림', tool: 'reminder', args: { when: '내일 오후 2시 30분', message: '치과 가기' }, dependsOn: [1] },
      ],
    });
    const res = await h.request('POST', `/api/tasks/${cardOf(task)}/approve`);
    expect(res.status).toBe(200);
    const t = await getTask(h, task.id);
    expect(g.state.events[0]!.start.dateTime).toBe('2026-12-16T06:00:00.000Z');
    expect(t.steps[0]!.verifyStatus).toBe('verified');
    expect(t.steps[1]!.status).toBe('done');
    expect(t.outcome).toBe('succeeded');
    // 확인 조회는 단건 GET(캐시된 목록이 아님)
    expect(g.calls.filter((c) => c.method === 'GET' && c.url.endsWith('/events/e1')).length).toBeGreaterThan(0);
  });
});

describe('R41-01 승인 카드 검증', () => {
  it('카드 동시 제출 → 외부 호출 1회', async () => {
    const { h, g } = await setup([]);
    const ev = await h.chat('토요일 6시 저녁 약속 잡아줘');
    const card = cardFrom(ev);
    const [a, b] = await Promise.all([h.request('POST', `/api/tasks/${card}/approve`), h.request('POST', `/api/tasks/${card}/approve`)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(g.state.posts).toBe(1);
    expect(g.state.events).toHaveLength(1);
  });

  it('외부 생성 직후 응답이 끊겨도 조회로 대조 → 재시도해도 일정 총 1건', async () => {
    const { h, g } = await setup([]);
    const ev = await h.chat('토요일 6시 저녁 약속 잡아줘');
    const card = cardFrom(ev);
    g.state.timeoutAfterWrite = true;
    const res = await h.request('POST', `/api/tasks/${card}/approve`);
    expect(res.status).toBe(200);
    expect(g.state.events).toHaveLength(1);
    const row = h.db.get<{ status: string; verify_status: string }>(`SELECT status, verify_status FROM tasks WHERE id = ?`, card)!;
    expect(row.status).toBe('done');
    expect(row.verify_status).toBe('verified');
    // 같은 카드로 다시 실행(재시작 뒤 재시도 흉내) → 장부가 이미 확인됨 → 새로 만들지 않음
    const args = JSON.parse(h.db.get<{ plan_json: string }>(`SELECT plan_json FROM tasks WHERE id = ?`, card)!.plan_json);
    await executeApproved(h.env, h.deps, DEFAULT_SETTINGS, 'calendar_create', args, card);
    expect(g.state.posts).toBe(1);
    expect(g.state.events).toHaveLength(1);
    expect(h.db.get<{ status: string }>(`SELECT status FROM external_effects WHERE card_id = ?`, card)!.status).toBe('confirmed');
  });

  it('응답이 끊기고 조회도 실패하면 확인 불가로 남기고 다시 만들지 않는다', async () => {
    const { h, g } = await setup([]);
    const ev = await h.chat('토요일 6시 저녁 약속 잡아줘');
    const card = cardFrom(ev);
    g.state.timeoutAfterWrite = true;
    g.state.lookupFails = true;
    await h.request('POST', `/api/tasks/${card}/approve`);
    expect(g.state.posts).toBe(1);
    const args = JSON.parse(h.db.get<{ plan_json: string }>(`SELECT plan_json FROM tasks WHERE id = ?`, card)!.plan_json);
    const again = await executeApproved(h.env, h.deps, DEFAULT_SETTINGS, 'calendar_create', args, card);
    expect((again.facts as { unknown?: boolean }).unknown).toBe(true);
    expect(g.state.posts).toBe(1);
    expect(h.db.get<{ verify_status: string }>(`SELECT verify_status FROM tasks WHERE id = ?`, card)!.verify_status).toBe('unknown');
  });

  it('E03: 승인 직전 원본 일정이 바뀌면 카드 무효화 → 새 카드에 변경 전후 재확인', async () => {
    const { h, g } = await setup();
    const ev = await h.chat('치과 일정 내일 오후 3시로 옮겨줘');
    const card = cardFrom(ev);
    // 사용자가 캘린더 앱에서 같은 일정을 직접 옮김
    g.touch('e1', { start: { dateTime: '2026-12-16T13:00:00+09:00' }, end: { dateTime: '2026-12-16T14:00:00+09:00' } });
    const res = await h.request('POST', `/api/tasks/${card}/approve`);
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: { details: { code: string; newCardId: string } } };
    expect(body.error.details.code).toBe('target_changed');
    expect(g.state.patches).toBe(0);
    expect(h.db.get<{ status: string }>(`SELECT status FROM tasks WHERE id = ?`, card)!.status).toBe('cancelled');
    const fresh = h.db.get<{ what: string; status: string }>(`SELECT what, status FROM tasks WHERE id = ?`, body.error.details.newCardId)!;
    expect(fresh.status).toBe('awaiting_approval');
    expect(fresh.what).toContain('다시 확인');
    expect(fresh.what).toContain('13:00');
    // 재전송(옛 카드 다시 승인) → 거절
    expect((await h.request('POST', `/api/tasks/${card}/approve`)).status).toBe(409);
    // 새 카드는 승인되고 결과가 확인된다
    expect((await h.request('POST', `/api/tasks/${body.error.details.newCardId}/approve`)).status).toBe(200);
    expect(g.state.patches).toBe(1);
    expect(g.state.events[0]!.start.dateTime).toBe('2026-12-16T06:00:00.000Z');
  });

  it('만료된 카드는 실행하지 않는다', async () => {
    const { h, g } = await setup([]);
    const ev = await h.chat('토요일 6시 저녁 약속 잡아줘');
    const card = cardFrom(ev);
    h.clock.now = new Date(NOW.getTime() + 25 * 3600_000);
    const res = await h.request('POST', `/api/tasks/${card}/approve`);
    expect(res.status).toBe(409);
    expect(g.state.posts).toBe(0);
  });

  it('삭제 권한 오류는 "지웠다"가 아니다', async () => {
    const { h, g } = await setup();
    const ev = await h.chat('치과 일정 취소해줘');
    const card = cardFrom(ev);
    g.state.forbidDelete = true;
    await h.request('POST', `/api/tasks/${card}/approve`);
    expect(g.state.events).toHaveLength(1);
    const row = h.db.get<{ status: string }>(`SELECT status FROM tasks WHERE id = ?`, card)!;
    expect(row.status).toBe('failed');
  });
});

describe('R41-01 중지·재개', () => {
  it('중지 후 재개 → 이미 끝난 단계 재실행 0건', async () => {
    const { h } = await setup();
    const plan: PlanInput = { title: '조회 4단계', taskType: 'custom', steps: Array.from({ length: 4 }, (_, i) => ({ title: `조회 ${i + 1}`, tool: i % 2 ? 'routine_list' : 'changes_recent', args: {}, dependsOn: i ? [i] : [] })) };
    const { task } = await startTask(h.env, h.deps, { plan, request: plan.title, source: 'chat', idempotencyKey: 'pr', runNow: false });
    await runTaskSlice(h.env, h.deps, task.id, { maxSteps: 2, interactive: true });
    await pauseTask(h.env, h.deps, task.id);
    await resumeTask(h.env, h.deps, task.id, { interactive: true });
    const t = await getTask(h, task.id);
    expect(t.status).toBe('completed');
    expect(t.steps.every((s) => s.attempts === 1)).toBe(true);
    expect(t.outcome).toBe('succeeded');
  });
});
