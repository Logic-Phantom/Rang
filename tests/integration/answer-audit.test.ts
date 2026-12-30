// D-86: 답변을 실제 자료와 대조해 찾은 오류. 오늘 자료로 다른 날·다른 곳·다른 채널을 답하지 않고, 음성으로 한 일정 명령이 승인까지 이어진다.
import { describe, expect, it } from 'vitest';
import { DEMO_DIGESTS } from '../../worker/src/connectors/demoData';
import { bytesToBase64, encryptSecret } from '../../worker/src/security/crypto';
import { connectCalendar, fakeGcal, GCAL_ENV, type FakeEvent } from '../helpers/fakeGcal';
import { answerText, createHarness, json, mockFetch } from '../helpers/harness';

const NOW = new Date('2026-12-30T04:00:00Z'); // 수 13:00 KST

describe('날씨와 브리핑', () => {
  const open = async () => {
    const share = bytesToBase64(crypto.getRandomValues(new Uint8Array(32)));
    const at = '2026-12-30T07:00:00+09:00';
    const digest = (key: 'jarvis' | 'cheongyak' | 'fixedcost', over: Record<string, unknown> = {}) => ({ ...DEMO_DIGESTS[key], date: '2026-12-30', ...over });
    const services = [
      { key: 'jarvis', name: '자비스', state: 'ok', fetched_at: at, digest: digest('jarvis', { headline: '-3°~4° ☀️ 우산 필요 없음', lines: ['👕 두꺼운 패딩'], metrics: {} }), report: { location: '서울' } },
      { key: 'cheongyak', name: '청약', state: 'ok', fetched_at: at, digest: digest('cheongyak', { headline: '청약 접수중 1 · 예정 5', lines: ['가나 아파트 접수중 ~12/30 마감 D-day'] }), report: null },
    ];
    const payload = await encryptSecret({ current: share }, JSON.stringify({ schema: 'rang-export.v1', generated_at: at, services }), 'rang-export');
    const h = await createHarness({ now: NOW, fetch: mockFetch(() => new Response(payload)).fn, env: { RANG_READ_TOKEN: 't', RANG_SHARE_KEY: share } as never });
    await h.login();
    return h;
  };
  it('오늘·서울 예보로 다른 날이나 다른 곳을 답하지 않는다', async () => {
    const h = await open();
    expect(answerText(await h.chat('어제 날씨 어땠어?'))).toMatch(/^어제 날씨는 알 수 없어요/);
    expect(answerText(await h.chat('금요일 날씨 알려줘'))).toMatch(/^금요일 예보는 아직 받아 오지 않아요/);
    expect(answerText(await h.chat('이번 주 날씨 어때?'))).toMatch(/^이번 주 예보는 아직 받아 오지 않아요/);
    expect(answerText(await h.chat('부산 날씨 알려줘'))).toMatch(/^부산 날씨는 받아 오지 않아요/);
    // 오늘이 바로 그 요일이거나 브리핑의 지역이면 그대로 답한다
    for (const q of ['오늘 날씨 알려줘', '수요일 날씨 알려줘', '서울 날씨 알려줘']) {
      const t = answerText(await h.chat(q));
      expect(t).not.toMatch(/받아 오지 않아요|알 수 없어요/);
      expect(t.replace(/[\s.]/g, '')).not.toBe('');
    }
  });
  it('브리핑 줄에 그림 문자와 겹친 이름을 남기지 않는다', async () => {
    const t = answerText(await (await open()).chat('오늘 브리핑 알려줘'));
    expect(t).toContain('날씨: -3°~4° 우산 필요 없음');
    expect(t).toContain('청약: 접수중 1');
    expect(t).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});

describe('HQ 게시', () => {
  const pub = (id: number, channel: string, status: string, at: string) => ({ id, channel, title: 'x', status, at, href: null });
  const open = async (over: Record<string, unknown> = {}) => {
    const data = { generatedAt: NOW.toISOString(), projects: [{ id: 1, name: '조랭이 (TikTok)', status: 'NORMAL', href: null }, { id: 2, name: '새 공장', status: 'UNKNOWN', href: null }], openIncidents: [], recentPublications: [pub(1, 'TikTok', 'published', '2026-12-28T22:30:00Z'), pub(2, 'YouTube', 'failed', '2026-12-29T21:47:00Z')], expiringTokens: [], ...over };
    const h = await createHarness({ now: NOW, env: { RANG_LINK_SECRET: 's'.repeat(32), HQ: { fetch: async () => json({ ok: true, data }) } } as never });
    await h.login();
    return h;
  };
  it('어제 올린 것을 오늘 올렸다고 하지 않고, 물은 채널만 날짜와 함께 말한다', async () => {
    const h = await open();
    const today = answerText(await h.chat('오늘 틱톡 게시됐어?'));
    expect(today).toContain('오늘 올린 틱톡 기록은 HQ에 보이지 않아요');
    expect(today).toContain('최근 게시: 틱톡 게시 완료(12/29 07:30)');
    expect(today).not.toContain('유튜브');
    expect(answerText(await h.chat('어제 틱톡 게시됐어?'))).toContain('어제 게시: 틱톡 게시 완료(12/29 07:30)');
    const shorts = answerText(await h.chat('쇼츠 올라갔어?'));
    expect(shorts).toContain('유튜브 게시 실패(12/30 06:47)');
    expect(shorts).not.toMatch(/failed|틱톡 게시/);
  });
  it('모르는 상태는 확인 불가, 토큰은 HQ가 알려 준 만큼만 말한다', async () => {
    const h = await open();
    expect(answerText(await h.chat('HQ 상태 알려줘'))).toContain('새 공장(확인 불가)');
    expect(answerText(await h.chat('토큰 만료되는 거 있어?'))).toContain('만료 임박이라고 알려 준 토큰은 없어요');
    const soon = await open({ expiringTokens: [{ name: '인스타그램', expiresAt: '2027-01-02T00:00:00Z' }] });
    expect(answerText(await soon.chat('만료되는 토큰 있어?'))).toContain('토큰 만료 임박: 인스타그램');
  });
});

describe('위젯에 말로 하는 일정 명령', () => {
  const e = (id: string, summary: string, s: string, t: string): FakeEvent => ({ id, etag: '"1"', summary, start: { dateTime: `${s}:00+09:00` }, end: { dateTime: `${t}:00+09:00` } });
  const open = async (events: FakeEvent[] = []) => {
    const cal = fakeGcal(events);
    const h = await createHarness({ now: NOW, fetch: cal.fn, env: { ...GCAL_ENV } as never });
    await h.login();
    await connectCalendar(h);
    const say = async (text: string) => {
      const events = await h.chat(text, { voice: true });
      return { text: answerText(events), task: (events.find((x) => x.type === 'approval') as { task: { id: string; risk: string; what: string } } | undefined)?.task };
    };
    const approve = async (id: string) => ((await (await h.request('POST', `/api/tasks/${id}/approve`, {})).json()) as { data: { status: string } }).data.status;
    return { cal, say, approve };
  };
  it('추가: 말한 제목·시각 그대로 승인 카드가 나오고, 승인해야 캘린더에 들어간다', async () => {
    const { cal, say, approve } = await open();
    const { task } = await say('캘린더에 1월 5일 오후 3시에 치과 예약 추가해줘');
    expect(task).toMatchObject({ risk: 'A3' });
    expect(task!.what).toContain('“치과 예약” 1월 5일(화) 오후 3시~16:00');
    expect(cal.state.events).toHaveLength(0);
    expect(await approve(task!.id)).toBe('done');
    expect(cal.state.events[0]).toMatchObject({ summary: '치과 예약' });
    expect(new Date(cal.state.events[0]!.start.dateTime!).toISOString()).toBe('2027-01-05T06:00:00.000Z');
  });
  it('여러 날: 끝나는 날까지 종일로 들어간다', async () => {
    const { cal, say, approve } = await open();
    const { task } = await say('1월 5일부터 7일까지 제주도 여행 일정 추가해줘');
    expect(task!.what).toContain('“제주도 여행” 1/5(화)~1/7(목) 종일');
    expect(await approve(task!.id)).toBe('done');
    // 구글 캘린더의 끝 날짜는 그날을 포함하지 않는다
    expect(cal.state.events[0]).toMatchObject({ start: { date: '2027-01-05' }, end: { date: '2027-01-08' } });
  });
  it('옮기기: 시각만 말하면 그 일정의 날에서, 날짜만 말하면 같은 시각으로', async () => {
    const { say } = await open([e('a', '치과', '2027-01-05T15:00', '2027-01-05T16:00')]);
    expect((await say('치과 일정 4시로 옮겨줘')).task!.what).toContain('→ 1월 5일(화) 오후 4시~17:00');
    expect((await say('치과 일정 1월 6일로 옮겨줘')).task!.what).toContain('→ 1월 6일(수) 오후 3시~16:00');
  });
  it('언제인지 모르면 지어내지 않고 되묻는다', async () => {
    const { cal, say } = await open();
    for (const q of ['캘린더에 치과 추가해줘', '주말 2시에 영화 일정 추가해줘', '캘린더에 2월 30일 파티 추가해줘']) {
      const r = await say(q);
      expect(r.task).toBeUndefined();
      expect(r.text).toContain('시각을 이해하지 못했어요');
    }
    expect(cal.state.events).toHaveLength(0);
  });
});
