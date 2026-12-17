// 랭 4.0 통합: Inbox → 확인 → 생활 장부 → 알림 → 오늘의 계획, 기념일, 가격 감시, 내보내기·삭제, 대화.
// 실제 Hono 앱 + D1(Node SQLite) + 가짜 외부 응답. 모든 데이터는 가짜다.
import { describe, expect, it } from 'vitest';
import type { DailyPlanDto } from '../../shared/types';
import type { InboxItemDto, LifeRecordDto, PersonDto, PriceWatchDto, UpcomingDto } from '../../shared/life';
import { answerText, createHarness, json, mockFetch, type MockCall } from '../helpers/harness';
import { nextWakeAt } from '../../worker/src/agenda/Agenda';
import { runLifeTick } from '../../worker/src/life/due';
import { first, all } from '../../worker/src/lib/db';

const NOW = new Date('2026-12-15T00:00:00Z'); // KST 12-15 09:00
type H = Awaited<ReturnType<typeof createHarness>>;
const data = async <T,>(res: Response) => {
  const b = (await res.json()) as { ok: boolean; data: T; error?: { message: string } };
  if (!b.ok) throw new Error(b.error?.message ?? 'fail');
  return b.data;
};

const PRODUCT = (price: number) => `<html><head><script type="application/ld+json">{"@type":"Product","name":"이어폰","offers":{"@type":"Offer","price":"${price}","priceCurrency":"KRW","availability":"https://schema.org/InStock"}}</script></head></html>`;

function shop() {
  const state = { price: 120000, pages: 0, robots: 0, blocked: false };
  const m = mockFetch((c: MockCall) => {
    if (c.url.endsWith('/robots.txt')) {
      state.robots++;
      return new Response('User-agent: *\nDisallow: /cart', { status: 200, headers: { 'content-type': 'text/plain' } });
    }
    if (c.url.startsWith('https://shop.example.com/item/')) {
      state.pages++;
      if (state.blocked) return new Response('captcha', { status: 403 });
      return new Response(PRODUCT(state.price), { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
    throw new Error(`예상하지 못한 호출 ${c.url}`);
  });
  return { ...m, state };
}

async function setup(fetchFn?: ReturnType<typeof shop>['fn']) {
  const h = await createHarness({ now: NOW, ...(fetchFn ? { fetch: fetchFn } : {}), env: { RESEARCH_DAILY_FETCH_LIMIT: '50' } });
  await h.login();
  return h;
}
const addText = (h: H, text: string) => h.request('POST', '/api/inbox', { type: 'text', text });

describe('Inbox → 생활 장부 → 알림 → 계획', () => {
  it('구독 메일을 넣으면 확인 대기 → 확인하면 장부에 저장 → 결제 하루 전 알림 1번 → 계획에 보인다', async () => {
    const h = await setup();
    const r = await data<{ item: InboxItemDto; duplicateOf: string | null }>(await addText(h, '[스트리밍플러스] 구독이 12월 17일에 갱신되며 매월 13,900원이 결제됩니다. 카드 4111 1111 1111 1111'));
    expect(r.item.kind).toBe('subscription');
    expect(r.item.sensitiveFound.length).toBeGreaterThan(0);
    expect(JSON.stringify(r.item)).not.toContain('4111 1111');
    // 아직 장부에는 없다(확인 전)
    expect(await data<LifeRecordDto[]>(await h.request('GET', '/api/life/records'))).toHaveLength(0);
    // 같은 글은 중복
    expect((await data<{ duplicateOf: string | null }>(await addText(h, '[스트리밍플러스] 구독이 12월 17일에 갱신되며 매월 13,900원이 결제됩니다. 카드 4111 1111 1111 1111'))).duplicateOf).toBe(r.item.id);

    const conv = await data<{ id: string }>(await h.request('POST', `/api/inbox/${r.item.id}/convert`, { target: 'life', lifeKind: 'subscription' }));
    const recs = await data<LifeRecordDto[]>(await h.request('GET', '/api/life/records'));
    expect(recs).toHaveLength(1);
    expect(recs[0]).toMatchObject({ id: conv.id, kind: 'subscription', amountMinor: 13900, cycle: 'monthly' });
    expect(recs[0]!.nextDueDate).toBe('2026-12-17');
    // 다시 옮기면 거절
    expect((await h.request('POST', `/api/inbox/${r.item.id}/convert`, { target: 'life', lifeKind: 'subscription' })).status).toBe(409);

    // 다가오는 일
    const up = await data<UpcomingDto[]>(await h.request('GET', '/api/life/upcoming?days=30'));
    expect(up.some((u) => u.ref === conv.id && u.daysLeft === 2)).toBe(true);

    // 12-16 08:00 KST 점검 → 하루 전 알림
    h.clock.now = new Date('2026-12-15T23:00:00Z');
    expect(await nextWakeAt(h.env, h.clock.now)).toBeLessThanOrEqual(h.clock.now.getTime() + 5000);
    const out = await runLifeTick(h.env, h.deps);
    expect(out.due).toBe(1);
    const n = await all<{ body: string }>(h.env.DB, `SELECT body FROM notifications`);
    expect(n.some((x) => x.body.includes('스트리밍플러스'))).toBe(true);
    // 같은 날 다시 돌려도 중복 알림 없음
    await runLifeTick(h.env, h.deps);
    expect((await all(h.env.DB, `SELECT body FROM notifications`)).length).toBe(n.length);

    // 오늘의 계획
    const plan = await data<DailyPlanDto>(await h.request('GET', '/api/plan?range=today'));
    expect(JSON.stringify(plan)).toContain('스트리밍플러스');
  });

  it('이미지는 비전 모델이 없으면 읽었다고 꾸미지 않는다', async () => {
    const h = await setup();
    const r = await data<{ item: InboxItemDto }>(await h.request('POST', '/api/inbox', { type: 'image', imageBase64: btoa('fake-image-bytes'), imageMime: 'image/jpeg', fileHash: 'a'.repeat(64) }));
    expect(['failed', 'needs_confirmation']).toContain(r.item.status);
    expect(r.item.error).toBeTruthy();
  });

  it('예약 문자 → 캘린더가 연결 안 됐으면 등록하지 않고 이유를 말한다(항목은 그대로)', async () => {
    const h = await setup();
    const r = await data<{ item: InboxItemDto }>(await addText(h, '[예시몰] 12월 20일 19:00 성수 레스토랑 2명 예약이 확정되었습니다.'));
    expect(r.item.kind).toBe('reservation');
    const res = await h.request('POST', `/api/inbox/${r.item.id}/convert`, { target: 'calendar' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { message: string } }).error.message).toContain('캘린더');
    expect((await first<{ n: number }>(h.env.DB, `SELECT COUNT(*) AS n FROM tasks`))?.n).toBe(0);
    // 알림으로는 옮길 수 있다
    const rem = await data<{ message: string }>(await h.request('POST', `/api/inbox/${r.item.id}/convert`, { target: 'reminder' }));
    expect(rem.message).toBeTruthy();
    expect((await first<{ status: string }>(h.env.DB, `SELECT status FROM inbox_items WHERE id = ?`, r.item.id))?.status).toBe('linked');
  });
});

describe('사람·기념일', () => {
  it('“다음 달 15일이 친구 생일이야” → 확인 → 사람·날짜 저장, 7일 전 알림', async () => {
    const h = await setup();
    const r = await data<{ item: InboxItemDto }>(await addText(h, '다음 달 15일이 민지 생일이야'));
    expect(r.item.kind).toBe('anniversary');
    await data(await h.request('POST', `/api/inbox/${r.item.id}/convert`, { target: 'date', relationship: 'friend' }));
    const people = await data<PersonDto[]>(await h.request('GET', '/api/people'));
    expect(people).toHaveLength(1);
    expect(people[0]!.dates[0]).toMatchObject({ kind: 'birthday', month: 1, day: 15, nextDate: '2027-01-15' });
    h.clock.now = new Date('2027-01-07T23:30:00Z'); // KST 01-08 08:30, D-7
    const out = await runLifeTick(h.env, h.deps);
    expect(out.due).toBe(1);
  });

  it('음력 날짜는 양력 날짜를 넣기 전까지 “확인 필요”로만 보인다', async () => {
    const h = await setup();
    const p = await data<PersonDto>(await h.request('POST', '/api/people', { displayName: '할머니', relationship: 'family' }));
    const d = await data<{ id: string }>(await h.request('POST', '/api/dates', { personId: p.id, kind: 'birthday', calendarType: 'lunar', month: 1, day: 3, label: '생신' }));
    let up = await data<UpcomingDto[]>(await h.request('GET', '/api/life/upcoming'));
    expect(up.find((u) => u.ref === d.id)).toMatchObject({ date: null });
    await data(await h.request('PATCH', `/api/dates/${d.id}`, { solarOverride: '2027-01-21' }));
    up = await data<UpcomingDto[]>(await h.request('GET', '/api/life/upcoming'));
    expect(up.find((u) => u.ref === d.id)).toMatchObject({ date: '2027-01-21' });
  });

  it('일부만 고치는 PATCH 는 빠진 칸(이름·날짜)을 지우지 않는다', async () => {
    const h = await setup();
    const p = await data<PersonDto>(await h.request('POST', '/api/people', { displayName: '테스트', relationship: 'friend' }));
    const d = await data<{ id: string }>(await h.request('POST', '/api/dates', { personId: p.id, kind: 'anniversary', calendarType: 'lunar', month: 1, day: 3, repeatYearly: false, label: '음력 기념일' }));
    const after = await data<{ label: string; repeatYearly: boolean; solarOverride: string }>(await h.request('PATCH', `/api/dates/${d.id}`, { solarOverride: '2027-01-31' }));
    expect(after).toMatchObject({ label: '음력 기념일', repeatYearly: false, solarOverride: '2027-01-31' });
    const rec = await data<LifeRecordDto>(await h.request('POST', '/api/life/records', { kind: 'subscription', name: '테스트', currency: 'USD', amountMinor: 999, cycle: 'monthly', dates: { nextPaymentDate: '2026-12-20' } }));
    const ended = await data<LifeRecordDto>(await h.request('PATCH', `/api/life/records/${rec.id}`, { status: 'ended' }));
    expect(ended).toMatchObject({ status: 'ended', currency: 'USD', dates: { nextPaymentDate: '2026-12-20' } });
  });

  it('같은 이름은 중복 경고', async () => {
    const h = await setup();
    await h.request('POST', '/api/people', { displayName: '민지', relationship: 'friend' });
    expect((await h.request('POST', '/api/people', { displayName: '민지', relationship: 'friend' })).status).toBe(409);
  });
});

describe('가격 감시', () => {
  it('robots 확인 → JSON-LD 가격 → 목표 도달 알림 1번, 하루 한 번 이하', async () => {
    const s = shop();
    const h = await setup(s.fn);
    const pw = await data<PriceWatchDto>(await h.request('POST', '/api/price-watch', { url: 'https://shop.example.com/item/77', name: '이어폰', targetMinor: 100000 }));
    const r = await data<{ result: string; item: PriceWatchDto }>(await h.request('POST', `/api/price-watch/${pw.id}/check`));
    expect(r.item.lastPriceMinor).toBe(120000);
    expect(s.state.robots).toBe(1);
    // 같은 날 다시 누르면 막는다
    expect((await h.request('POST', `/api/price-watch/${pw.id}/check`)).status).toBe(409);
    // 다음 날 가격 하락 → 점검 때 목표 도달 알림
    s.state.price = 95000;
    h.clock.now = new Date('2026-12-16T00:00:00Z');
    await runLifeTick(h.env, h.deps);
    const items = await data<PriceWatchDto[]>(await h.request('GET', '/api/price-watch'));
    expect(items[0]).toMatchObject({ lastPriceMinor: 95000, targetReached: true });
    const n = await all<{ body: string }>(h.env.DB, `SELECT body FROM notifications`);
    expect(n.some((x) => x.body.includes('이어폰'))).toBe(true);
  });

  it('사이트가 막으면 마지막 가격을 지우지 않고 실패로 표시한다', async () => {
    const s = shop();
    const h = await setup(s.fn);
    const pw = await data<PriceWatchDto>(await h.request('POST', '/api/price-watch', { url: 'https://shop.example.com/item/9', name: '의자', targetMinor: null }));
    await data(await h.request('POST', `/api/price-watch/${pw.id}/check`));
    s.state.blocked = true;
    h.clock.now = new Date('2026-12-16T01:00:00Z');
    await data(await h.request('POST', `/api/price-watch/${pw.id}/check`));
    const items = await data<PriceWatchDto[]>(await h.request('GET', '/api/price-watch'));
    expect(items[0]!.lastPriceMinor).toBe(120000);
    expect(items[0]!.lastResult).not.toBe('ok');
  });
});

describe('대화·내보내기·삭제', () => {
  it('대화로 넣고 조회한다(규칙 경로, AI 없음)', async () => {
    const h = await setup();
    const a = answerText(await h.chat('이 문자 내용 저장해 줘: [예시보험] 자동차 보험이 2027년 1월 10일 만기입니다. 갱신 안내'));
    expect(a).toContain('Inbox');
    const list = await data<InboxItemDto[]>(await h.request('GET', '/api/inbox'));
    expect(list).toHaveLength(1);
    expect(list[0]!.title).not.toContain('저장해');
    expect(list[0]!.kind).toBe('insurance');
    await answerText(await h.chat('이 문자 내용 저장해 줘: [테스트몰] 주문하신 상품은 12월 22일까지 반품 가능합니다.'));
    const ret = (await data<InboxItemDto[]>(await h.request('GET', '/api/inbox'))).find((i) => i.title.includes('테스트몰'))!;
    expect(ret.kind).toBe('purchase');
    expect(ret.title).toBe('테스트몰 구매');
    expect(ret.fields.find((f) => f.key === 'returnDeadline')?.value).toBe('2026-12-22');
    await data(await h.request('POST', `/api/inbox/${list[0]!.id}/convert`, { target: 'life', lifeKind: 'insurance' }));
    expect(answerText(await h.chat('보험 정리해 줘'))).toContain('보험');
    expect(answerText(await h.chat('메일에서 예약 정보 찾아줘'))).toContain('Gmail');
  });

  it('내보내기는 복호화된 JSON, 전체 삭제는 확인 문구가 있어야 한다', async () => {
    const h = await setup();
    await addText(h, '[예시몰] 주문하신 상품은 12월 22일까지 반품 가능합니다.');
    const ex = await data<{ inbox: unknown[] }>(await h.request('GET', '/api/life/export'));
    expect(ex.inbox).toHaveLength(1);
    expect((await h.request('POST', '/api/life/delete', { scope: 'all', confirm: '네' })).status).toBe(400);
    await data(await h.request('POST', '/api/life/delete', { scope: 'all', confirm: '생활 정보 전체 삭제' }));
    expect(await data<InboxItemDto[]>(await h.request('GET', '/api/inbox'))).toHaveLength(0);
  });

  it('메일 상태는 Gmail 꺼짐을 알린다', async () => {
    const h = await setup();
    expect(await data<{ gmailAvailable: boolean }>(await h.request('GET', '/api/mail/status'))).toMatchObject({ gmailAvailable: false });
  });
});

void json;
