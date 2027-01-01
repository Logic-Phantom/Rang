// D-94: 맥용 랭. 웹을 켜지 않고 "랭아 …"를 듣고 연다.
import { describe, expect, it } from 'vitest';
import { heard, run, type Deps } from '../../mac/brain';

const world = (o: { apps?: string[]; named?: Record<string, string>; files?: string[] } = {}) => {
  const opened: string[] = [];
  const d: Deps = {
    open: async (a) => {
      if (a[0] === '-a' && !(o.apps ?? []).includes(a[1]!)) throw new Error('없음');
      opened.push(a.join(' '));
    },
    files: async () => (o.files ?? []).map((rel) => ({ path: `/h/${rel}`, rel })),
    appNamed: async (n) => o.named?.[n] ?? null,
    home: '/h',
  };
  return { opened, go: (t: string) => run(t, d) };
};
const yt = 'https://www.youtube.com/results?search_query=';

describe('듣기', () => {
  it('맨 앞에서 불렀을 때만 깬다', () => {
    expect(heard('랭아 유튜브 열어줘', false)).toEqual({ wake: true, command: '유튜브 열어줘', quiet: 1800 });
    expect(heard('랭아', false)).toMatchObject({ wake: true, command: '' });
    for (const t of ['유튜브 열어줘', '오늘 랭 불러', '랭킹 보여줘']) expect(heard(t, false), t).toMatchObject({ wake: false, command: '' });
  });
  it('부른 뒤에는 이어 말한 것을 받고, 덜 끝난 말은 더 기다린다', () => {
    expect(heard('카톡 열어줘', true)).toMatchObject({ wake: true, command: '카톡 열어줘' });
    expect(heard('랭아 유튜브에서', false).quiet).toBeGreaterThan(3000);
  });
});

describe('열기', () => {
  it.each([
    ['유튜브 메이플 영상 틀어줘', yt + encodeURIComponent('메이플 영상')],
    ['네이버 열어줘', 'https://www.naver.com/'],
    ['naver.com 열어줘', 'https://naver.com'],
    ['설정 열어줘', 'https://rang.dlacoaud96.workers.dev/settings'],
    ['드라이브에서 이력서 찾아줘', `https://drive.google.com/drive/search?q=${encodeURIComponent('이력서')}`],
    ['다운로드 폴더 열어줘', '/h/Downloads'],
  ])('%s', async (t, url) => {
    const w = world();
    await w.go(t);
    expect(w.opened).toEqual([url]);
  });
  it('설치한 앱이 있으면 앱을, 없으면 웹을 연다', async () => {
    const has = world({ apps: ['KakaoTalk', 'Microsoft PowerPoint'], named: { 계산기: '/System/Applications/Calculator.app' } });
    expect(await has.go('카톡 열어줘')).toBe('카카오톡을 열게요.');
    await has.go('ppt 열어');
    await has.go('계산기 열어줘');
    expect(has.opened).toEqual(['-a KakaoTalk', '-a Microsoft PowerPoint', '/System/Applications/Calculator.app']);
    const no = world();
    await no.go('ppt 열어');
    expect(await no.go('포토샵 열어줘')).toContain('앱이 없어요');
    expect(no.opened).toEqual(['https://powerpoint.cloud.microsoft/']);
  });
  it('두 개를 한 번에', async () => {
    const w = world();
    await w.go('유튜브랑 네이버 열어줘');
    expect(w.opened).toEqual(['https://www.youtube.com/', 'https://www.naver.com/']);
  });
  it('파일은 Finder 에서 보여 주고, 없으면 그렇게 말한다', async () => {
    const w = world({ files: ['Desktop/이력서.pdf', 'Documents/옛 이력서.pdf'] });
    expect(await w.go('내 맥에서 이력서 찾아줘')).toContain('2개 찾았어요. 가장 최근 것은 이력서');
    expect(w.opened).toEqual(['-R /h/Desktop/이력서.pdf']);
    const no = world();
    expect(await no.go('내 맥에서 이력서 찾아줘')).toContain('없어요');
    expect(no.opened).toEqual([]);
    await no.go('이력서 파일 찾아줘');
    expect(no.opened[0]).toContain('drive.google.com');
  });
  it('여는 말이 아니면 랭 화면에 채우기만 하고, 저장·취소를 스스로 하지 않는다', async () => {
    const w = world();
    for (const t of ['내일 3시에 회의 일정 추가해줘', '비트코인이 뭐야', '금요일 치과 일정 취소해줘']) await w.go(t);
    expect(w.opened).toHaveLength(3);
    for (const u of w.opened) expect(u).toMatch(/^https:\/\/rang\.dlacoaud96\.workers\.dev\/#ask=/);
  });
  it('지금 시각처럼 바로 아는 것은 말로 답한다', async () => {
    const w = world();
    expect(await w.go('지금 몇 시야')).toMatch(/시/);
    expect(w.opened).toEqual([]);
  });
});
