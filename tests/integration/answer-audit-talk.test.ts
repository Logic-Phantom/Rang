// D-86: 말로 주고받는 흐름(고치기·취소·되물음에 답하기)과, 자료가 비었거나 오래됐을 때의 답. 못 읽은 것을 "없음·정상"이라고 하지 않는다.
import { describe, expect, it } from 'vitest';
import { DEMO_DIGESTS } from '../../worker/src/connectors/demoData';
import { bytesToBase64, encryptSecret } from '../../worker/src/security/crypto';
import { connectCalendar, fakeGcal, GCAL_ENV, type FakeEvent } from '../helpers/fakeGcal';
import { answerText, createHarness, json, mockFetch } from '../helpers/harness';

const NOW = new Date('2026-12-30T04:00:00Z'); // 수 13:00 KST
const ev = (id: string, summary: string, from: string, to: string): FakeEvent => ({ id, etag: '"1"', summary, start: { dateTime: `${from}:00+09:00` }, end: { dateTime: `${to}:00+09:00` } });

describe('이어 말하기', () => {
  const EVENTS = () => [ev('t', '팀 회의', '2026-12-31T14:00', '2026-12-31T15:00'), ev('m', '저녁 모임', '2027-01-01T19:00', '2027-01-01T21:00'), ev('a', '치과', '2027-01-05T15:00', '2027-01-05T16:00')];
  const talk = async (...lines: string[]) => {
    const cal = fakeGcal(EVENTS());
    const h = await createHarness({ now: NOW, fetch: cal.fn, env: { ...GCAL_ENV, GITHUB_TOKEN: 'x', RANG_WORKFLOWS: JSON.stringify([{ key: 'chiply', label: '칩플리', repo: 'o/chiply', workflow: 'daily.yml', ref: 'main' }]) } as never });
    await h.login();
    await connectCalendar(h);
    const out: { text: string; card: string }[] = [];
    for (const l of lines) {
      h.clock.now = new Date(h.clock.now.getTime() + 5000);
      const events = await h.chat(l, { voice: true });
      const card = events.find((e) => e.type === 'approval') as unknown as { task: { what: string } } | undefined;
      out.push({ text: answerText(events), card: card?.task.what ?? '' });
    }
    return out;
  };

  it('등록 카드를 시각·날짜·끝·알림만 말해서 고친다', async () => {
    const t = await talk('내일 3시부터 5시까지 회의 추가해줘', '아니 6시까지로', '아니 4시로', '한 시간 전에 알려줘');
    expect(t[1]!.card).toContain('오후 3시~18:00');
    expect(t[2]!.card).toContain('오후 4시~19:00');
    expect(t[3]!.card).toContain('60분 전 알림');
    const trip = await talk('1월 5일부터 7일까지 제주도 여행 일정 추가해줘', '아니 8일까지로');
    expect(trip[1]!.card).toContain('1/5(화)~1/8(금) 종일');
  });
  it('방금 물은 일정을 가리켜 바꾸거나 지운다', async () => {
    expect((await talk('치과 언제야', '4시로 바꿔줘'))[1]!.card).toContain('→ 1월 5일(화) 오후 4시~17:00');
    expect((await talk('치과 언제야', '그 일정 취소해줘'))[1]!.card).toContain('“치과” 1/5(화)');
    expect((await talk('팀 회의 한 시간 미뤄줘'))[0]!.card).toContain('→ 12월 31일(목) 오후 3시~16:00');
    const early = await talk('팀 회의 앞당겨줘', '30분 앞으로');
    expect(early[0]).toMatchObject({ card: '' });
    expect(early[0]!.text).toContain('얼마나 옮길까요');
    expect(early[1]!.card).toContain('→ 12월 31일(목) 오후 1시 30분');
  });
  it('“내일은?”은 앞에서 물은 것을 이어받는다', async () => {
    const t = await talk('오늘 일정 알려줘', '내일은?', '모레는?');
    expect(t[1]!.text).toContain('팀 회의');
    expect(t[2]!.text).toContain('저녁 모임');
    expect((await talk('오늘 저녁에 시간 돼', '내일은?'))[1]!.text).toContain('비어 있는 시간');
  });
  it('되물은 것에 짧게 답하면 한 문장으로 채운다', async () => {
    expect((await talk('내일 아침에 깨워줘', '7시'))[1]!.text).toContain('12월 31일(목) 오전 7시');
    expect((await talk('내일 저녁에 약 먹으라고 알려줘', '7시 반'))[1]!.text).toContain('오후 7시 30분에 “약 먹기”');
    expect((await talk('캘린더에 치과 추가해줘', '1월 5일 3시'))[1]!.card).toContain('“치과” 1월 5일(화) 오후 3시');
    expect((await talk('주말 2시에 영화 일정 추가해줘', '토요일'))[1]!.card).toContain('“영화” 1월 2일(토) 오후 2시');
  });
  it('알림을 고치고, 보고, 취소한다', async () => {
    const t = await talk('3시에 약 먹으라고 알려줘', '아니 4시에', '알림 뭐 있어', '약 먹기 알림 취소해줘', '알림 뭐 있어');
    expect(t[1]!.text).toContain('오후 4시에 “약 먹기”');
    expect(t[2]!.text).toContain('1개');
    expect(t[2]!.text).not.toContain('오후 3시');
    expect(t[3]!.text).toContain('취소했어요');
    expect(t[4]!.text).toContain('예약한 알림이 없어요');
    expect((await talk('매일 아침 8시에 약 먹으라고 알려줘', '아니 9시로'))[1]!.card).toContain('매일 오전 9시');
  });
  it('승인은 말만으로 하지 않고 기다리는 카드를 다시 보여 준다', async () => {
    const t = await talk('칩플리 다시 돌려줘', '승인');
    expect(t[1]!.card).toContain('칩플리');
    expect(t[1]!.text).toContain('화면에서 직접 눌러 주세요');
    const no = (await talk('세탁기 다시 돌려줘'))[0]!;
    expect(no.card).toBe('');
    expect(no.text).toContain('할 수 있는 것: 칩플리');
  });
});

describe('자료가 비었거나 오래됐을 때', () => {
  const DAY = '2026-12-30';
  // 브리핑은 5분 동안 캐시되므로 자료를 바꿀 때마다 시계를 옮긴다
  let turn = 0;
  const clock = () => new Date(NOW.getTime() + turn * 6 * 60_000);
  type Svc = { key: string; name: string; state: string; fetched_at: string; digest: unknown; report: unknown };
  const open = async (change: (s: Svc) => Svc, env: Record<string, unknown> = {}) => {
    turn++;
    const share = bytesToBase64(crypto.getRandomValues(new Uint8Array(32)));
    const services = (['jarvis', 'fixedcost', 'chiply', 'cheongyak'] as const).map((key) => change({ key, name: key, state: 'ok', fetched_at: `${DAY}T07:00:00+09:00`, digest: { ...DEMO_DIGESTS[key], date: DAY }, report: null }));
    const payload = await encryptSecret({ current: share }, JSON.stringify({ schema: 'rang-export.v1', generated_at: `${DAY}T07:03:00+09:00`, services }), 'rang-export');
    const h = await createHarness({ now: clock(), fetch: mockFetch(() => new Response(payload)).fn, env: { RANG_READ_TOKEN: 't', RANG_SHARE_KEY: share, ...env } as never });
    await h.login();
    const ask = async (q: string) => answerText(await h.chat(q));
    const widget = async () => ((await (await h.request('GET', '/api/readouts')).json()) as { data: { key: string; value: string }[] }).data;
    return { ask, widget };
  };
  const ASK = ['오늘 날씨 알려줘', '고정비 알려줘', '오늘 증시 어때', '청약 뭐 있어'];

  it('칸이 빠진 자료에도 멈추지 않고 확인이 필요하다고 한다', async () => {
    const { ask, widget } = await open((s) => ({ ...s, digest: { date: DAY } }));
    for (const q of ASK) expect(await ask(q), q).toContain('내용이 비어 있어요');
    expect(await ask('오늘 브리핑')).toContain('날씨: 오늘 자료가 비어 있음');
    expect(await ask('오늘 할 일 정리해줘')).toContain('오늘 자료가 없거나 비어 있어요: 날씨·고정비·증시·청약');
    const w = await widget();
    for (const k of ['weather', 'fixedcost', 'sox', 'cheongyak']) expect(w.find((x) => x.key === k)?.value, k).toBe('확인 필요');
  });
  it('값만 비었으면 기온을 모른다고 말한다', async () => {
    const { ask } = await open((s) => ({ ...s, digest: { date: DAY, headline: null, lines: ['👕 두꺼운 패딩'], metrics: null } }));
    expect(await ask('오늘 날씨 알려줘')).toMatch(/^기온과 강수 자료가 비어 있어서/);
    expect(await ask('내일 날씨 알려줘')).not.toContain('(오늘: )');
    expect(await ask('청약 뭐 있어')).not.toMatch(/^[.\s]/);
  });
  it('지난 자료는 그 날짜로 말하고, 할 일이 없다고 하지 않는다', async () => {
    const { ask } = await open((s) => ({ ...s, digest: { ...(s.digest as object), date: '2026-12-20' } }));
    for (const q of ASK) {
      const t = await ask(q);
      expect(t, q).toContain('마지막 자료는 12월 20일');
      expect(t, q).not.toContain('어제');
    }
    expect(await ask('오늘 할 일 정리해줘')).not.toContain('찾지 못했어요');
    const miss = await ask('놓친 거 없어?');
    expect(miss).toMatch(/^읽을 수 있는 자료에서는/);
    expect(miss).not.toMatch(/not_connected|not_configured|reauth/);
  });
  it('수집에 실패했으면 늦는 것이 아니라 실패라고 말한다', async () => {
    const { ask } = await open((s) => ({ ...s, state: 'error', digest: null }));
    expect(await ask('오늘 증시 어때')).toContain('수집 중 오류');
  });
  it('HQ 자료가 오래됐거나 비었으면 지금 정상이라고 하지 않는다', async () => {
    const hq = (over: object) => ({ RANG_LINK_SECRET: 's'.repeat(32), HQ: { fetch: async () => json({ ok: true, data: { generatedAt: clock().toISOString(), projects: [{ id: 1, name: '조랭이', status: 'NORMAL', href: null }], openIncidents: [], recentPublications: [], expiringTokens: [], ...over } }) } });
    expect(await (await open((s) => s, hq({}))).ask('HQ 상태')).toContain('모두 정상');
    expect(await (await open((s) => s, hq({ generatedAt: '2026-12-27T00:00:00Z' }))).ask('HQ 상태')).toMatch(/^HQ 자료가 12월 27일.*지금 상태는 확인하지 못했어요/);
    expect(await (await open((s) => s, hq({ projects: [] }))).ask('HQ 상태')).toContain('정상인지는 확인하지 못했어요');
    expect(await (await open((s) => s, hq({ projects: undefined }))).ask('HQ 상태')).toContain('확인이 필요');
  });
});
