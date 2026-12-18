// R50-01 상황 판단 엔진(통합)
import { describe, expect, it } from 'vitest';
import { createHarness } from '../helpers/harness';
import { connectCalendar, fakeGcal, GCAL_ENV } from '../helpers/fakeGcal';
import { createPrice } from '../../worker/src/life/store';
import type { InsightListDto, InsightDto } from '../../shared/insight';
import { answerText } from '../helpers/harness';

const NOW = new Date('2026-12-18T01:00:00Z'); // 금 10:00 KST
type R = InsightListDto & { read: string[]; created: number; updated: number; released: number };
const data = async <T>(r: Response | Promise<Response>) => ((await (await r).json()) as { data: T }).data;

async function setup() {
  const g = fakeGcal([
    { id: 'a', etag: '"1"', summary: '병원', start: { dateTime: '2026-12-18T15:00:00+09:00' }, end: { dateTime: '2026-12-18T16:00:00+09:00' } },
    { id: 'b', etag: '"1"', summary: '친구 저녁', start: { dateTime: '2026-12-18T15:30:00+09:00' }, end: { dateTime: '2026-12-18T17:00:00+09:00' } },
  ]);
  const h = await createHarness({ now: NOW, fetch: g.fn, env: GCAL_ENV });
  await h.login();
  await connectCalendar(h);
  const p = await createPrice(h.env, NOW, { url: 'https://shop.test/earbuds', name: '이어폰', targetMinor: 100000, sourceType: 'manual' });
  h.db.raw.prepare(`UPDATE price_watch_items SET last_price_minor = 95000, last_ship_minor = NULL, last_in_stock = 1, last_ok_at = ? WHERE id = ?`).run(NOW.toISOString(), p.id);
  return { h, g, priceId: p.id };
}

describe('R50-01 상황 판단', () => {
  it('필요한 원천만 읽고, 확정/추정을 나눠 정렬해 상위 3개로 보여 준다', async () => {
    const { h } = await setup();
    const only = await data<R>(h.request('GET', '/api/insights?rules=price_total'));
    expect(only.read).toEqual(['price']); // 가격 규칙만 → 캘린더·브리핑은 읽지 않음
    expect(only.top[0]!.uncertainty).toContain('배송비');
    const all = await data<R>(h.request('GET', '/api/insights'));
    expect(all.top[0]!.ruleId).toBe('schedule_conflict'); // 오늘 겹침(확정·피해 큼)이 먼저
    expect(all.top[0]!.evidence.map((e) => e.id).sort()).toEqual(['a', 'b']);
    const why = await data<{ why: string }>(h.request('GET', `/api/insights/${all.top[0]!.id}`));
    expect(why.why).toMatch(/근거: .*병원/);
    expect(why.why).toContain('사라지는 조건');
  });

  it('근거가 바뀌면 같은 줄을 다시 계산하고, 조건이 풀리면 해제한다', async () => {
    const { h, g } = await setup();
    const first = await data<R>(h.request('GET', '/api/insights?rules=schedule_conflict'));
    const id = first.top[0]!.id;
    g.touch('b', { start: { dateTime: '2026-12-18T15:45:00+09:00' } });
    h.clock.now = new Date(NOW.getTime() + 3 * 60_000); // 캘린더 목록 캐시(2분) 뒤
    const second = await data<R>(h.request('GET', '/api/insights?rules=schedule_conflict'));
    expect(second.updated).toBe(1);
    expect(second.top[0]!.id).toBe(id);
    expect(second.top[0]!.finding).toBe('15분 겹침');
    g.touch('b', { start: { dateTime: '2026-12-18T16:30:00+09:00' } });
    h.clock.now = new Date(NOW.getTime() + 6 * 60_000);
    const third = await data<R>(h.request('GET', '/api/insights?rules=schedule_conflict'));
    expect(third.released).toBe(1);
    expect(third.top).toHaveLength(0);
  });

  it('거절한 조건은 30일 억제, 근거가 바뀌면 다시. 하루 최대 수와 규칙 끄기', async () => {
    const { h, priceId } = await setup();
    const r = await data<R>(h.request('GET', '/api/insights?rules=price_total'));
    await h.request('POST', `/api/insights/${r.top[0]!.id}/dismiss`);
    expect((await data<R>(h.request('GET', '/api/insights?rules=price_total'))).top).toHaveLength(0);
    h.clock.now = new Date(NOW.getTime() + 29 * 86400_000);
    h.db.raw.prepare(`UPDATE price_watch_items SET last_ok_at = ? WHERE id = ?`).run(NOW.toISOString(), priceId);
    expect((await data<R>(h.request('GET', '/api/insights?rules=price_total'))).top).toHaveLength(0);
    // 가격이 바뀜 = 새 조건
    h.db.raw.prepare(`UPDATE price_watch_items SET last_price_minor = 90000, last_ok_at = ? WHERE id = ?`).run(h.clock.now.toISOString(), priceId);
    expect((await data<R>(h.request('GET', '/api/insights?rules=price_total'))).top).toHaveLength(1);

    const { h: h2 } = await setup();
    await h2.request('PUT', '/api/insights/prefs', { maxPerDay: 1 });
    expect((await data<R>(h2.request('GET', '/api/insights'))).created).toBe(1);
    await h2.request('PUT', '/api/insights/prefs', { rules: { schedule_conflict: false } });
    const off = await data<R>(h2.request('GET', '/api/insights'));
    expect(off.notes.join()).toContain('일정·준비시간 충돌');
    expect((await h2.request('PUT', '/api/insights/prefs', { bogus: 1 })).status).toBe(400);
  });

  it('대화: “놓친 거 없어?” → 상위 3개, “첫 번째 제안 왜 나왔어?” → 근거. 수락은 승인이 아님', async () => {
    const { h, g } = await setup();
    const a = answerText(await h.chat('오늘 놓친 거 없어?'));
    expect(a).toContain('1. “병원”과 “친구 저녁” 시간이 겹쳐요');
    const w = answerText(await h.chat('첫 번째 제안 왜 나왔어?'));
    expect(answerText(await h.chat('오늘 뭐 챙겨야 해?'))).not.toContain('겹쳐요'); // 기존 아침 브리핑 그대로
    expect(w).toContain('규칙: 일정·준비시간 충돌');
    const list = await data<R>(h.request('GET', '/api/insights'));
    const acc = await data<InsightDto>(h.request('POST', `/api/insights/${list.top[0]!.id}/accept`));
    expect(acc.status).toBe('accepted');
    expect(g.state.patches).toBe(0);
    expect(h.db.count('tasks', "status = 'awaiting_approval'")).toBe(0);
  });

  it('롤백 플래그를 끄면 404·대화는 꺼짐 안내, 오늘 화면은 insights null', async () => {
    const { h } = await setup();
    await h.request('PUT', '/api/features/insight', { on: false });
    expect((await h.request('GET', '/api/insights')).status).toBe(404);
    expect(answerText(await h.chat('겹치는 일정 있어?'))).toContain('꺼져 있어요');
    expect((await data<{ insights: unknown }>(h.request('GET', '/api/today'))).insights).toBeNull();
  });

  it('날씨: 내일을 물으면 오늘 값으로 답하지 않는다', async () => {
    const h = await createHarness({ now: NOW, env: { APP_MODE: 'demo' } });
    await h.login();
    const t = answerText(await h.chat('내일 날씨 어때?'));
    expect(t).toContain('내일 예보는 아직 받아 오지 않아요');
  });
});
