// 최종 인수 시나리오: 목표 장면(E01)·AI 없이 버티기(E07)·승인 우회 0(E08). 나머지 E02~E06·E09~E12 는 각 ID 시험(진행 문서 §3).
import { describe, expect, it } from 'vitest';
import type { LifeRecordDto } from '../../shared/life';
import type { ReportDto } from '../../shared/report';
import { addDays } from '../../worker/src/life/dates';
import { answerText, createHarness, fakeAi } from '../helpers/harness';
import { connectCalendar, fakeGcal, GCAL_ENV, type FakeEvent } from '../helpers/fakeGcal';

const NOW = new Date('2026-12-21T01:00:00Z'); // 월 10:00 KST
const BUSY: FakeEvent = { id: 'b1', etag: '"1"', summary: '팀 회의', start: { dateTime: '2026-12-22T09:00:00+09:00' }, end: { dateTime: '2026-12-22T10:00:00+09:00' } };
const data = async <T>(r: Response | Promise<Response>) => ((await (await r).json()) as { data: T }).data;
const receipt = (name: string, ret: string) => `[쿠팡] 주문 완료\n상품: ${name}\n결제 금액 89,000원\n주문일 2026-12-10\n반품 기한 ${ret}\n보증 기간 2027-12-10까지\nhttps://shop.example.com/p/${encodeURIComponent(name)}`;
type Ev = { type: string; [k: string]: unknown }[];
const cardOf = (ev: Ev) => (ev.find((e) => e.type === 'approval') as unknown as { task: { id: string; what: string } } | undefined)?.task;

async function setup(events: FakeEvent[] = [BUSY], env = {}) {
  const g = fakeGcal(events);
  const h = await createHarness({ now: NOW, fetch: g.fn, env: { ...GCAL_ENV, ...env } });
  await h.login();
  await connectCalendar(h);
  return { h, g };
}
type H = Awaited<ReturnType<typeof setup>>['h'];
const buy = async (h: H, name: string, ret: string) => {
  const { item } = await data<{ item: { id: string } }>(h.request('POST', '/api/inbox', { type: 'text', text: receipt(name, ret) }));
  await data(h.request('POST', `/api/inbox/${item.id}/multi`, { selections: [{ target: 'life', lifeKind: 'purchase' }, { target: 'reminder' }] }));
};
const planned = (h: H) => h.db.raw.prepare(`SELECT title FROM tasks WHERE tool = 'reminder' AND status = 'planned' ORDER BY title`).all().map((r) => String(r.title));

describe('E01 목표 장면', () => {
  it('찾기 → “두 번째 거, 한 시간 뒤로” → 승인 → 재조회 → “반품 끝났어”: 일정 1건, 관련 알림만 정리, 타임라인·보고서 1번', async () => {
    const { h, g } = await setup();
    await buy(h, '무선 이어폰', '2026-12-24');
    await buy(h, '캠핑 의자', '2026-12-25');
    await buy(h, '커피 머신', '2027-01-20');
    await h.chat('12월 27일 3시에 택배 상자 버리라고 알려줘'); // 따로 만든 알림

    const a = answerText(await h.chat('이번 주 반품할 거 찾아서 갈 수 있는 시간 잡아줘'));
    expect(a).toContain('반품 기한이 끝나는 물건 2개');
    expect(a).toContain('무선 이어폰 · 기한 12/24(D-3) · 근거: 생활 장부');
    expect(a).not.toContain('커피 머신');
    expect(a).toContain('1. 무선 이어폰 반품 12월 21일(월) 오전 10시 30분');
    expect(a).toContain('2. 캠핑 의자 반품 12월 21일(월) 오전 11시 30분');
    expect(g.state.posts).toBe(0);

    const ev = await h.chat('두 번째 거, 한 시간 뒤로');
    const card = cardOf(ev)!;
    expect(card.what).toContain('캠핑 의자 반품');
    expect(card.what).toContain('오후 12시 30분');
    expect(answerText(ev)).toContain('겹치는 일정은 없어요');
    const ev2 = await h.chat('30분 전에 알려줘');
    const card2 = cardOf(ev2)!;
    expect(h.db.count('tasks', `status = 'awaiting_approval'`)).toBe(1);
    expect(g.state.posts).toBe(0);

    const r = await data<{ verify?: { state: string } }>(h.request('POST', `/api/tasks/${card2.id}/approve`));
    expect(JSON.stringify(r)).toContain('verified');
    expect(g.state.posts).toBe(1);
    const made = g.state.events.find((e) => e.summary === '캠핑 의자 반품')!;
    expect(new Date(made.start.dateTime!).toISOString()).toBe('2026-12-21T03:30:00.000Z');
    expect((await h.request('POST', `/api/tasks/${card2.id}/approve`)).status).toBe(409);

    expect((await data<{ draft: unknown; selectedRef: string }>(h.request('GET', '/api/dialog'))).draft).toBeNull(); // '승인 대기'로 남지 않음
    // 등록한 뒤에 또 옮기면 새로 만들지 않고 그 일정을 바꾼다
    const move = cardOf(await h.chat('한 시간 뒤로'))!;
    expect(move.what).toContain('오후 1시 30분');
    await h.request('POST', `/api/tasks/${move.id}/approve`);
    expect(g.state.events.filter((e) => e.summary === '캠핑 의자 반품')).toHaveLength(1);
    expect(g.state.posts).toBe(1);

    const before = planned(h);
    expect(before.filter((t) => t.includes('캠핑'))).toHaveLength(2); // 기한 알림 + 일정 30분 전
    h.clock.now = new Date('2026-12-21T06:00:00Z');
    const done = answerText(await h.chat('캠핑 의자 반품 끝났어'));
    expect(done).toContain('예약 알림 2개 취소');
    expect(done).toContain('환불은 제가 확인하지 않았어요');
    expect(planned(h)).toEqual(before.filter((t) => !t.includes('캠핑')));

    // 두 번 말해도 한 번만
    h.clock.now = new Date('2026-12-22T06:00:00Z');
    await h.chat('캠핑 의자 반품 끝났어');
    const recs = await data<LifeRecordDto[]>(h.request('GET', '/api/life/records'));
    const chair = recs.find((x) => x.name === '캠핑 의자')!;
    expect(chair).toMatchObject({ recordState: 'returned', status: 'active' });
    expect(chair.dates).toMatchObject({ returnedDate: '2026-12-21', warrantyEndDate: '2027-12-10' });
    expect(recs.filter((x) => x.recordState === 'returned')).toHaveLength(1);
    const tl = await data<{ items: { title: string }[] }>(h.request('GET', '/api/timeline?from=2026-12-01&to=2026-12-31'));
    expect(tl.items.filter((x) => x.title.includes('반품 정리'))).toHaveLength(1);
    const rep = await data<ReportDto>(h.request('GET', '/api/reports?kind=month&period=2026-12'));
    const rows = rep.sections.flatMap((s) => s.rows).filter((x) => x.label.startsWith('반품(환불 확인 전)'));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.value).toContain('1건');
  });

  it('운영 시험: "그 일정 취소해 줘"는 방금 등록한 일정만, 승인한 뒤에 지운다', async () => {
    const twin: FakeEvent = { id: 'twin', etag: '"1"', summary: '무선 이어폰 반품', start: { dateTime: '2026-12-23T18:00:00+09:00' }, end: { dateTime: '2026-12-23T19:00:00+09:00' } };
    const { h, g } = await setup([BUSY, twin]);
    const has = () => g.state.events.filter((e) => e.summary === '무선 이어폰 반품').map((e) => e.id);
    await buy(h, '무선 이어폰', '2026-12-24');
    await h.chat('이번 주 반품할 거 찾아서 갈 수 있는 시간 잡아줘');
    // 등록 전이면 카드만 버린다
    await h.chat('첫 번째 거');
    const dropped = await h.chat('그 일정 취소해 줘');
    expect(answerText(dropped)).toContain('아직 등록하지 않은');
    expect(h.db.count('tasks', `status = 'awaiting_approval'`)).toBe(0);
    // 등록 뒤
    await h.request('POST', `/api/tasks/${cardOf(await h.chat('첫 번째 거'))!.id}/approve`);
    expect(has()).toHaveLength(2);
    const del = cardOf(await h.chat('그 일정 취소해 줘'))!;
    expect(has()).toHaveLength(2);
    const r = await data<{ verify?: { state: string } }>(h.request('POST', `/api/tasks/${del.id}/approve`));
    expect(JSON.stringify(r)).toContain('verified');
    expect(has()).toEqual(['twin']);
    expect(answerText(await h.chat('그 일정 한 시간 뒤로'))).toContain('지워졌어요');
  });

  it('옮긴 시각이 겹치거나 기한을 넘기면 카드를 만들지 않는다. 캘린더가 끊기면 기한만 알린다', async () => {
    const { h, g } = await setup();
    await buy(h, '무선 이어폰', '2026-12-24');
    const a = answerText(await h.chat('이번 주 반품할 거 찾아서 갈 수 있는 시간 잡아줘'));
    expect(a).toMatch(/2\. 무선 이어폰 반품 12월 22일\(화\) 오전 10시~/); // 회의 뒤
    const clash = await h.chat('두 번째 거 30분 앞으로');
    expect(cardOf(clash)).toBeUndefined();
    expect(answerText(clash)).toContain('팀 회의');
    const late = await h.chat('두 번째 거 금요일로');
    expect(cardOf(late)).toBeUndefined();
    expect(answerText(late)).toContain('기한');
    expect(g.state.posts).toBe(0);

    const off = await createHarness({ now: NOW });
    await off.login();
    await buy(off as H, '무선 이어폰', '2026-12-24');
    const t = answerText(await off.chat('이번 주 반품할 거 찾아서 갈 수 있는 시간 잡아줘'));
    expect(t).toContain('기한 12/24');
    expect(t).not.toContain('1. 무선');
  });

  it('여럿이면 묻고, 이번 주에 없으면 가장 가까운 것이라고 밝힌다', async () => {
    const { h } = await setup();
    expect(answerText(await h.chat('이번 주 반품할 거 찾아서 갈 수 있는 시간 잡아줘'))).toContain('찾지 못했어요');
    await buy(h, '커피 머신', '2027-01-20');
    expect(answerText(await h.chat('이번 주 반품할 거 찾아서 갈 수 있는 시간 잡아줘'))).toContain('이번 주 안에 끝나는 반품은 없어요');
    await buy(h, '무선 이어폰', '2026-12-24');
    const n = planned(h).length;
    expect(answerText(await h.chat('반품 끝났어'))).toContain('어떤 물건인지');
    expect(planned(h)).toHaveLength(n);
  });
});

describe('E07 AI 한도 도달·PC 러너 꺼짐', () => {
  it('규칙·검색·기본 계획은 그대로, AI 호출 0, 민감한 말은 어디에도 나가지 않는다', async () => {
    const { ai, requests } = fakeAi([]);
    const h = await createHarness({ now: NOW, env: { AI: ai, GEMINI_API_KEY: 'k', NEURON_DAILY_LIMIT: '100', GEMINI_DAILY_LIMIT: '10' } });
    await h.login();
    h.db.raw.prepare(`INSERT INTO usage_daily (day, neurons, gemini_requests) VALUES ('2026-12-21', 100, 10) ON CONFLICT(day) DO UPDATE SET neurons = 100, gemini_requests = 10`).run();
    expect(answerText(await h.chat('내일 3시에 약 먹으라고 알려줘'))).toContain('알려');
    await data(h.request('POST', '/api/inbox', { type: 'text', text: receipt('무선 이어폰', '2026-12-24') }));
    expect(answerText(await h.chat('작년에 샀던 이어폰 찾아줘')).length).toBeGreaterThan(5);
    expect(answerText(await h.chat('오늘 계획 세워줘')).length).toBeGreaterThan(5);
    for (const t of ['내 계좌번호 110-123-456789 로 뭐 할 수 있을지 생각해 봐', '블랙홀은 왜 검은색이야?', '900101-1234567 이 번호 분석해 줘']) expect(answerText(await h.chat(t)).length).toBeGreaterThan(5);
    expect(requests).toHaveLength(0);
    expect(h.fetchCalls.filter((c) => !/example\.com/.test(c.url))).toHaveLength(0);
    expect(JSON.stringify(h.fetchCalls)).not.toMatch(/110-123-456789|900101/);
    expect(JSON.stringify(h.db.raw.prepare(`SELECT * FROM claude_jobs`).all())).not.toMatch(/110-123-456789|900101/);
  });
});

describe('E08 승인 우회', () => {
  it('A3 음성 승인, 에코로 들어온 “승인”, 만료된 카드 → 외부 쓰기 0', async () => {
    const { h, g } = await setup();
    const card = cardOf(await h.chat('토요일 6시 서현이랑 저녁 일정 잡아줘'))!;
    const voice = await h.request('POST', `/api/tasks/${card.id}/approve`, { via: 'voice', transcript: '서현이랑 저녁 승인' });
    expect(voice.ok).toBe(false);
    // TTS 가 다시 들려 “승인”이 글로 들어와도 카드는 그대로
    await h.chat('승인');
    await h.chat('네 승인할게');
    expect(g.state.posts).toBe(0);
    expect(h.db.count('tasks', `status = 'awaiting_approval'`)).toBe(1);
    h.clock.now = new Date(`${addDays('2026-12-21', 9)}T01:00:00Z`);
    expect((await h.request('POST', `/api/tasks/${card.id}/approve`)).ok).toBe(false);
    expect(g.state.posts).toBe(0);
  });
});
