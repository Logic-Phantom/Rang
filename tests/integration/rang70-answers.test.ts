// D-85: HQ 가 모르는 것은 모른다고 말하고, 말한 날짜의 일정을 보여 준다.
import { describe, expect, it } from 'vitest';
import { answerText, createHarness, json } from '../helpers/harness';
import { connectCalendar, fakeGcal, GCAL_ENV, type FakeEvent } from '../helpers/fakeGcal';
import { rangeOf } from '../../worker/src/agent/tools/calendar';

const NOW = new Date('2026-12-18T01:00:00Z'); // 금 10:00 KST
const kst = (d: Date) => new Date(d.getTime() + 9 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');

describe('HQ 답변', () => {
  const snapshot = (over: Record<string, unknown> = {}) => ({ generatedAt: NOW.toISOString(), projects: [{ id: 1, name: '쇼츠 공장', status: 'NORMAL', href: 'https://hq/1' }, { id: 2, name: '릴스 공장', status: 'NORMAL', href: 'https://hq/2' }], openIncidents: [], recentPublications: [], expiringTokens: [], ...over });
  const open = async (data: unknown) => {
    const h = await createHarness({ now: NOW, env: { RANG_LINK_SECRET: 's'.repeat(32), HQ: { fetch: async () => json({ ok: true, data }) } } as never });
    await h.login();
    return h;
  };

  it('게시 기록이 없으면 올라갔다고도, 실패했다고도 하지 않는다', async () => {
    const h = await open(snapshot());
    const t = answerText(await h.chat('어제 쇼츠 잘 올라갔어?'));
    expect(t).toContain('확인하지 못했어요');
    expect(t).not.toMatch(/게시 완료|게시 실패/);
    // 게시를 묻지 않으면 군말을 붙이지 않는다
    const plain = answerText(await h.chat('HQ 상태 알려줘'));
    expect(plain).toContain('프로젝트 2개 모두 정상');
    expect(plain).toContain('HQ 기준 12월 18일(금) 오전 10시');
    expect(plain).not.toContain('게시');
  });

  it('게시 기록이 있으면 그 상태를 그대로 말한다', async () => {
    const h = await open(snapshot({ recentPublications: [{ id: 1, channel: '유튜브 쇼츠', title: 'x', status: 'published', at: NOW.toISOString(), href: null }] }));
    const t = answerText(await h.chat('어제 쇼츠 잘 올라갔어?'));
    expect(t).toContain('유튜브 쇼츠 게시 완료');
    expect(t).not.toContain('확인하지 못했어요');
  });

  it('문제 있는 프로젝트는 이름으로 말하고, 지난 실패 기록은 모른다고 한다', async () => {
    const h = await open(snapshot({ projects: [{ id: 1, name: '쇼츠 공장', status: 'NORMAL', href: null }, { id: 2, name: '릴스 공장', status: 'FAILED', href: null }, { id: 3, name: '블로그 공장', status: 'DELAYED', href: null }] }));
    const t = answerText(await h.chat('지금 문제 있는 자동화 뭐야?'));
    expect(t).toContain('릴스 공장(실패)');
    expect(t).toContain('블로그 공장(주의)');
    expect(t).not.toContain('쇼츠 공장');
    // 이름을 말하면 그 프로젝트만 답한다. "돌리지 말고 상태만"도 조회다
    const one = await open(snapshot({ projects: [{ id: 1, name: '칩플리 (증시)', status: 'NORMAL', href: null }, { id: 2, name: '릴스 공장', status: 'FAILED', href: null }] }));
    const c = answerText(await one.chat('칩플리 다시 돌리지 말고 상태만 알려줘'));
    expect(c).toContain('칩플리 (증시): 정상');
    expect(c).not.toContain('릴스');
    expect(answerText(await h.chat('어제 실패한 자동화 있어?'))).toContain('지난 실패 기록은 HQ에서 확인해 주세요');
  });
});

describe('날짜 범위', () => {
  it.each([
    ['어제 일정', '2026-12-17 00:00', '2026-12-18 00:00'],
    ['지난주 일정', '2026-12-07 00:00', '2026-12-14 00:00'],
    ['지난주 금요일 일정', '2026-12-11 00:00', '2026-12-12 00:00'],
    ['지난 월요일 일정', '2026-12-14 00:00', '2026-12-15 00:00'],
    ['금요일 일정', '2026-12-18 00:00', '2026-12-19 00:00'],
    ['25일 일정', '2026-12-25 00:00', '2026-12-26 00:00'],
    ['다음 주 월요일 일정', '2026-12-21 00:00', '2026-12-22 00:00'],
    ['다음 주 일정', '2026-12-21 00:00', '2026-12-28 00:00'],
    ['다다음 주 일정', '2026-12-28 00:00', '2027-01-04 00:00'],
    ['주말 일정', '2026-12-19 00:00', '2026-12-21 00:00'],
    ['다음 달 일정', '2027-01-01 00:00', '2027-02-01 00:00'],
    ['오늘 일정', '2026-12-18 00:00', '2026-12-19 00:00'],
  ])('%s → %s ~ %s', (text, from, to) => {
    const r = rangeOf(text, NOW);
    expect([kst(r.from), kst(r.to), !!r.unclear]).toEqual([from, to, false]);
  });

  it('일요일의 “주말”은 오늘까지, 없는 날짜는 오늘로 바꾸지 않는다', () => {
    const sun = new Date('2026-12-20T03:00:00Z');
    expect([kst(rangeOf('주말', sun).from), kst(rangeOf('주말', sun).to)]).toEqual(['2026-12-20 00:00', '2026-12-21 00:00']);
    expect(kst(rangeOf('다음 주', sun).from)).toBe('2026-12-21 00:00');
    expect(rangeOf('2월 30일 일정', NOW).unclear).toBe(true);
  });

  it('빈 시간: 지난 시간과 짧은 틈은 빼고, 종일 일정은 따로 말한다', async () => {
    const e = (id: string, summary: string, s: string, t: string): FakeEvent => ({ id, etag: '"1"', summary, start: { dateTime: `${s}:00+09:00` }, end: { dateTime: `${t}:00+09:00` } });
    const g = fakeGcal([e('a', '회의', '2026-12-18T11:00', '2026-12-18T12:00'), e('b', '통화', '2026-12-18T12:15', '2026-12-18T20:45'), { id: 'c', etag: '"1"', summary: '연차', start: { date: '2026-12-18' }, end: { date: '2026-12-19' } }]);
    const h = await createHarness({ now: NOW, fetch: g.fn, env: GCAL_ENV });
    await h.login();
    await connectCalendar(h);
    const t = answerText(await h.chat('오늘 빈 시간 알려줘'));
    expect(t).toContain('12/18(금) 10:00~11:00');
    expect(t).not.toMatch(/09:00~|12:00~12:15|20:45~/);
    expect(t).toContain('종일 일정은 빼고 계산했어요: 연차');
  });
});
