// 랭 4.1 R41-02 데이터 최신성·가격 조회 순환(순수 함수 + D1)
import { describe, expect, it } from 'vitest';
import { canAssertNow, FRESH_POLICY, freshnessOf } from '../../shared/freshness';
import { estimateCheckDays, runPriceChecks } from '../../worker/src/life/price';
import { createHarness, json, mockFetch } from '../helpers/harness';

const NOW = new Date('2026-12-15T00:00:00Z'); // KST 12/15 09:00

describe('freshnessOf', () => {
  it('최신·지연·만료·확인 불가를 구분한다', () => {
    const p = FRESH_POLICY.hq!;
    expect(freshnessOf('HQ', new Date(NOW.getTime() - 10 * 60_000).toISOString(), NOW, p).state).toBe('fresh');
    expect(freshnessOf('HQ', new Date(NOW.getTime() - 2 * 3600_000).toISOString(), NOW, p).state).toBe('delayed');
    expect(freshnessOf('HQ', new Date(NOW.getTime() - 7 * 3600_000).toISOString(), NOW, p).state).toBe('expired');
    expect(freshnessOf('HQ', null, NOW, p).state).toBe('unknown');
    expect(freshnessOf('HQ', 'not a date', NOW, p).state).toBe('unknown');
  });
  it('최신일 때만 "지금 ~이다"라고 단정한다', () => {
    expect(canAssertNow({ state: 'fresh' })).toBe(true);
    for (const s of ['delayed', 'expired', 'unknown'] as const) expect(canAssertNow({ state: s })).toBe(false);
  });
});

describe('estimateCheckDays', () => {
  it('30개 상품, 하루 10회 → 오래 기다린 순서로 3일에 나눠 배정', () => {
    const items = Array.from({ length: 30 }, (_, i) => ({ id: `p${i}`, next_check_at: null, last_try_at: i < 10 ? null : new Date(NOW.getTime() - (40 - i) * 3600_000).toISOString(), created_at: `2026-12-01T00:00:${String(i).padStart(2, '0')}Z` }));
    const est = estimateCheckDays(items, 10, 0, NOW);
    const per = new Map<string, number>();
    for (const d of est.values()) per.set(d, (per.get(d) ?? 0) + 1);
    expect([...per.entries()].sort()).toEqual([
      ['2026-12-15', 10],
      ['2026-12-16', 10],
      ['2026-12-17', 10],
    ]);
    // 한 번도 시도 안 한 것(가장 오래 기다림)이 먼저
    expect(est.get('p0')).toBe('2026-12-15');
    expect(est.get('p29')).toBe('2026-12-17');
  });
  it('오늘 이미 시도한 상품은 내일부터, 오늘 쓴 횟수만큼 오늘 자리가 줄어든다', () => {
    const est = estimateCheckDays(
      [
        { id: 'a', next_check_at: null, last_try_at: new Date(NOW.getTime() - 3600_000).toISOString(), created_at: '2026-12-01' },
        { id: 'b', next_check_at: null, last_try_at: null, created_at: '2026-12-02' },
      ],
      10,
      10,
      NOW,
    );
    expect(est.get('a')).toBe('2026-12-16');
    expect(est.get('b')).toBe('2026-12-16');
  });
});

describe('runPriceChecks 순환(D1)', () => {
  it('30개 상품을 하루 10회 상한·상품당 하루 1회로 3일 안에 모두 확인', async () => {
    const page = (n: number) => `<html><head><script type="application/ld+json">{"@type":"Product","offers":{"@type":"Offer","price":"${n}","priceCurrency":"KRW"}}</script></head></html>`;
    const f = mockFetch((c) => (c.url.endsWith('/robots.txt') ? new Response('User-agent: *\nAllow: /', { status: 200 }) : new Response(page(10000), { status: 200, headers: { 'content-type': 'text/html' } })));
    const h = await createHarness({ now: NOW, fetch: f.fn, env: { RESEARCH_DAILY_FETCH_LIMIT: '1000' } });
    for (let i = 0; i < 30; i++)
      h.db.raw
        .prepare(`INSERT INTO price_watch_items (id, url, domain, source_type, payload_enc, created_at, updated_at) VALUES (?,?,?,?,?,?,?)`)
        .run(`p${String(i).padStart(2, '0')}`, `https://shop${i}.example.com/item`, `shop${i}.example.com`, 'manual', 'x', `2026-12-01T00:00:${String(i).padStart(2, '0')}Z`, NOW.toISOString());
    const name = async () => '상품';
    const checkedByDay: number[] = [];
    for (let day = 0; day < 3; day++) {
      let total = 0;
      // 하루에 여러 번 깨어나도(배치 5개씩) 상한 10을 넘지 않는다
      for (let wake = 0; wake < 4; wake++) {
        h.clock.now = new Date(NOW.getTime() + day * 86400_000 + wake * 3600_000);
        total += (await runPriceChecks(h.env, h.deps, name)).checked;
      }
      checkedByDay.push(total);
    }
    expect(checkedByDay).toEqual([10, 10, 10]);
    expect(h.db.count('price_watch_items', 'last_ok_at IS NOT NULL')).toBe(30);
    // 상품당 하루 1회: 같은 상품 페이지 요청이 하루 2번 이상 없었다
    const pages = f.calls.filter((c) => !c.url.endsWith('/robots.txt')).map((c) => c.url);
    expect(new Set(pages).size).toBe(30);
    expect(pages).toHaveLength(30);
    void json;
  });
});
