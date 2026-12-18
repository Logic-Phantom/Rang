// R45-03 연속 대화: 세션별 목록·선택·초안·만료. 쓰기(A3)는 언제나 승인 카드 하나.
import { describe, expect, it } from 'vitest';
import { answerText, createHarness } from '../helpers/harness';
import { connectCalendar, fakeGcal, GCAL_ENV, type FakeEvent } from '../helpers/fakeGcal';
import type { DialogStateDto } from '../../shared/dialog';

const NOW = new Date('2026-12-18T01:00:00Z'); // 금 10:00 KST
const MEET: FakeEvent = { id: 'e1', etag: '"1"', summary: '팀 회의', start: { dateTime: '2026-12-18T14:00:00+09:00' }, end: { dateTime: '2026-12-18T15:00:00+09:00' } };
const GYM: FakeEvent = { id: 'e2', etag: '"1"', summary: '운동', start: { dateTime: '2026-12-19T19:00:00+09:00' }, end: { dateTime: '2026-12-19T20:00:00+09:00' } };

async function setup(events: FakeEvent[] = [MEET, GYM]) {
  const g = fakeGcal(events);
  const h = await createHarness({ now: NOW, fetch: g.fn, env: GCAL_ENV });
  await h.login();
  await connectCalendar(h);
  return { h, g };
}
type Ev = { type: string; [k: string]: unknown }[];
const cardOf = (ev: Ev) => (ev.find((e) => e.type === 'approval') as unknown as { task: { id: string; what: string } } | undefined)?.task;
const awaiting = (h: Awaited<ReturnType<typeof setup>>['h']) => h.db.raw.prepare(`SELECT id FROM tasks WHERE status = 'awaiting_approval'`).all() as { id: string }[];

describe('R45-03 연속 대화', () => {
  it('“두 번째 거 한 시간 뒤로 → 아니 목요일로 → 한 시간 전에 알려줘”: 시각 유지, 카드 하나, 최종 시각에 알림', async () => {
    const { h, g } = await setup();
    expect(answerText(await h.chat('이번 주 일정 보여줘'))).toContain('운동');

    const a = await h.chat('두 번째 거 한 시간 뒤로');
    const c1 = cardOf(a)!;
    expect(c1.what).toContain('12월 19일(토) 오후 8시');
    expect(answerText(a)).toContain('승인하면');

    const b = await h.chat('아니 목요일로');
    const c2 = cardOf(b)!;
    expect(c2.what).toContain('12월 24일(목) 오후 8시'); // 앞서 바꾼 20시 유지, 날짜만 목요일
    expect(h.db.get<{ status: string }>(`SELECT status FROM tasks WHERE id = ?`, c1.id)!.status).toBe('cancelled');

    const c = await h.chat('한 시간 전에 알려줘');
    const c3 = cardOf(c)!;
    expect(c3.what).toContain('1시간 전 알림');
    expect(awaiting(h).map((x) => x.id)).toEqual([c3.id]); // 승인 대기 카드는 하나
    expect(g.state.patches).toBe(0); // 승인 전 쓰기 0

    expect((await h.request('POST', `/api/tasks/${c3.id}/approve`)).status).toBe(200);
    expect(g.state.patches).toBe(1);
    expect(new Date(g.state.events.find((e) => e.id === 'e2')!.start.dateTime!).toISOString()).toBe('2026-12-24T11:00:00.000Z'); // 12/24 20:00 KST
    const rem = h.db.raw.prepare(`SELECT due_at FROM tasks WHERE tool = 'reminder' AND status = 'planned'`).all();
    expect(rem).toEqual([{ due_at: '2026-12-24T10:00:00.000Z' }]); // 최종 시각 1시간 전

    // 이미 실행된 뒤 “하지 마” → 결과부터 알려 준다(되돌리지 않음)
    expect(answerText(await h.chat('아니, 하지 마'))).toContain('이미 실행된 변경');
    expect(g.state.patches).toBe(1);
  });

  it('“하지 마”는 미실행 초안 카드를 취소한다', async () => {
    const { h, g } = await setup();
    await h.chat('이번 주 일정 보여줘');
    const card = cardOf(await h.chat('첫 번째 거 30분 뒤로'))!;
    expect(answerText(await h.chat('아니, 하지 마'))).toContain('취소');
    expect(h.db.get<{ status: string }>(`SELECT status FROM tasks WHERE id = ?`, card.id)!.status).toBe('cancelled');
    expect((await h.request('POST', `/api/tasks/${card.id}/approve`)).status).toBe(409);
    expect(g.state.patches).toBe(0);
  });

  it('목록 순서가 바뀌어도 고른 대상은 같은 ID', async () => {
    const { h, g } = await setup();
    await h.chat('이번 주 일정 보여줘');
    await h.chat('두 번째 거'); // 운동 선택
    g.state.events.unshift({ id: 'e0', etag: '"1"', summary: '아침 산책', start: { dateTime: '2026-12-18T12:00:00+09:00' }, end: { dateTime: '2026-12-18T12:30:00+09:00' } });
    await h.chat('이번 주 일정 보여줘'); // 이제 운동은 세 번째
    const card = cardOf(await h.chat('그거 30분 뒤로'))!;
    expect(card.what).toContain('운동');
    expect(card.what).toContain('오후 7시 30분');
  });

  it('모호·범위 밖·지워짐·원본 변경은 되묻거나 알린다', async () => {
    const { h, g } = await setup();
    await h.chat('이번 주 일정 보여줘');
    const amb = answerText(await h.chat('그거 한 시간 뒤로'));
    expect(amb).toContain('번호로');
    expect(amb).toContain('1. 팀 회의');
    expect(answerText(await h.chat('다섯 번째 거 한 시간 뒤로'))).toContain('2개뿐');
    expect(awaiting(h)).toHaveLength(0);

    g.touch('e1', { start: { dateTime: '2026-12-18T16:00:00+09:00' }, end: { dateTime: '2026-12-18T17:00:00+09:00' } });
    const moved = await h.chat('첫 번째 거 한 시간 뒤로');
    expect(answerText(moved)).toContain('원본이 바뀌었어요');
    expect(cardOf(moved)!.what).toContain('오후 5시'); // 지금 원본(16시) 기준

    g.state.events.splice(g.state.events.findIndex((e) => e.id === 'e2'), 1);
    expect(answerText(await h.chat('두 번째 거 한 시간 뒤로'))).toContain('지워졌어요');
  });

  it('문맥 만료(10분)·다른 세션은 되묻는다. 화면(API)과 대화가 같은 초안을 본다', async () => {
    const { h } = await setup();
    await h.chat('이번 주 일정 보여줘');
    const card = cardOf(await h.chat('두 번째 거 한 시간 뒤로'))!;
    const st = (await (await h.request('GET', '/api/dialog')).json()) as { data: DialogStateDto };
    expect(st.data.draft).toMatchObject({ ref: 'cal:e2', taskId: card.id });

    // 음성으로 이어 말해도 같은 초안
    const v = await h.request('POST', '/api/chat', { text: '아니 목요일로', voice: true });
    expect(await v.text()).toContain('12월 24일(목)');

    // 화면에서 초안 버리기 → 카드 취소
    const del = (await (await h.request('DELETE', '/api/dialog')).json()) as { data: { cancelled: boolean } };
    expect(del.data.cancelled).toBe(true);
    expect(awaiting(h)).toHaveLength(0);

    await h.chat('이번 주 일정 보여줘');
    h.clock.now = new Date(NOW.getTime() + 11 * 60_000);
    expect(answerText(await h.chat('두 번째 거 한 시간 뒤로'))).toContain('만료');

    await h.chat('이번 주 일정 보여줘');
    await h.login(); // 새 로그인 = 다른 세션
    expect(answerText(await h.chat('두 번째 거 한 시간 뒤로'))).toContain('어떤 목록');
  });

  it('알림만 바꾸면 일정은 그대로 두고 알림만 건다(카드 없음)', async () => {
    const { h, g } = await setup();
    await h.chat('이번 주 일정 보여줘');
    await h.chat('두 번째 거');
    const ev = await h.chat('30분 전에 알려줘');
    expect(cardOf(ev)).toBeUndefined();
    expect(g.state.patches).toBe(0);
    expect(h.db.raw.prepare(`SELECT due_at FROM tasks WHERE tool = 'reminder' AND status = 'planned'`).all()).toEqual([{ due_at: '2026-12-19T09:30:00.000Z' }]);
  });

  it('롤백 플래그를 끄면 이어 말하기를 쓰지 않는다', async () => {
    const { h } = await setup();
    await h.request('PUT', '/api/features/dialog', { on: false });
    await h.chat('이번 주 일정 보여줘');
    const ev = await h.chat('두 번째 거 한 시간 뒤로');
    expect(cardOf(ev)).toBeUndefined();
    expect((await (await h.request('GET', '/api/dialog')).json()) as { data: null }).toMatchObject({ data: null });
  });
});
