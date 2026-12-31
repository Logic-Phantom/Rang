// D-89: 실제로 겪은 대화. 낮 1시 54분에 "오늘 뮤지컬 7시 30분" 일정을 넣지 못하고, 다시 말하자 프로젝트 이야기를 했다.
import { describe, expect, it } from 'vitest';
import { parseIntent } from '../../worker/src/agent/parser';
import { resolveWhen } from '../../worker/src/agent/tools/calendar';
import { aboutMeMatch } from '../../worker/src/knowledge/knowledge';
import { fmtKst } from '../../worker/src/lib/time';
import { connectCalendar, fakeGcal, GCAL_ENV } from '../helpers/fakeGcal';
import { answerText, createHarness } from '../helpers/harness';

const NOW = new Date('2026-12-31T04:54:00Z'); // 목 13:54 KST
const open = async () => {
  const h = await createHarness({ now: NOW, fetch: fakeGcal([]).fn, env: { ...GCAL_ENV } as never });
  await h.login();
  await connectCalendar(h);
  const say = async (line: string) => {
    h.clock.now = new Date(h.clock.now.getTime() + 5000);
    const events = await h.chat(line, { voice: true });
    const card = events.find((e) => e.type === 'approval') as unknown as { task: { what: string } } | undefined;
    return { text: answerText(events), card: card?.task.what ?? '' };
  };
  const doc = (body: string) =>
    h.env.DB.prepare(`INSERT INTO knowledge_docs (id, source, title, url, body, tags, doc_date, hash, fetched_at) VALUES ('d1','github','ImJR',NULL,?,'','2026-12-29','x','2026-12-29')`).bind(body).run();
  return { h, say, doc };
};

describe('겪은 대화 그대로', () => {
  it('오늘 저녁 뮤지컬을 카드로 만들고, 끊긴 말은 되묻는다', async () => {
    const { say, doc } = await open();
    await doc('틱톡에 매일 아침 7시 30분 자동 게시. 오늘 12월 31일 목요일 오후 기록.');
    expect((await say('오늘 일정 알려 줘')).text).toBe('오늘 일정은 없어요.');
    const cut = await say('그 오늘');
    expect(cut.text).toContain('끊긴 것 같아요');
    expect((await say('오늘 뮤지컬 7시 30분에 예약되어 있는데 일정 추가해')).card).toContain('“뮤지컬” 12월 31일(목) 오후 7시 30분~20:30');
    expect((await say('오늘 12월 31일 목요일 오후 7시 30분에 뮤지컬')).card).toContain('“뮤지컬” 12월 31일(목) 오후 7시 30분~20:30');
  });
  it('시각을 못 정한 뒤 이름까지 다시 말해도 일정으로 받는다', async () => {
    const { say } = await open();
    expect((await say('오늘 오전 9시에 빨래방 일정 추가해줘')).text).toContain('12월 31일(목) 오전 9시는 이미 지난 시각');
    expect((await say('오늘 오후 9시에 빨래방')).card).toContain('“빨래방” 12월 31일(목) 오후 9시');
  });
  it('날짜·시각이 저장소 글과 겹친다고 내 프로젝트를 물은 것으로 보지 않는다', async () => {
    const { h, doc } = await open();
    await doc('틱톡에 매일 아침 7시 30분 자동 게시');
    expect(await aboutMeMatch(h.env, '오늘 오후 7시 30분에 뮤지컬')).toBe(false);
    expect(await aboutMeMatch(h.env, 'ImJR 7시 30분에 올라가?')).toBe(true);
    expect(await aboutMeMatch(h.env, '틱톡에 자동 게시 되고 있어')).toBe(true);
  });
});

describe('오전·오후를 말하지 않은 시각', () => {
  const at = (t: string, now = NOW) => {
    const w = resolveWhen(t, now);
    return w && fmtKst(new Date(w.start));
  };
  it.each([
    ['오늘 7시 30분 뮤지컬', '12월 31일(목) 오후 7시 30분'],
    ['오늘 9시 운동', '12월 31일(목) 오후 9시'],
    ['내일 뮤지컬 7시 30분', '1월 1일(금) 오후 7시 30분'],
    ['내일 7시 저녁 약속', '1월 1일(금) 오후 7시'],
    ['토요일 회식 8시', '1월 2일(토) 오후 8시'],
    ['내일 오전 9시 어린이 공연', '1월 1일(금) 오전 9시'],
    ['내일 8시 콘서트 예매', '1월 1일(금) 오전 8시'],
    ['내일 7시 운동', '1월 1일(금) 오전 7시'],
    ['오늘 오전 7시 30분 뮤지컬', null],
    ['오늘 1시 회의', null],
  ])('%s → %s', (t, want) => expect(at(t)).toBe(want));
  it('아직 오지 않은 오전이면 오전 그대로', () => expect(at('오늘 9시 운동', new Date('2026-12-30T21:00:00Z'))).toBe('12월 31일(목) 오전 9시'));
  it('저녁 공연의 끝 시각도 저녁', () => {
    const w = resolveWhen('내일 7시부터 9시까지 공연', NOW)!;
    expect([fmtKst(new Date(w.start)), fmtKst(new Date(w.end))]).toEqual(['1월 1일(금) 오후 7시', '1월 1일(금) 오후 9시']);
  });
});

describe('시키는 말이 없어도 일정', () => {
  it.each([
    ['내일 오후 3시에 치과', '치과'],
    ['내일 3시 치과 예약했어', '치과'],
    ['1월 5일 7시 반 뮤지컬 예매해 놨어', '뮤지컬'],
    ['금요일 6시 팀 회식', '팀 회식'],
  ])('%s → “%s”', (t, title) => expect(parseIntent(t, NOW)).toMatchObject({ kind: 'tool', tool: 'calendar_create', args: { title } }));
  it.each(['오늘 7시에 일어났어', '내일 3시 회의 몇 시간 해?', '7시 뮤지컬', '오늘 뮤지컬', '뮤지컬 추천해줘'])('일정으로 만들지 않음: %s', (t) => {
    const p = parseIntent(t, NOW);
    expect(p.kind === 'tool' ? p.tool : p.kind).not.toBe('calendar_create');
  });
  it.each(['그 오늘', '음 내일은', '오늘'])('끊긴 말: %s', (t) => expect(parseIntent(t, NOW)).toMatchObject({ kind: 'clarify', intent: 'fragment' }));
});
