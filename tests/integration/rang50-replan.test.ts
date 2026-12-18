// R50-02 일정 재계획
import { describe, expect, it } from 'vitest';
import { answerText, createHarness } from '../helpers/harness';
import { connectCalendar, fakeGcal, GCAL_ENV } from '../helpers/fakeGcal';
import { computeCandidates, parseReplan } from '../../worker/src/replan/engine';
import type { CalEvent } from '../../worker/src/connectors/gcal';
import type { ReplanProposalDto } from '../../shared/replan';

const NOW = new Date('2026-12-18T01:00:00Z'); // 금 10:00 KST
const NOBUF = { beforeMin: 0, afterMin: 0 };
type Ev = { type: string; task?: { id: string; what?: string; status?: string }; text?: string };
const cardOf = (evs: Ev[]) => evs.find((e) => e.type === 'approval')?.task;
const meeting = { id: 'm', etag: '"1"', summary: '팀 회의', start: { dateTime: '2026-12-19T14:00:00+09:00' }, end: { dateTime: '2026-12-19T15:00:00+09:00' } };

async function setup(events = [meeting], fetchWrap?: (f: typeof fetch) => typeof fetch) {
  const g = fakeGcal(events);
  const h = await createHarness({ now: NOW, fetch: fetchWrap ? fetchWrap(g.fn as typeof fetch) : g.fn, env: GCAL_ENV });
  await h.login();
  await connectCalendar(h);
  return { h, g };
}

describe('R50-02 요청 해석·후보(순수)', () => {
  it('범위·시간·완충·제목, 자정 넘김, 월말', () => {
    const r = parseReplan('내일 13~18시에 블로그 작업 3시간 잡아줘. 회의 끝나고 30분 준비해야 해', NOW, NOBUF);
    expect(r).toMatchObject({ title: '블로그 작업', durationMin: 180, bufferAfterMin: 30, windowStart: '2026-12-19T04:00:00.000Z', windowEnd: '2026-12-19T09:00:00.000Z' });
    expect(parseReplan('오늘 밤 10시~새벽 2시에 1시간 반 잡아줘', NOW, NOBUF)).toMatchObject({ durationMin: 90, windowStart: '2026-12-18T13:00:00.000Z', windowEnd: '2026-12-18T17:00:00.000Z' });
    expect(parseReplan('12월 31일 오후 9시부터 11시까지 2시간 잡아줘', NOW, NOBUF)).toMatchObject({ windowStart: '2026-12-31T12:00:00.000Z' });
    expect(parseReplan('내일 3시에 1시간 회의 잡아줘', NOW, NOBUF)).toBeNull(); // 범위 없음 → 일정 등록이 맡음
    expect(parseReplan('내일 13~18시에 잡아줘', NOW, NOBUF)).toEqual({ missing: '얼마나 필요한지(예: 3시간)' });
  });
  it('종일 일정은 막지 않고, 반복 일정 회차·다른 시간대 일정은 실제 시각으로 막는다', () => {
    const ev = (id: string, start: string, end: string, extra: Partial<CalEvent> = {}): CalEvent => ({ id, etag: null, title: id, start: new Date(start).toISOString(), end: new Date(end).toISOString(), allDay: false, recurring: false, location: null, href: null, ...extra });
    const r = parseReplan('내일 9~12시에 2시간 잡아줘', NOW, NOBUF) as Exclude<ReturnType<typeof parseReplan>, null | { missing: string }>;
    const c = computeCandidates(
      [
        ev('휴가', '2026-12-19T00:00:00+09:00', '2026-12-20T00:00:00+09:00', { allDay: true }),
        ev('스탠드업', '2026-12-19T10:00:00+09:00', '2026-12-19T10:15:00+09:00', { recurring: true }),
        ev('뉴욕 통화', '2026-12-18T21:00:00-05:00', '2026-12-18T21:30:00-05:00'), // = 12/19 11:00~11:30 KST
      ],
      r,
    );
    expect(c.candidates).toHaveLength(0);
    expect(c.shortfall!.split!.parts.map((p) => p.start)).toEqual(['2026-12-19T00:00:00.000Z', '2026-12-19T01:15:00.000Z', '2026-12-19T02:30:00.000Z']); // 60+45+15분
  });
});

describe('R50-02 대화·승인', () => {
  it('지시서 예: 14~15시 회의 + 뒤 30분 준비면 15:30~18:30 을 범위 안 후보로 내지 않고, 범위 연장 동의를 묻는다', async () => {
    const { h, g } = await setup();
    const t = answerText(await h.chat('내일 13~18시에 블로그 작업 3시간 잡아줘. 회의 끝나고 30분 준비해야 해'));
    expect(t).not.toMatch(/\d번: /);
    expect(t).toContain('범위 연장(동의 필요)');
    expect(t).toContain('오후 3시 30분');
    expect(t).toContain('나눠서');
    // 동의 없이 번호로는 못 고름
    expect(answerText(await h.chat('1번 후보로 잡아줘'))).toContain('후보가 없어요');
    const card = cardOf((await h.chat('범위 늘려서 잡아줘')) as Ev[])!;
    expect(card.what).toContain('요청 범위 밖까지 늘림');
    expect(g.state.posts).toBe(0); // 승인 전 쓰기 0
    const ap = await h.request('POST', `/api/tasks/${card.id}/approve`);
    expect(ap.status).toBe(200);
    expect(((await ap.json()) as { data: { verify: string } }).data.verify).toBe('verified'); // 쓴 뒤 다시 읽어 확인
    expect(g.state.posts).toBe(1);
    const made = g.state.events.find((e) => e.summary === '블로그 작업')!;
    expect(made.start.dateTime && new Date(made.start.dateTime).toISOString()).toBe('2026-12-19T06:30:00.000Z');
  });

  it('후보 3개 → 고르기 → 승인 전에 원본이 바뀌면 쓰지 않고 이 제안만 다시 계산', async () => {
    const { h, g } = await setup();
    const t = answerText(await h.chat('내일 9~18시에 2시간 잡아줘'));
    expect(t.match(/\d번: /g)).toHaveLength(3);
    const card = cardOf((await h.chat('2번 후보로 잡아줘')) as Ev[])!;
    expect(card.what).toContain('영향받는 알림: 없음');
    g.touch('m', { start: { dateTime: '2026-12-19T09:00:00+09:00' }, end: { dateTime: '2026-12-19T12:00:00+09:00' } });
    const r = await h.request('POST', `/api/tasks/${card.id}/approve`);
    const body = JSON.stringify(await r.json());
    expect(body).toContain('바뀐 일정: 팀 회의');
    expect(g.state.posts).toBe(0);
  });

  it('여러 개 중 일부만 만들어지면 실제 반영 내역과 되돌리기 카드(별도 승인)', async () => {
    let posts = 0;
    const wrap = (f: typeof fetch): typeof fetch => async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (method === 'POST' && url.endsWith('/calendars/primary/events') && ++posts === 2) return new Response('{"error":"backend"}', { status: 500 });
      return f(input, init);
    };
    const { h, g } = await setup([meeting], wrap);
    answerText(await h.chat('내일 13~17시에 집필 3시간 나눠서 잡아줘'));
    const card = cardOf((await h.chat('나눠서 잡아줘')) as Ev[])!;
    expect(card.what).toContain(' + '); // 두 조각
    const res = JSON.stringify(await (await h.request('POST', `/api/tasks/${card.id}/approve`)).json());
    expect(res).toContain('2개 중 1개만 만들었어요');
    expect(g.state.events.filter((e) => e.summary === '집필')).toHaveLength(1);
    const comp = h.db.raw.prepare(`SELECT tool, status FROM tasks WHERE tool = 'calendar_delete'`).all();
    expect(comp).toEqual([{ tool: 'calendar_delete', status: 'awaiting_approval' }]);
    expect(g.state.deletes).toBe(0); // 되돌리기도 승인 전에는 안 함
  });

  it('API: 제안·고르기(카드만)·완충 설정, 일정 등록 말은 그대로', async () => {
    const { h, g } = await setup();
    await h.request('PUT', '/api/schedule/buffers', { afterMin: 30 });
    const p = ((await (await h.request('POST', '/api/replan/propose', { text: '내일 13~18시에 3시간 잡아줘' })).json()) as { data: ReplanProposalDto }).data;
    expect(p.request.bufferAfterMin).toBe(30);
    expect(p.candidates).toHaveLength(0);
    expect((await h.request('POST', `/api/replan/${p.id}/apply`, { no: 1 })).status).toBe(409);
    const ok = await h.request('POST', `/api/replan/${p.id}/apply`, { option: 'extend' });
    expect(ok.status).toBe(200);
    expect(g.state.posts).toBe(0);
    expect(cardOf((await h.chat('내일 3시에 1시간 회의 잡아줘')) as Ev[])).toBeTruthy();
    expect(h.db.count('tasks', "tool = 'calendar_create'")).toBe(1);
  });
});
