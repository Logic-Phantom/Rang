// D-86: 우산 안내처럼 "글자가 들어 있기만 하면" 판단해서 엉뚱하게 답하던 것들을 전수로 찾아 고쳤다. 고친 문장과, 고치면서 깨지면 안 되는 문장을 함께 지킨다.
import { describe, expect, it } from 'vitest';
import { parseIntent } from '../../worker/src/agent/parser';
import { durationOf, parseSpan, parseWhen } from '../../worker/src/agent/timeparse';
import { movedWhen, resolveWhen } from '../../worker/src/agent/tools/calendar';
import { buildPlan } from '../../worker/src/plan/dailyPlan';

const NOW = new Date('2026-12-30T04:00:00Z'); // 수 13:00 KST
const kst = (d: Date | string) => new Date(new Date(d).getTime() + 9 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');
const toolOf = (t: string) => {
  const p = parseIntent(t, NOW);
  return p.kind === 'tool' ? p.tool : p.kind;
};
const argsOf = (t: string) => {
  const p = parseIntent(t, NOW);
  return p.kind === 'tool' ? (p.args as Record<string, unknown>) : null;
};

describe('다른 낱말 속 글자를 조회로 듣지 않는다', () => {
  it.each([
    ['준비 와중에 전화 왔어', 'weather'],
    ['회비 올려야 하나', 'weather'],
    ['로비 와이파이 비밀번호 뭐였지?', 'weather'],
    ['우산 어디 뒀더라', 'weather'],
    ['각도 몇 도로 맞춰야 해?', 'weather'],
    ['커피는 몇 도에 내려야 맛있어?', 'weather'],
    ['장비 오면 알려줘', 'automation_propose'],
    ['경비 오르면 알려줘', 'automation_propose'],
    ['미장원 어디가 좋아?', 'market'],
    ['분위기 증시켜줘', 'market'],
    ['손익분기점이 뭐야?', 'holdings'],
    ['삼성전자 서비스센터 전화번호 찾아줘', 'holdings'],
    ['이번 달 돈 벌 방법 알려줘', 'fixed_cost'],
    ['고정비 줄이는 방법 찾아줘', 'fixed_cost'],
    ['청약 가점 계산법 찾아줘', 'cheongyak'],
    ['혈압이 올라갔어', 'hq_status'],
    ['물가 올라갔어?', 'hq_status'],
    ['무릎 장애 증상 찾아줘', 'hq_status'],
    ['장애인 주차구역 과태료 얼마야?', 'hq_status'],
    ['릴스 만드는 법 찾아줘', 'hq_status'],
    ['쇼츠 보고 싶다', 'hq_status'],
    ['회의 자료 만들어줘', 'calendar_create'],
    ['회의실 넣어둔 우산 가져와', 'calendar_create'],
    ['내일 회의 취소됐어', 'calendar_delete'],
    ['일정 취소된 거 있어?', 'calendar_delete'],
    ['회의 취소하는 방법 알려줘', 'calendar_delete'],
    ['약속 장소 바꿔야 하나?', 'calendar_update'],
    ['회의 언제 끝나?', 'mode_set'],
    ['보증금 돌려받는 법 알려줘', 'life_query'],
    ['유튜브 구독자 얼마나 있어?', 'life_query'],
    ['생일 축하 문구 알려줘', 'people_dates'],
    ['세탁기 다시 돌려야 해', 'workflow_rerun'],
    ['목표 주가 알려줘', 'goal_list'],
    ['계속 해가 안 떠', 'task_control'],
    ['제안서 있어?', 'suggestion_list'],
    ['안내 글 써줘', 'about_me'],
    ['국내 프로젝트 뉴스 찾아줘', 'about_me'],
    ['5시에 뭐 하는지 알려줘', 'reminder'],
    ['내일 할 일에 장보기 추가해줘', 'calendar_create'],
    ['장바구니에 내일 우유 추가해줘', 'calendar_create'],
  ])('%s → %s 아님', (text, wrong) => expect(toolOf(text)).not.toBe(wrong));

  it.each([
    ['오늘 비 와?', 'weather'],
    ['오늘 눈 와?', 'weather'],
    ['비가 올까?', 'weather'],
    ['지금 몇 도야?', 'weather'],
    ['우산 챙겨야 돼?', 'weather'],
    ['기온이 올라갔어?', 'weather'],
    ['내일 3시에 비 오는지 알려줘', 'weather'],
    ['비 오면 우산 챙기라고 알려줘', 'automation_propose'],
    ['미장 어때', 'market'],
    ['증시 요약해줘', 'market'],
    ['손익 알려줘', 'holdings'],
    ['주가 올라갔어?', 'holdings'],
    ['이번 달 지출 얼마야?', 'fixed_cost'],
    ['쇼츠 잘 올라갔어?', 'hq_status'],
    ['에러 난 자동화 있어?', 'hq_status'],
    ['토큰 만료되는 거 있어?', 'hq_status'],
    ['만료되는 토큰 있어?', 'hq_status'],
    ['곧 만료되는 거 있어?', 'life_query'],
    ['택배 왔어?', 'life_query'],
    ['주문한 거 언제 와?', 'life_query'],
    ['보증 언제 끝나?', 'life_query'],
    ['결혼식 일정 언제야?', 'calendar_list'],
    ['내일 회의 취소해줘', 'calendar_delete'],
    ['회의 3시로 바꿔줘', 'calendar_update'],
    ['집중 모드 언제 끝나?', 'mode_set'],
    ['계속해 줘', 'task_control'],
    ['내 프로젝트 알려줘', 'about_me'],
    ['내일 3시에 회의 있는지 확인하라고 알려줘', 'reminder'],
  ])('%s → %s', (text, tool) => expect(toolOf(text)).toBe(tool));
});

describe('캘린더에 넣어 달라는 말', () => {
  it.each([
    ['캘린더에 1월 5일 오후 3시에 치과 예약 추가해줘', '치과 예약'],
    ['1월 5일에 치과 추가해줘', '치과'],
    ['캘린더에 내일 저녁 7시 가족 식사 넣어줘', '가족 식사'],
    ['캘린더에 다음 달 3일에 자동차 검사 추가', '자동차 검사'],
    ['내 달력에 1월 2일 등산 적어줘', '등산'],
    ['모레 병원 예약 있어 캘린더에 넣어줘', '병원 예약'],
    ['캘린더에 치과 추가해줘', '치과'],
    ['1월 5일부터 7일까지 제주도 여행 일정 추가해줘', '제주도 여행'],
    ['내일 3시부터 5시까지 회의 잡아줘', '회의'],
    ['내일 3시에 한 시간 회의 잡아줘', '회의'],
    ['다음 주 화요일 2시 팀 회의 등록해줘', '팀 회의'],
  ])('%s → “%s”', (text, title) => {
    expect(toolOf(text)).toBe('calendar_create');
    expect(argsOf(text)!.title).toBe(title);
  });

  it.each([
    ['캘린더에 1월 5일 오후 3시에 치과 예약 추가해줘', '2027-01-05 15:00', '2027-01-05 16:00', false],
    ['내일 3시부터 5시까지 회의 잡아줘', '2026-12-31 15:00', '2026-12-31 17:00', false],
    ['내일 3~5시 회의 잡아줘', '2026-12-31 15:00', '2026-12-31 17:00', false],
    ['내일 오전 10시부터 2시까지 워크숍', '2026-12-31 10:00', '2026-12-31 14:00', false],
    ['내일 오후 11시부터 1시까지 야간 작업', '2026-12-31 23:00', '2027-01-01 01:00', false],
    ['1월 5일부터 7일까지 제주도 여행', '2027-01-05 00:00', '2027-01-08 00:00', true],
    ['금요일부터 일요일까지 부산 출장', '2027-01-01 00:00', '2027-01-04 00:00', true],
    ['1월 5일 휴가', '2027-01-05 00:00', '2027-01-06 00:00', true],
  ])('%s → %s ~ %s', (text, start, end, allDay) => {
    const w = resolveWhen(text, NOW, durationOf(text) ?? 60)!;
    expect([kst(w.start), kst(w.end), w.allDay]).toEqual([start, end, allDay]);
  });

  it('길이를 말하면 그만큼 잡고, 정할 수 없는 기간은 줄여 듣지 않는다', () => {
    expect(durationOf('내일 3시에 한 시간 반 회의')).toBe(90);
    expect(durationOf('30분 뒤에 회의')).toBeNull();
    expect(durationOf('내일 3시 회의')).toBeNull();
    // 여러 날에 시각까지 말한 것은 종일로 바꾸지 않고 되묻는다
    expect(parseSpan('1월 5일 3시부터 1월 7일 5시까지 출장', NOW)).toBeNull();
    expect(parseSpan('내일 3시 회의', NOW)).toBeUndefined();
  });
});

describe('날짜 표현', () => {
  it.each([
    ['말일 9시', '2026-12-31 09:00'],
    ['다음 달 말일 9시', '2027-01-31 09:00'],
    ['내년 12월 31일 9시', '2027-12-31 09:00'],
    ['2028년 3월 1일 9시', '2028-03-01 09:00'],
    ['3시에 택배 보낼 거', '2026-12-30 15:00'],
  ])('%s → %s', (text, at) => expect(kst(parseWhen(text, NOW)!.at)).toBe(at));
  it.each(['주말 2시', '다음 주 3시', '2월 30일 3시'])('%s: 어느 날인지 몰라 되묻는다', (text) => expect(parseWhen(text, NOW)).toBeNull());
});

describe('일정 옮기기: 말하지 않은 쪽은 원래 일정을 따른다', () => {
  const iso = (s: string) => new Date(`${s}:00+09:00`).toISOString();
  const dentist = { start: iso('2027-01-05T15:00'), end: iso('2027-01-05T16:00'), allDay: false };
  const dinner = { start: iso('2027-01-04T19:00'), end: iso('2027-01-04T21:00'), allDay: false };
  const leave = { start: iso('2027-01-06T00:00'), end: iso('2027-01-07T00:00'), allDay: true };
  const today = { start: iso('2026-12-30T17:00'), end: iso('2026-12-30T17:30'), allDay: false };
  it.each([
    ['4시', dentist, '2027-01-05 16:00', '2027-01-05 17:00'],
    ['1월 6일', dentist, '2027-01-06 15:00', '2027-01-06 16:00'],
    ['내일', dentist, '2026-12-31 15:00', '2026-12-31 16:00'],
    ['1월 7일 오전 10시', dentist, '2027-01-07 10:00', '2027-01-07 11:00'],
    ['8시', dinner, '2027-01-04 20:00', '2027-01-04 22:00'],
    ['금요일', dinner, '2027-01-01 19:00', '2027-01-01 21:00'],
    ['1월 8일', leave, '2027-01-08 00:00', '2027-01-09 00:00'],
    ['7시', today, '2026-12-30 19:00', '2026-12-30 19:30'],
  ])('%s', (when, hit, start, end) => {
    const w = movedWhen(when, hit, NOW)!;
    expect([kst(w.start), kst(w.end)]).toEqual([start, end]);
  });
  it('시각 없이 날짜만 말해도 옮길 날을 알아듣는다', () => {
    expect(argsOf('치과 일정 1월 6일로 옮겨줘')).toMatchObject({ query: '치과 일정', when: '1월 6일' });
    expect(argsOf('치과 일정 다음 주 월요일로 바꿔줘')).toMatchObject({ when: '다음 주 월요일' });
  });
});

describe('하루 계획의 청약', () => {
  const lines = ['가나 아파트 접수중 ~12/30 마감 D-day', '다라 아파트 접수 12/31~01/06 D-1', '마바 아파트 접수중 ~01/20 마감 D-21', '사아 아파트 접수 01/03~01/08 D-4'];
  const titles = (range: 'today' | 'week') => {
    const brief = { services: { cheongyak: { key: 'cheongyak', state: 'ok', digest: { service: '청약', emoji: '', date: '2026-12-30', headline: '접수중 2', lines, report_url: null, status: 'ok' } } } } as never;
    const plan = buildPlan({ brief, hqIncidents: [], hqAt: null, executions: [], changes: [], reminders: [], approvals: [], events: null, calendarNote: null, routines: [], memories: [] }, range, NOW);
    return JSON.stringify(plan).match(/청약[^"]*아파트[^"]*/g) ?? [];
  };
  it('접수 시작 하루 전을 마감으로 올리지 않고, 먼 마감은 오늘 일로 올리지 않는다', () => {
    const t = titles('today');
    expect(t.some((x) => x.startsWith('청약: 가나'))).toBe(true);
    expect(t.some((x) => x.startsWith('청약 접수 시작: 다라'))).toBe(true);
    expect(t.some((x) => /마바|사아/.test(x))).toBe(false);
    const w = titles('week');
    expect(w.some((x) => x.startsWith('청약 접수 예정: 사아'))).toBe(true);
    expect(w.some((x) => x.includes('마바'))).toBe(false);
  });
});

describe('날짜 경계와 생활 말투', () => {
  it('0시는 낮 12시가 아니고, 지난 날에는 등록하지 않는다', () => {
    expect(kst(parseWhen('내일 0시 30분에', NOW)!.at)).toBe('2026-12-31 00:30');
    expect(parseWhen('지난주 금요일 3시', NOW)).toBeNull();
    expect(resolveWhen('어제 3시', NOW)).toBeNull();
    expect(resolveWhen('2월 30일 3시', NOW)).toBeNull();
  });
  it.each([
    ['치과에 예약 옮겨달라고 전화해줘', 'calendar_update', false],
    ['팀 회의 30분 늦춰줘', 'calendar_update', true],
    ['5시에 뭐 있어', 'calendar_free', true],
    ['토요일에 뭐 있어', 'calendar_list', true],
    ['토요일에 뭐 하지?', 'calendar_list', false],
    ['승인할 거 있어', 'task_status', true],
    ['알림 뭐 있어', 'task_status', true],
  ])('%s', (t, tool, yes) => {
    if (yes) expect(toolOf(t)).toBe(tool);
    else expect(toolOf(t)).not.toBe(tool);
  });
  it('일정 두 개를 한 번에 말하면 둘 다 만든다', () => {
    const p = parseIntent('내일 3시 치과 추가해줘 그리고 5시에 헬스장도 추가해줘', NOW);
    expect(JSON.stringify(p).match(/calendar_create/g)).toHaveLength(2);
  });
});
