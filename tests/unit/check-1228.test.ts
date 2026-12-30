// 2026-12-28 점검에서 나온 거짓 알림: 청약 줄 비교, 자정 뒤 상태 점검, 길 찾기 말 해석
import { describe, expect, it } from 'vitest';
import { parseIntent } from '../../worker/src/agent/parser';
import { placeFromMemories } from '../../worker/src/agent/route';
import { normalize, type BriefSnapshot } from '../../worker/src/connectors/morningbrief';
import { judge, readOutput, TARGETS } from '../../worker/src/ops/health';
import { egress } from '../../worker/src/privacy/policy';
import { detectCheongyak } from '../../worker/src/watch/detect';

const kst = (s: string) => new Date(`${s}+09:00`);

describe('청약: 같은 공고를 날마다 다시 알리지 않는다', () => {
  const brief = (lines: string[]) => ({ available: true, reason: null, generatedAt: null, services: { cheongyak: { key: 'cheongyak', name: '청약', state: 'ok', digest: { date: '', headline: '', lines, metrics: [] }, report: null, fetchedAt: null, fresh: true } } }) as BriefSnapshot;
  const run = (days: [string, string[]][]) => {
    let snap: { lines: string[] } | null = { lines: [] };
    return days.map(([day, lines]) => {
      const r = detectCheongyak(snap, brief(lines), kst(`${day}T08:00:00`), { cheongyakKeywords: [] });
      snap = r.snapshot;
      return r.changes.map((c) => c.title);
    });
  };
  it('실제로 온 줄(12/24~12/28)', () => {
    const H = '해링턴 플레이스 문래';
    const P = '동작 보라매역 프리센트';
    expect(
      run([
        ['2026-12-24', [`${H} 접수 12/28~12/28 D-4`]],
        ['2026-12-25', [`${H} 접수 12/28~12/28 D-3`, '정부 혜택 살펴볼 것 10건(자격 확인 필요)']],
        ['2026-12-26', [`${H} 접수 12/28~12/28 D-2`, `${P} 접수 12/29~12/30 D-3`, '정부 혜택 살펴볼 것 12건(자격 확인 필요)']],
        ['2026-12-27', [`${H} 접수 12/28~12/28 D-1`, `${P} 접수 12/29~12/30 D-2`]],
        ['2026-12-28', [`${H} 접수중 ~12/28 마감 D-day`, `${P} 접수 12/29~12/30 D-1`]],
        ['2026-12-29', [`${P} 접수중 ~12/30 마감 D-1`]],
      ]),
    ).toEqual([
      [`청약 신규: ${H} 접수 12/28~12/28 D-4`],
      ['청약 신규: 정부 혜택 살펴볼 것 10건(자격 확인 필요)'],
      [`청약 신규: ${P} 접수 12/29~12/30 D-3`],
      [`청약 마감 임박: ${H} 접수 12/28~12/28 D-1`],
      [`청약 마감 임박: ${H} 접수중 ~12/28 마감 D-day`, `청약 접수 시작: ${P} 접수 12/29~12/30 D-1`],
      [`청약 마감 임박: ${P} 접수중 ~12/30 마감 D-1`],
    ]);
  });
  it('날짜가 정말 바뀌면 한 번 알리고, 해가 바뀌는 마감도 센다', () => {
    expect(run([['2026-12-20', ['자이 접수 12/28~12/30 D-8']], ['2026-12-21', ['자이 접수 12/29~12/31 D-8']]])[1]).toEqual(['청약 일정 변경: 자이 접수 12/29~12/31 D-8']);
    expect(run([['2026-12-30', ['자이 접수 12/28~1/2 D-3']], ['2026-12-31', ['자이 접수중 ~1/1 마감 D-1']]])[1]).toEqual(['청약 일정 변경: 자이 접수중 ~1/1 마감 D-1']);
    expect(run([['2026-12-31', ['자이 접수중 ~1/1 마감 D-1']]])[0]).toEqual(['청약 마감 임박: 자이 접수중 ~1/1 마감 D-1']);
  });
});

describe('상태 점검: 자정 뒤에는 어제 결과물이 이번 주기 것이다', () => {
  const file = (date: string) => ({ schema: 'rang-export.v1', generated_at: `${date}T07:03:32+09:00`, services: (['jarvis', 'fixedcost', 'chiply', 'cheongyak'] as const).map((key) => ({ key, state: 'ok' as const, digest: { date, headline: '요약', lines: ['a'], metrics: [] }, fetched_at: `${date}T07:03:32+09:00` })) });
  const states = (now: string, date: string) => TARGETS.filter((t) => t.output).map((t) => judge({ now: kst(now), schedule: t.schedule, runs: null, output: readOutput(t, normalize(file(date), now.slice(0, 10)), kst(now)) }).state);
  it('새벽 02:37 에 어제 07:03 자료는 정상, 그제 자료면 문제', () => {
    expect(new Set(states('2026-12-28T02:37:00', '2026-12-27'))).toEqual(new Set(['ok']));
    expect(new Set(states('2026-12-28T02:37:00', '2026-12-26'))).toEqual(new Set(['stale']));
  });
  it('낮까지 오늘 자료가 없으면 여전히 문제로 본다', () => {
    expect(new Set(states('2026-12-28T12:00:00', '2026-12-27'))).toEqual(new Set(['stale']));
    expect(new Set(states('2026-12-28T12:00:00', '2026-12-28'))).toEqual(new Set(['ok']));
  });
  it('정부 혜택 수집은 GitHub 예약이 밤새 밀려도 기다린다', () => {
    const t = TARGETS.find((x) => x.key === 'benefits')!;
    const state = (now: string) => judge({ now: kst(now), schedule: t.schedule, runs: [] }).state;
    expect(state('2026-12-27T23:30:00')).toBe('waiting');
    expect(state('2026-12-28T08:00:00')).toBe('missed');
  });
});

describe('길 찾기 말', () => {
  const NOW = kst('2026-12-28T09:00:00');
  it.each([
    '석촌역까지 3시까지 가려면 언제 출발해야 하는지 알려줘',
    '지금 출발하면 선릉역에 몇 시에 도착해?',
    '강남역에서 3시 약속인데 등촌역에서 언제 출발해야 해?',
    '삼성전자역까지 어떻게 가?',
  ])('질문으로: %s', (t) => expect(parseIntent(t, NOW)).toMatchObject({ kind: 'tool', tool: 'claude_ask', intent: 'route' }));
  it.each([
    ['3시에 선릉역으로 출발하라고 알려줘', 'reminder'],
    ['삼성전자 주가 어때', 'holdings'],
    ['강남역 저녁 약속 내일 7시에 잡아줘', 'calendar_create'],
  ])('그대로: %s → %s', (t, tool) => expect(parseIntent(t, NOW)).toMatchObject({ tool }));
  it.each([
    ['토요일 6시에 저녁 약속 잡아줘', '저녁 약속'],
    ['내일 3시 엄마랑 약속 잡아줘', '엄마랑 약속'],
    ['저녁 약속을 토요일 6시에 캘린더에 등록해 줘', '저녁 약속'],
    ['내일 3시에 약속 추가해줘', '약속'],
    ['팀 회의를 금요일 2시에 캘린더에 등록해 줘', '팀 회의'],
    ['내일 3시에 북촌 한옥마을 추가해줘 캘린더에', '북촌 한옥마을'],
    ['캘린더에 치과 추가해줘 내일 3시에', '치과'],
    ['캘린더에 내일 3시 치과 추가해줘', '치과'],
    ['캘린더에 1월 5일에 엄마 생신 추가해줘', '엄마 생신'],
    ['내일 3시에 팀 회의 잡아줘', '팀 회의'],
    ['내일 3시에 치과 일정 추가해줘', '치과'],
  ])('일정 이름을 자르지 않는다: %s → %s', (t, title) => expect(parseIntent(t, NOW)).toMatchObject({ tool: 'calendar_create', args: { title } }));
  it('집 근처 역은 역 이름으로 분명히 적힌 기억에서만 가져온다', () => {
    expect(placeFromMemories(['회사는 선릉역', '우리 집은 등촌역이야'], '집')).toBe('등촌역');
    expect(placeFromMemories(['회사는 선릉역'], '회사')).toBe('선릉역');
    expect(placeFromMemories(['집안일은 역할을 나눈다', '집은 넓은 구역으로 나눠 청소한다'], '집')).toBeNull();
  });
});

describe('개인 이야기 판별', () => {
  it('"내일·안내"는 개인 이야기가 아니고, 가족 이야기는 Gemini 로 보내지 않는다', () => {
    for (const s of ['내일 서울 축제 뭐 있어?', '시내 버스 색깔은 왜 달라?', '문제 풀이 방법']) expect(egress('gemini', s).allowed, s).toBe(true);
    for (const s of ['아내 선물 추천', '남편이 좋아할 책', '내가 요즘 피곤한 이유', '내 이름 뜻']) expect(egress('gemini', s).allowed, s).toBe(false);
  });
});
