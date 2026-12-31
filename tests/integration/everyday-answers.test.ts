// D-91: 전체 점검에서 나온 이상한 답. AI 가 없어도 정확히 답할 수 있는 말은 규칙이 바로 답한다.
import { describe, expect, it } from 'vitest';
import { bareTime } from '../../worker/src/agent/carry';
import { parseIntent } from '../../worker/src/agent/parser';
import { connectCalendar, fakeGcal, GCAL_ENV } from '../helpers/fakeGcal';
import { answerText, createHarness } from '../helpers/harness';

const NOW = new Date('2026-12-31T04:54:00Z'); // 목 13:54 KST
const at = (s: string) => ({ dateTime: `${s}:00+09:00` });
const ev = (id: string, summary: string, from: string, to: string) => ({ id, summary, start: at(from), end: at(to), etag: `"${id}"`, status: 'confirmed' });
const open = async () => {
  const cal = fakeGcal([ev('m', '팀 회의', '2026-12-31T16:00', '2026-12-31T17:00'), ev('d', '저녁 모임', '2027-01-01T19:00', '2027-01-01T21:00')] as never);
  const h = await createHarness({ now: NOW, fetch: cal.fn, env: { ...GCAL_ENV } as never });
  await h.login();
  await connectCalendar(h);
  const say = async (line: string) => {
    h.clock.now = new Date(h.clock.now.getTime() + 5000);
    const events = await h.chat(line, { voice: true });
    const card = events.find((e) => e.type === 'approval') as unknown as { task: { id: string; what: string } } | undefined;
    return { text: answerText(events), card: card?.task };
  };
  return { h, cal, say };
};
const intent = (t: string, now = NOW) => parseIntent(t, now) as { kind: string; tool?: string; intent?: string; polite?: string; args?: Record<string, unknown> };

describe('바로 답하는 말', () => {
  it.each([
    ['지금 몇 시야', '지금은 오후 1시 54분이에요.'],
    ['오늘 며칠이야', '오늘은 2026년 12월 31일 목요일이에요.'],
    ['내일 무슨 요일이야', '내일은 2027년 1월 1일 금요일이에요.'],
    ['1월 5일 무슨 요일이야', '2027년 1월 5일 화요일이에요.'],
  ])('%s', (t, want) => expect(intent(t)).toMatchObject({ kind: 'reply', intent: 'clock', polite: want }));
  it('할 수 없는 기기 조작은 못 한다고 말한다', () => {
    for (const t of ['소리 줄여줘', '화면 꺼줘', '불 꺼줘', '에어컨 켜줘', '노래 꺼줘']) expect(intent(t), t).toMatchObject({ kind: 'reply', intent: 'cannot' });
  });
  it('비슷하게 들려도 다른 일은 가로채지 않는다', () => {
    for (const [t, tool] of [['집중 모드 꺼줘', 'mode_set'], ['내일 7시에 불 끄라고 알려줘', 'reminder'], ['오늘 회의 몇 시야', 'calendar_list'], ['유튜브 켜줘', 'app_open']] as const) expect(intent(t), t).toMatchObject({ kind: 'tool', tool });
  });
  it('다시 말해줘: 바로 앞 답을 그대로', async () => {
    const { say } = await open();
    const first = (await say('오늘 일정 알려줘')).text;
    expect((await say('다시 말해줘')).text).toBe(first);
  });
});

describe('일정', () => {
  it('하루 가운데 물은 때만 보여 준다', async () => {
    const { say } = await open();
    expect((await say('오늘 뭐 있어')).text).toContain('팀 회의');
    expect((await say('오늘 저녁에 뭐 있어')).text).toBe('오늘 저녁 일정은 없어요.');
    expect((await say('내일 저녁에 뭐 있어')).text).toContain('저녁 모임');
  });
  it('한 마디씩 말해도 일정 하나가 된다', async () => {
    const { say } = await open();
    expect((await say('일정 추가해줘')).text).toContain('어떤 일정을 언제');
    expect((await say('뮤지컬')).text).toContain('“뮤지컬” 일정을 언제');
    expect((await say('오늘 7시 반')).card?.what).toContain('“뮤지컬” 12월 31일(목) 오후 7시 30분');
  });
  it('카드 뒤에 시각만 말하면 그 카드의 시각을 바꾼다', async () => {
    const { say } = await open();
    expect((await say('오늘 뮤지컬 일정 추가해줘')).text).toContain('종일 일정이에요. 시각이 있으면 말해 주세요');
    expect((await say('7시 30분')).card?.what).toContain('“뮤지컬” 12월 31일(목) 오후 7시 30분');
    expect(bareTime('7시 30분', [])).toBeNull();
    expect(bareTime('7시 30분', [{ role: 'rang', text: '오늘 일정은 없어요.', intent: 'calendar_list' } as never])).toBeNull();
  });
  it('이름표에 없는 이름도 가야 한다·하기로 했다고 하면 카드로', async () => {
    const { say } = await open();
    expect((await say('내일 3시에 미용실 가야 돼')).card?.what).toContain('“미용실” 1월 1일(금) 오후 3시');
    expect((await say('내일 저녁 7시에 친구랑 저녁 먹기로 했어')).text).toContain('그 시간에 “저녁 모임” 일정이 있어요');
    for (const t of ['내일 뭐 해야 돼', '내일 3시까지 어디로 가야 돼', '병원 가야 돼']) expect(intent(t).tool, t).not.toBe('calendar_create');
  });
  it('이름 없이 취소하면 그날 일정에서 고르고, 이름이 다르면 멋대로 고르지 않는다', async () => {
    const { say } = await open();
    expect((await say('오늘 회의 취소')).card?.what).toContain('팀 회의');
    expect((await say('오늘 약속 취소해줘')).card).toBeUndefined();
  });
  it('회의 30분 전 알림: 일정은 그대로 두고 알림만 건다', async () => {
    const { h, cal, say } = await open();
    const r = await say('팀 회의 30분 전에 알려줘');
    expect(r.text).toBe('“팀 회의” 30분 전인 12월 31일(목) 오후 3시 30분에 알려 드릴까요? 승인하면 맞출게요.');
    expect(r.card?.what).not.toContain('→');
    const before = JSON.stringify(cal.state.events);
    const done = await h.request('POST', `/api/tasks/${r.card!.id}/approve`);
    expect(done.status).toBe(200);
    expect(JSON.stringify(cal.state.events)).toBe(before);
    const rem = await h.env.DB.prepare(`SELECT due_at FROM tasks WHERE tool = 'reminder' AND status = 'planned'`).first<{ due_at: string }>();
    expect(rem?.due_at).toBe('2026-12-31T06:30:00.000Z');
    expect((await say('팀 회의 3시간 전에 알려줘')).text).toContain('이미 지났어요');
  });
});

describe('알림 시각', () => {
  it('깨우는 시각은 아침, 다른 알림은 그대로', () => {
    expect(intent('내일 6시 반 기상 알람').args?.when).toContain('오전 6시 반');
    expect(intent('내일 저녁 6시에 깨워줘').args?.when).toContain('저녁 6시');
    expect(intent('내일 6시에 운동 알려줘').args?.when).not.toContain('오전');
  });
});
