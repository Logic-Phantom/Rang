// R45-01 Inbox 다중 등록·반품 처리 + E01·E02
import { describe, expect, it } from 'vitest';
import { createHarness } from '../helpers/harness';
import { connectCalendar, fakeGcal, GCAL_ENV } from '../helpers/fakeGcal';

const NOW = new Date('2026-12-18T01:00:00Z');
const RECEIPT = '[쿠팡] 주문 완료\n상품: 무선 이어폰 X1\n결제 금액 89,000원\n주문일 2026-12-10\n반품 기한 2026-12-24\n보증 기간 2027-12-10까지\nhttps://shop.example.com/p/99';
type Item = { target: string; status: string; message: string; needsApproval?: boolean; problem?: string | null; willRun?: boolean };
const data = async <T>(r: Response | Promise<Response>) => {
  const res = await r;
  const j = (await res.json()) as { data: T; error?: { message: string } };
  if (!res.ok) throw new Error(`${res.status} ${j.error?.message}`);
  return j.data;
};

async function setup() {
  const g = fakeGcal([]);
  const h = await createHarness({ now: NOW, fetch: g.fn, env: GCAL_ENV });
  await h.login();
  await connectCalendar(h);
  const { item, duplicateOf } = await data<{ item: { id: string; kind: string }; duplicateOf: string | null }>(h.request('POST', '/api/inbox', { type: 'text', text: RECEIPT }));
  return { h, g, id: item.id, duplicateOf };
}
const ALL = [{ target: 'life', lifeKind: 'purchase' }, { target: 'reminder' }, { target: 'price' }, { target: 'calendar' }];

describe('R45-01 다중 등록', () => {
  it('미리보기: 선택별 결과·필요한 승인, 실행: 내부 저장 + 캘린더는 카드만', async () => {
    const { h, g, id } = await setup();
    const plan = await data<Item[]>(h.request('POST', `/api/inbox/${id}/multi/preview`, { selections: ALL }));
    expect(plan.map((p) => [p.target, p.willRun, p.needsApproval, p.problem])).toEqual([
      ['life', true, false, null],
      ['reminder', true, false, null],
      ['price', true, false, null],
      ['calendar', false, true, '지난 날짜라 일정으로 만들지 않아요. 날짜를 고쳐 주세요.'],
    ]);
    const r = await data<{ items: Item[]; complete: boolean }>(h.request('POST', `/api/inbox/${id}/multi`, { selections: ALL.slice(0, 3) }));
    expect(r.items.map((x) => x.status)).toEqual(['done', 'done', 'done']);
    expect(h.db.count('life_records', '1=1')).toBe(1);
    expect(h.db.count('price_watch_items', '1=1')).toBe(1);
    // 알림은 지난 주문일이 아니라 다가오는 반품 기한(12/24 09:00 KST)
    expect(h.db.get<{ due_at: string }>(`SELECT due_at FROM tasks WHERE tool = 'reminder'`).due_at).toBe('2026-12-24T00:00:00.000Z');
    expect(g.state.posts).toBe(0);
  });

  it('같은 선택을 다시 눌러도 중복 0, 실패한 것만 이어서', async () => {
    const { h, id } = await setup();
    // 반품 기한을 지난 날로 고쳐 알림만 실패시킨다
    const pastFields = [{ key: 'dueDate', value: '2026-12-01', confidence: 'verified', source: 'user', evidence: null }];
    const first = await data<{ items: Item[] }>(h.request('POST', `/api/inbox/${id}/multi`, { selections: [ALL[0], { target: 'reminder', fields: pastFields }, ALL[2]] }));
    expect(first.items.map((x) => x.status)).toEqual(['done', 'failed', 'done']);
    const again = await data<{ items: Item[]; complete: boolean }>(h.request('POST', `/api/inbox/${id}/multi`, { selections: ALL.slice(0, 3) }));
    expect(again.items.map((x) => x.status)).toEqual(['done', 'done', 'done']);
    expect(again.complete).toBe(true);
    expect(h.db.count('life_records', '1=1')).toBe(1);
    expect(h.db.count('price_watch_items', '1=1')).toBe(1);
    expect(h.db.count('tasks', "tool = 'reminder'")).toBe(1);
    expect(h.db.count('inbox_links', '1=1')).toBe(3);
  });

  it('운영 시험: 오늘 산 물건을 한 줄로 넣어도 이름·알림 날짜가 맞고, 실패한 것이 있으면 목록에 남는다', async () => {
    const { h } = await setup();
    const { item } = await data<{ item: { id: string; title: string } }>(h.request('POST', '/api/inbox', { type: 'text', text: '[가게] 주문 완료 상품: 시험 물건 / 결제 금액 1,000원 / 구매일 2026-12-18 / 반품 기한 2026-12-23' }));
    const status = () => h.db.get<{ status: string }>(`SELECT status FROM inbox_items WHERE id = '${item.id}'`).status;
    const name = () => data<{ name: string }[]>(h.request('GET', '/api/life/records')).then((x) => x.map((r) => r.name));
    const before = status();
    const bad = [{ key: 'dueDate', value: '2026-12-01', confidence: 'verified', source: 'user', evidence: null }];
    await h.request('POST', `/api/inbox/${item.id}/multi`, { selections: [{ target: 'life', lifeKind: 'purchase' }, { target: 'reminder', fields: bad }] });
    expect(status()).toBe(before);
    expect(await name()).toEqual(['시험 물건']);
    const r = await data<{ items: Item[]; complete: boolean }>(h.request('POST', `/api/inbox/${item.id}/multi`, { selections: [{ target: 'life', lifeKind: 'purchase' }, { target: 'reminder' }] }));
    expect(r.complete).toBe(true);
    expect(status()).toBe('linked');
    expect(await name()).toEqual(['시험 물건']);
    expect(h.db.get<{ due_at: string }>(`SELECT due_at FROM tasks WHERE tool = 'reminder'`).due_at).toBe('2026-12-23T00:00:00.000Z');
  });

  it('E02: 같은 영수증을 다시 넣으면 중복 후보, 캘린더 카드 거절 → 쓰기 0·내부 기록 유지', async () => {
    const { h, g, id } = await setup();
    const dup = await data<{ duplicateOf: string | null }>(h.request('POST', '/api/inbox', { type: 'text', text: RECEIPT }));
    expect(dup.duplicateOf).toBe(id);
    const withDate = [{ key: 'date', value: '2026-12-24', confidence: 'verified', source: 'user', evidence: null }, { key: 'title', value: '이어폰 반품 접수', confidence: 'verified', source: 'user', evidence: null }];
    const r = await data<{ items: Item[] }>(h.request('POST', `/api/inbox/${id}/multi`, { selections: [ALL[0], { target: 'calendar', fields: withDate }] }));
    expect(r.items.map((x) => x.status)).toEqual(['done', 'awaiting_approval']);
    const card = h.db.get<{ id: string }>(`SELECT id FROM tasks WHERE status = 'awaiting_approval'`);
    expect((await h.request('POST', `/api/tasks/${card.id}/reject`)).status).toBe(200);
    const links = await data<{ target: string; status: string }[]>(h.request('GET', `/api/inbox/${id}/links`));
    expect(links.find((l) => l.target === 'calendar')!.status).toBe('rejected');
    expect(g.state.posts).toBe(0);
    expect(h.db.count('life_records', '1=1')).toBe(1);
  });
});

describe('R45-01 반품 처리(E01 일부)', () => {
  it('이 원본에서 만든 알림만 정리, 수동 알림은 그대로, 보증 유지·가격 감시 멈춤', async () => {
    const { h, id } = await setup();
    await data(h.request('POST', `/api/inbox/${id}/multi`, { selections: ALL.slice(0, 3) }));
    await h.chat('12월 24일 3시에 이어폰 반품 박스 챙기라고 알려줘');
    expect(h.db.count('tasks', "tool = 'reminder' AND status = 'planned'")).toBe(2);
    const rec = h.db.get<{ id: string }>(`SELECT id FROM life_records`);
    const plan = await data<{ reminders: unknown[]; ask: { warranty: boolean; priceWatchId: string | null }; hasReturnDate: boolean }>(h.request('GET', `/api/life/records/${rec.id}/return`));
    expect(plan.reminders).toHaveLength(1);
    expect(plan.ask.warranty).toBe(true);
    expect(plan.ask.priceWatchId).not.toBeNull();
    const r = await data<{ remindersCancelled: number; recordEnded: boolean; priceWatchPaused: boolean }>(h.request('POST', `/api/life/records/${rec.id}/return`, { keepWarranty: true, keepPriceWatch: false }));
    expect(r).toMatchObject({ remindersCancelled: 1, recordEnded: false, priceWatchPaused: true });
    expect(h.db.count('tasks', "tool = 'reminder' AND status = 'planned'")).toBe(1); // 수동 알림은 남음
    const after = (await data<{ dates: Record<string, string>; status: string }[]>(h.request('GET', '/api/life/records')))[0]!;
    expect(after.dates.returnDeadline).toBeUndefined();
    expect(after.dates.warrantyEndDate).toBe('2027-12-10');
    expect(after.status).toBe('active');
  });
});

describe('R45-01 사진 글자(기기 OCR 결과)', () => {
  it('글자만 오면 서버 AI·외부 호출 없이 추출, 값은 모두 확인 필요', async () => {
    const h = await createHarness({ now: NOW });
    await h.login();
    const before = h.fetchCalls.length;
    const { item } = await data<{ item: { kind: string; fields: { key: string; value: unknown; confidence: string }[]; error: string | null } }>(
      h.request('POST', '/api/inbox', { type: 'image', text: RECEIPT, fileHash: 'a'.repeat(64), fileName: 'receipt.jpg' }),
    );
    expect(h.fetchCalls.length).toBe(before);
    expect(item.kind).toBe('purchase');
    expect(item.fields.find((f) => f.key === 'returnDeadline')).toMatchObject({ value: '2026-12-24', confidence: 'needs_confirmation' });
    expect(item.fields.every((f) => f.confidence !== 'verified')).toBe(true);
    expect(item.error).toBeNull();
  });
});
