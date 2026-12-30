// R50-01 규칙·정렬·빈 시간(순수 함수)
import { describe, expect, it } from 'vitest';
import { freeSlots, slotsAtLeast } from '../../worker/src/plan/slots';
import { RULES, type Sources } from '../../worker/src/insight/rules';
import { rankCands } from '../../worker/src/insight/engine';
import { INSIGHT_RULES } from '../../shared/insight';
import type { CalEvent } from '../../worker/src/connectors/gcal';
import type { BriefSnapshot } from '../../worker/src/connectors/morningbrief';
import type { PriceWatchDto, LifeRecordDto } from '../../shared/life';

const NOW = new Date('2026-12-18T01:00:00Z'); // 금 10:00 KST
const e = (id: string, s: string, en: string, extra: Partial<CalEvent> = {}): CalEvent => ({ id, etag: `"${id}"`, title: id, start: new Date(s).toISOString(), end: new Date(en).toISOString(), allDay: false, recurring: false, location: null, href: null, ...extra });
const brief = (svc: Partial<BriefSnapshot['services']>): BriefSnapshot => ({ available: true, reason: null, generatedAt: NOW.toISOString(), services: svc });
const jarvis = (fresh: boolean, rain: number, headline = '흐림') => ({ key: 'jarvis' as const, name: '자비스', state: 'ok' as const, fresh, fetchedAt: '2026-12-17T22:00:00Z', report: null, digest: { schema: 'digest.v1', service: 'jarvis', date: '2026-12-18', generated_at: '', status: 'OK', headline, lines: [], metrics: [{ label: '강수확률', value: rain, unit: '%', tone: 'neutral' }] } }) as never;
function src(p: Partial<Sources> = {}): Sources {
  return {
    now: NOW,
    prepMinutes: null,
    events: async () => ({ ok: true, events: [], note: null }),
    brief: async () => brief({}),
    life: async () => [],
    dates: async () => [],
    openTasks: async () => [],
    prices: async () => [],
    failedRuns: async () => [],
    goals: async () => [],
    ...p,
  };
}
const price = (p: Partial<PriceWatchDto>): PriceWatchDto => ({ id: 'p1', status: 'active', name: '이어폰', url: 'https://x.test/p', domain: 'x.test', currency: 'KRW', targetMinor: 100000, lastPriceMinor: 95000, lastShipMinor: 3000, lastInStock: true, lastOkAt: NOW.toISOString(), lastTryAt: null, lastResult: null, stale: false, targetReached: true, checkHours: 24, history: [], ...p }) as PriceWatchDto;

describe('R50-01 빈 시간', () => {
  it('고정 일정과 앞뒤 완충을 빼고, 날짜·월말·윤년을 넘긴다', () => {
    const from = new Date('2028-02-28T04:00:00Z'); // 2028-02-28 13:00 KST(윤년)
    const to = new Date('2028-03-01T15:00:00Z');
    const s = freeSlots([{ start: '2028-02-28T05:00:00Z', end: '2028-02-28T06:00:00Z', afterMin: 30 }], from, to, { dayStartH: 13, dayEndH: 18 });
    expect(s.map((x) => [x.start.toISOString(), x.end.toISOString()])).toEqual([
      ['2028-02-28T04:00:00.000Z', '2028-02-28T05:00:00.000Z'],
      ['2028-02-28T06:30:00.000Z', '2028-02-28T09:00:00.000Z'],
      ['2028-02-29T04:00:00.000Z', '2028-02-29T09:00:00.000Z'],
      ['2028-03-01T04:00:00.000Z', '2028-03-01T09:00:00.000Z'],
    ]);
    expect(slotsAtLeast(s, 180)[0]!.start.toISOString()).toBe('2028-02-29T04:00:00.000Z');
    // 종일 일정은 기본적으로 시간을 막지 않는다
    expect(freeSlots([{ start: '2028-02-27T15:00:00Z', end: '2028-02-28T15:00:00Z', allDay: true }], from, new Date('2028-02-28T09:00:00Z'), { dayStartH: 13, dayEndH: 18 })).toHaveLength(1);
  });
});

describe('R50-01 규칙', () => {
  it('일정 겹침은 확정, 준비시간은 내가 정한 값이 있을 때만', async () => {
    const evs = [e('회의', '2026-12-18T05:00:00Z', '2026-12-18T06:00:00Z'), e('병원', '2026-12-18T06:10:00Z', '2026-12-18T07:00:00Z'), e('식사', '2026-12-18T06:50:00Z', '2026-12-18T08:00:00Z')];
    const none = await RULES.schedule_conflict(src({ events: async () => ({ ok: true, events: evs, note: null }) }));
    expect(none.map((c) => c.title)).toEqual(['“병원”과 “식사” 시간이 겹쳐요']);
    expect(none[0]!.impact).toBe('high');
    const prep = await RULES.schedule_conflict(src({ prepMinutes: 30, events: async () => ({ ok: true, events: evs, note: null }) }));
    expect(prep.map((c) => c.finding)).toEqual(['설정한 준비 시간 30분보다 20분 모자람', '10분 겹침']);
  });
  it('날씨: 오늘 브리핑이 아니면 경고를 만들지 않는다', async () => {
    const evs = [e('외근', '2026-12-18T05:00:00Z', '2026-12-18T06:00:00Z', { location: '강남' })];
    const base = { events: async () => ({ ok: true, events: evs, note: null }) };
    expect(await RULES.weather_outing(src({ ...base, brief: async () => brief({ jarvis: jarvis(true, 70) }) }))).toHaveLength(1);
    expect(await RULES.weather_outing(src({ ...base, brief: async () => brief({ jarvis: jarvis(false, 70) }) }))).toHaveLength(0);
    expect(await RULES.weather_outing(src({ ...base, brief: async () => brief({ jarvis: jarvis(true, 20) }) }))).toHaveLength(0);
    expect(await RULES.weather_outing(src({ ...base, brief: async () => brief({ jarvis: jarvis(true, 0, '-5°~3° ☀️ 우산 필요 없음') }) }))).toHaveLength(0);
    expect(await RULES.weather_outing(src({ ...base, brief: async () => brief({ jarvis: jarvis(true, 60, '-3°~2° ☂️ 우산 챙기기') }) }))).toHaveLength(1);
  });
  it('배송비 포함 목표가: 배송비 모르면 확정하지 않고, 넘거나 오래되거나 품절이면 없음', async () => {
    const run = (p: Partial<PriceWatchDto>) => RULES.price_total(src({ prices: async () => [price(p)] }));
    expect((await run({}))[0]).toMatchObject({ impact: 'medium', uncertainty: null });
    expect((await run({ lastShipMinor: null }))[0]).toMatchObject({ impact: 'low' });
    expect((await run({ lastShipMinor: null }))[0]!.uncertainty).toContain('배송비');
    expect(await run({ lastShipMinor: 6000 })).toHaveLength(0);
    expect(await run({ stale: true })).toHaveLength(0);
    expect(await run({ lastInStock: false })).toHaveLength(0);
  });
  it('구독 갱신과 고정비 중복: 브리핑 금액은 더하지 않는다고 말한다', async () => {
    const rec = { id: 'l1', kind: 'subscription', status: 'active', name: 'ChatGPT', amountMinor: 2000, currency: 'USD', nextDueDate: '2026-12-19', fixedcostRef: null, dates: {}, updatedAt: NOW.toISOString() } as unknown as LifeRecordDto;
    const fc = { key: 'fixedcost', name: '고정비', state: 'ok', fresh: true, fetchedAt: NOW.toISOString(), report: null, digest: { headline: '', lines: ['⏰ 내일 ChatGPT USD 20.00 결제(예상)'], metrics: [] } } as never;
    const r = await RULES.subscription_dup(src({ life: async () => [rec], brief: async () => brief({ fixedcost: fc }) }));
    expect(r).toHaveLength(1);
    expect(r[0]!.finding).toContain('한 번 셉니다');
    expect(r[0]!.facts[0]).toContain('USD 20.00');
  });
  it('자동화 실패와 오래된 브리핑은 같은 서비스일 때만', async () => {
    const chip = { key: 'chiply', name: '칩플리', state: 'stale', fresh: false, fetchedAt: '2026-12-16T22:00:00Z', report: null, digest: null } as never;
    const fails = [{ id: 'x', key: 'chiply', name: '칩플리 daily', at: NOW.toISOString() }];
    expect(await RULES.automation_stale_brief(src({ failedRuns: async () => fails, brief: async () => brief({ chiply: chip }) }))).toHaveLength(1);
    expect(await RULES.automation_stale_brief(src({ failedRuns: async () => [{ ...fails[0]!, key: 'jarvis', name: '자비스' }], brief: async () => brief({ chiply: chip }) }))).toHaveLength(0);
  });
  it('목표 정체 + 2시간 빈 시간, 기념일 준비 미완료, 반품 기한(캘린더 없으면 확정 아님)', async () => {
    const goal = { id: 'g1', title: '블로그', status: 'active', progress: { done: 1, total: 4, percent: 25 }, nextAction: '초안', createdAt: '2026-11-01T00:00:00Z', lastProgressAt: '2026-12-01T00:00:00Z', targetDate: null } as never;
    expect((await RULES.goal_free_time(src({ goals: async () => [goal] })))[0]!.title).toContain('17일째');
    const ann = await RULES.anniversary_tasks(src({ dates: async () => [{ id: 'd1', label: '생일', personName: '엄마', nextDate: '2026-12-22', daysLeft: 4, kind: 'birthday' }], openTasks: async () => [{ id: 't1', title: '엄마 선물 고르기', status: 'planned', updatedAt: NOW.toISOString(), dueAt: null }] }));
    expect(ann[0]!.title).toContain('준비 1개 미완료');
    const rec = { id: 'l2', kind: 'purchase', status: 'active', name: '운동화', dates: { returnDeadline: '2026-12-19' }, updatedAt: NOW.toISOString() } as unknown as LifeRecordDto;
    const noCal = await RULES.return_window(src({ life: async () => [rec], events: async () => ({ ok: false, events: [], note: '미연결' }) }));
    expect(noCal[0]).toMatchObject({ impact: 'high' });
    expect(noCal[0]!.uncertainty).toContain('캘린더');
  });
  it('정렬: 임박한 기한 → 피해 가능성 → 사용자 우선순위 → 시각', () => {
    const c = (ruleId: (typeof INSIGHT_RULES)[number], impact: 'high' | 'low', deadline: string | null) => ({ ruleId, target: ruleId, title: ruleId, facts: [], finding: '', evidence: [], impact, deadline, uncertainty: null, action: null, release: '' });
    const r = rankCands([c('goal_free_time', 'low', null), c('price_total', 'low', '2026-12-18T05:00:00Z'), c('return_window', 'high', '2026-12-20T00:00:00Z'), c('weather_outing', 'low', '2026-12-18T04:00:00Z')], NOW, ['price_total', ...INSIGHT_RULES.filter((x) => x !== 'price_total')]);
    expect(r.map((x) => x.ruleId)).toEqual(['price_total', 'weather_outing', 'return_window', 'goal_free_time']);
  });
});
