// 4.0 → 6.0 업그레이드: 새 코드가 옛 DB(0008까지)에서도 버티고, 0009~0012 를 번호 순으로 올린 뒤 기존 자료가 그대로인지.
import { describe, expect, it } from 'vitest';
import { runAgendaTick } from '../../worker/src/agenda/Agenda';
import { FEATURES } from '../../worker/src/lib/features';
import { answerText, createHarness } from '../helpers/harness';

const NOW = new Date('2026-12-18T01:00:00Z');
type H = Awaited<ReturnType<typeof createHarness>>;
const data = async <T>(r: Response | Promise<Response>) => ((await (await r).json()) as { data: T }).data;
const OLD_TABLES = ['tasks', 'life_records', 'inbox_items', 'people', 'important_dates', 'price_watch_items', 'memories', 'goals', 'goal_steps', 'agent_tasks', 'agent_task_steps', 'routines'];
const GETS = ['/api/today', '/api/timeline?from=2026-12-01&to=2026-12-31', '/api/search?q=이어폰', '/api/insights', '/api/projects', '/api/goal-review', '/api/patterns', '/api/reports?kind=month&period=2026-12', '/api/automations', '/api/modes', '/api/alerts', '/api/life/records', '/api/features'];
const dump = (h: H) => Object.fromEntries(OLD_TABLES.map((t) => [t, h.db.raw.prepare(`SELECT * FROM ${t}`).all().map((r) => ({ ...r }))])) as Record<string, Record<string, unknown>[]>;

/** 4.0 에서 쓰던 합성 자료(4.0 열만 사용) */
async function seed40(h: H) {
  const at = NOW.toISOString();
  h.db.raw.exec(`
    INSERT INTO goals (id, title, description, category, status, priority, created_at, updated_at) VALUES ('g1','운동 습관','','health','active',2,'${at}','${at}');
    INSERT INTO goal_steps (id, goal_id, seq, title, status) VALUES ('s1','g1',1,'운동화 사기','todo');
    INSERT INTO agent_tasks (id, title, task_type, status, source, goal_id, created_at, updated_at, idempotency_key, last_activity_at) VALUES ('a1','조사','ai_plan','completed','chat','g1','${at}','${at}','k1','${at}');
    INSERT INTO memories (id, kind, text, source, pinned, created_at, updated_at) VALUES ('m1','fact','아침엔 커피','user_said',0,'${at}','${at}');
    INSERT INTO tasks (id, title, status, risk, tool, plan_json, what, target, reversible, created_at, updated_at, due_at) VALUES ('t1','알림: 약','planned','A1','reminder','{"message":"약"}','알림','나에게','취소 가능','${at}','${at}','2026-12-19T00:00:00.000Z');
  `);
}

describe('업그레이드', () => {
  it('0008 DB 에서도 화면이 500 을 내지 않고, 없는 기능만 이유와 함께 꺼진다', async () => {
    const h = await createHarness({ now: NOW, upTo: 8 });
    expect((await h.login()).ok).toBe(true);
    await seed40(h);
    for (const p of GETS) expect([p, (await h.request('GET', p)).status < 500]).toEqual([p, true]);
    const off = await h.request('GET', '/api/projects');
    expect(off.status).toBe(404);
    expect(await off.text()).toContain('0011');
    expect(answerText(await h.chat('오늘 일정 알려줘')).length).toBeGreaterThan(3);
    expect(h.db.count('memories')).toBe(1);
  });

  it('0009~0012 를 올리면 기존 줄의 값이 하나도 바뀌지 않고, 새 기능이 모두 켜진다', async () => {
    const h = await createHarness({ now: NOW, upTo: 8 });
    await h.login();
    await seed40(h);
    const { item } = await data<{ item: { id: string } }>(h.request('POST', '/api/inbox', { type: 'text', text: '넷플릭스 구독 17,000원 매월 25일 결제' }));
    const before = dump(h);
    expect(before.inbox_items).toHaveLength(1);
    for (const n of [9, 10, 11, 12]) h.db.migrate(n);
    const after = dump(h);
    for (const t of OLD_TABLES) {
      expect(after[t]).toHaveLength(before[t]!.length);
      before[t]!.forEach((r, i) => expect(after[t]![i]).toMatchObject(r));
    }
    for (const p of GETS) expect([p, (await h.request('GET', p)).status]).toEqual([p, 200]);
    const off = async () => JSON.stringify(await data(h.request('GET', '/api/features'))).match(/"name":"\w+","label":"[^"]*","on":false/g) ?? [];
    // 0015(개인 운영)만 아직 꺼져 있고, 마저 올리면 꺼진 기능이 없다
    expect(await off()).toEqual([expect.stringContaining('"name":"ops"')]);
    h.db.migrate();
    expect(await off()).toEqual([]);
    expect(Object.keys(FEATURES).length).toBeGreaterThan(10);
    // 옛 자료로 새 기능을 바로 쓴다
    expect((await h.request('GET', `/api/inbox/${item.id}`)).status).toBe(200);
    expect(JSON.stringify(await data(h.request('GET', '/api/goal-review')))).toContain('운동 습관');
    expect(JSON.stringify(await data(h.request('GET', '/api/relations?type=goal&id=g1')))).toContain('조사');
    await runAgendaTick(h.env, h.deps);
    expect(h.db.get<{ status: string }>(`SELECT status FROM tasks WHERE id = 't1'`).status).toBe('planned');
  });

  it('빈 DB 에 전부 올린 상태: 모든 화면 API 가 빈 상태로 200', async () => {
    const h = await createHarness({ now: NOW });
    await h.login();
    for (const p of GETS) expect([p, (await h.request('GET', p)).status]).toEqual([p, 200]);
  });
});
