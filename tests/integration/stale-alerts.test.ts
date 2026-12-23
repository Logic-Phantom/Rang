// 날짜가 지난 알림이 계속 쌓이지 않게(2026-12-23: 저녁 정리 5건, 지난 결제 2건이 남아 있었다).
import { describe, expect, it } from 'vitest';
import { createHarness } from '../helpers/harness';
import { deliverAlerts } from '../../worker/src/alerts/deliver';
import { closeStaleAlerts, staleByDate } from '../../worker/src/alerts/store';

const NOW = new Date('2026-12-23T02:00:00Z'); // 11:00 KST
const OLD = '2026-12-18T12:00:00.000Z';
type H = Awaited<ReturnType<typeof createHarness>>;
const add = (h: H, id: string, cause: string, o: { status?: string; last?: string; delivered?: string; snooze?: string; started?: string } = {}) =>
  h.db.raw
    .prepare(`INSERT INTO alert_items (id, cause_key, kind, priority, title, source_refs, status, first_at, last_at, delivered_at, snooze_until, started_at) VALUES (?,?,'fixedcost','P2','t','[]',?,?,?,?,?,?)`)
    .run(id, cause, o.status ?? 'open', OLD, o.last ?? OLD, o.delivered ?? OLD, o.snooze ?? null, o.started ?? null);
const open = (h: H) => (h.db.raw.prepare(`SELECT id FROM alert_items WHERE status = 'open' ORDER BY id`).all() as { id: string }[]).map((r) => r.id);

describe('날짜가 지난 알림 닫기', () => {
  it('결제는 그날까지, 저녁 정리와 시장 변동은 다음 날까지 남긴다', () => {
    expect(staleByDate('chg:fixedcost:due:2026-12-22:x', OLD, NOW)).toBe(true);
    expect(staleByDate('chg:fixedcost:due:2026-12-23:x', OLD, NOW)).toBe(false);
    expect(staleByDate('evening:2026-12-21', OLD, NOW)).toBe(true);
    expect(staleByDate('evening:2026-12-22', OLD, NOW)).toBe(false);
    expect(staleByDate('chg:market:SOX:2026-12-21', OLD, NOW)).toBe(true);
    expect(staleByDate('chg:market:SOX:2026-12-22', OLD, NOW)).toBe(false);
    // 한국 날짜로 센다: 12/23 23:59 에는 남고 12/24 00:00 에 닫힌다
    expect(staleByDate('chg:fixedcost:due:2026-12-23:x', OLD, new Date('2026-12-23T14:59:00Z'))).toBe(false);
    expect(staleByDate('chg:fixedcost:due:2026-12-23:x', OLD, new Date('2026-12-23T15:00:00Z'))).toBe(true);
    for (const k of ['chg:fixedcost:new:x', 'claude:cj_1', 'svc:chiply', 'chg:cheongyak:new:x', 'life:x']) expect(staleByDate(k, OLD, NOW)).toBe(false);
  });

  it('쌓인 것만 닫고 이력을 남긴다. 진행 중·미룬 것·최근에 다시 본 것은 둔다', async () => {
    const h = await createHarness({ now: NOW });
    add(h, 'a', 'evening:2026-12-18');
    add(h, 'b', 'chg:fixedcost:due:2026-12-21:x');
    add(h, 'c', 'evening:2026-12-19', { started: OLD });
    add(h, 'd', 'chg:fixedcost:due:2026-12-20:x', { status: 'snoozed', snooze: '2026-12-24T00:00:00.000Z' });
    add(h, 'e', 'evening:2026-12-20', { last: '2026-12-23T01:00:00.000Z' });
    add(h, 'f', 'chg:fixedcost:new:x');
    add(h, 'g', 'claude:cj_1');
    expect(await closeStaleAlerts(h.env, NOW)).toBe(2);
    expect(open(h)).toEqual(['c', 'e', 'f', 'g']);
    expect(h.db.get(`SELECT status FROM alert_items WHERE id = 'd'`)).toMatchObject({ status: 'snoozed' });
    expect(h.db.get(`SELECT actor, to_state, note FROM alert_history WHERE alert_id = 'a'`)).toMatchObject({ actor: 'system', to_state: 'resolved', note: '날짜가 지남' });
    expect(await closeStaleAlerts(h.env, NOW)).toBe(0);
  });

  it('미뤘다가 다시 뜬 알림은 바로 닫히지 않고 그날은 보인다', async () => {
    const h = await createHarness({ now: NOW });
    add(h, 's', 'chg:fixedcost:due:2026-12-20:x', { status: 'snoozed', snooze: '2026-12-23T01:00:00.000Z' });
    await deliverAlerts(h.env, h.deps);
    h.clock.now = new Date(NOW.getTime() + 30 * 60_000);
    await deliverAlerts(h.env, h.deps);
    expect(open(h)).toEqual(['s']);
    h.clock.now = new Date('2026-12-24T02:00:00Z');
    await deliverAlerts(h.env, h.deps);
    expect(open(h)).toEqual([]);
  });
});
