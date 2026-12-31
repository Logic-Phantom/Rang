// D-91: 기억·내 자료로 답할 것과 Claude·Gemini 에게 넘길 것을 가른다. 낱말이 겹치는 것만으로는 기억이 답이 아니다.
import { describe, expect, it } from 'vitest';
import { memoryAnswer, onlyIKnow } from '../../worker/src/agent/ask';
import { aboutMeMatch, soundsLikeName } from '../../worker/src/knowledge/knowledge';
import { answerText, createHarness, json, mockFetch } from '../helpers/harness';

const NOW = new Date('2026-12-31T04:54:00Z');
const MEMORIES = [
  '나 커피 안 마셔',
  '우리 집은 등촌역이야',
  '나 땅콩 알레르기 있어',
  '우리 팀장은 김철수야',
  '와이파이 비밀번호는 rang1234',
  '음식물 쓰레기는 화, 목 저녁에 내놓기',
  '정수기 필터는 6개월마다 교체',
  '여권은 안방 서랍에 뒀어',
  '아이유 콘서트 좋아함',
];
async function open(opts: { memories?: string[]; env?: Record<string, string>; fetch?: Parameters<typeof mockFetch>[0] } = {}) {
  const h = await createHarness({ now: NOW, ...(opts.fetch ? { fetch: mockFetch(opts.fetch).fn } : {}), ...(opts.env ? { env: opts.env } : {}) });
  await h.login();
  for (const [i, m] of (opts.memories ?? MEMORIES).entries()) h.db.raw.prepare(`INSERT INTO memories (id, kind, text, source, created_at, updated_at) VALUES (?, 'fact', ?, 'user_said', ?, ?)`).run(`m${i}`, m, NOW.toISOString(), NOW.toISOString());
  const doc = (source: string, title: string, body: string) => h.db.raw.prepare(`INSERT INTO knowledge_docs (id, source, title, url, body, tags, doc_date, hash, fetched_at) VALUES (?, ?, ?, NULL, ?, '', '2026-12-29', 'x', '2026-12-29')`).run(`d${Math.random()}`, source, title, body);
  return { h, doc };
}

describe('기억으로 답한다', () => {
  it.each([
    ['내가 커피 마셔?', '나 커피 안 마셔'],
    ['우리 집 무슨 역이야?', '우리 집은 등촌역이야'],
    ['나 땅콩 먹어도 돼?', '나 땅콩 알레르기 있어'],
    ['우리 팀장 누구야?', '우리 팀장은 김철수야'],
    ['팀장 이름 뭐였지', '우리 팀장은 김철수야'],
    ['와이파이 비밀번호 뭐야', '와이파이 비밀번호는 rang1234'],
    ['음식물 쓰레기 언제 버려?', '음식물 쓰레기는 화, 목 저녁에 내놓기'],
    ['정수기 필터 언제 바꿔야 해?', '정수기 필터는 6개월마다 교체'],
    ['여권 어디 있어?', '여권은 안방 서랍에 뒀어'],
    ['여권 어디에 뒀더라', '여권은 안방 서랍에 뒀어'],
    ['내가 좋아하는 가수 누구야', '아이유 콘서트 좋아함'],
  ])('%s', async (q, want) => {
    const { h } = await open();
    expect(await memoryAnswer(h.env.DB, NOW, q)).toEqual([want]);
  });
});

describe('기억에 낱말만 있고 답은 없다 → 밖에 묻는다', () => {
  it.each([
    '커피 뭐가 맛있어?',
    '커피 하루에 몇 잔까지 마셔도 돼?',
    '커피 언제 처음 들어왔어?',
    '커피 누가 발견했어?',
    '커피가 몸에 나빠?',
    '등촌역 몇 호선이야?',
    '등촌역 어디야?',
    '땅콩 알레르기가 뭐야?',
    '땅콩은 언제 심어?',
    '팀장 역할이 뭐야?',
    '와이파이 7이 뭐야?',
    '음식물 쓰레기 얼마나 나와?',
    '정수기 필터 어디서 만들어?',
    '여권 만드는 데 며칠 걸려?',
    '아이유 콘서트 언제야?',
    '아이유 몇 살이야?',
  ])('%s', async (q) => {
    const { h } = await open();
    expect(await memoryAnswer(h.env.DB, NOW, q)).toEqual([]);
    expect(onlyIKnow(q)).toBe(false);
  });
});

describe('내 자료로 답할 것', () => {
  const setup = async () => {
    const o = await open({ memories: [] });
    for (const n of ['ImJR', 'KeepOn', 'CloudRepo', 'CHIPLY', 'Wearlog', 'strangeRecords', 'dungap']) o.doc('github', n, '매일 아침 자동 게시. Cloudflare Workers 무료 한도 안에서 돌아간다. 데이터베이스는 D1.');
    o.doc('blog', '스프링부트 배포 자동화 정리', '스프링부트 배포 파이프라인을 만든 과정');
    o.doc('portfolio', '포트폴리오', '웹 개발자입니다. 데이터베이스 설계와 자동화를 합니다. 쇼트메이트 — 쇼츠를 만드는 자동화 서비스. 모닝브리프는 아침 소식을 보내는 자동화.');
    return o.h;
  };
  it.each(['ImJR 뭐야', '임제이알 어떻게 됐어', '킵온 어떤 앱이야', '칩플리 뭐야', '웨어로그 설명해줘', '스트레인지 레코즈 뭐야', '둔갑 어디까지 만들었지', '쇼트메이트 뭐야', '모닝브리프가 뭐야', '내가 만든 자동 게시 어떻게 돌아가', '스프링부트 배포 자동화 글'])('내 것: %s', async (q) => {
    expect(await aboutMeMatch((await setup()).env, q)).toBe(true);
  });
  it.each(['오늘 며칠이야', '크리스마스 며칠 남았어', '기본 요금 얼마야', '커피는 뭐가 좋아', '클라우드가 뭐야', '클라우드 무료 한도 얼마야', '데이터베이스가 뭐야', '데이터베이스 설계 방법 알려줘', '스프링부트 배포 방법 알려줘', '스프링부트가 뭐야', '자동화가 뭐야', '이미지를 어떻게 줄여', '매출 계산 어떻게 해', '남북통합 가능성 있어?'])('밖: %s', async (q) => {
    expect(await aboutMeMatch((await setup()).env, q)).toBe(false);
  });
  it('소리만 우연히 같은 흔한 말은 이름이 아니다', () => {
    for (const [t, n] of [['며칠', 'ImJR'], ['모서리', 'ImJR'], ['값은', 'KeepOn'], ['수집을', 'CHIPLY'], ['클라우드', 'CloudRepo'], ['도착', 'AutoDesk'], ['거짓', 'FixedCost']] as const) expect(soundsLikeName(t, n), `${t} ${n}`).toBe(false);
  });
});

describe('넘기는 순서', () => {
  const gemini = { candidates: [{ content: { parts: [{ text: '커피는 산미가 있는 원두가 인기예요.' }] } }] };
  it('기억이 답이 아니면 AI 에게 묻고, 기억 내용은 보내지 않는다', async () => {
    const sent: string[] = [];
    const { h } = await open({ env: { GEMINI_API_KEY: 'k' }, fetch: (c) => (sent.push(c.body), json(gemini)) });
    expect(answerText(await h.chat('커피 뭐가 맛있어?'))).toContain('산미');
    expect(sent.join()).not.toContain('안 마셔');
    sent.length = 0;
    expect(answerText(await h.chat('내가 커피 마셔?'))).toBe('기억해 둔 내용이에요.\n— 나 커피 안 마셔');
    expect(sent).toEqual([]);
  });
  it('나만 아는 것인데 기억에 없으면 지어내게 하지 않고 없다고 말한다', async () => {
    const sent: string[] = [];
    const { h } = await open({ env: { GEMINI_API_KEY: 'k' }, fetch: (c) => (sent.push(c.body), json(gemini)) });
    for (const q of ['내 혈액형 뭐야', '내가 어제 뭐 먹었더라', '우리 집 주소 뭐였지', '회사 와이파이 비번 뭐야']) expect(answerText(await h.chat(q)), q).toContain('기억해 둔 것이 없어요');
    expect(sent).toEqual([]);
  });
  it('밖의 지식을 묻는 말은 나만 아는 것으로 보지 않는다', () => {
    for (const q of ['내가 요즘 잠을 못 자는데 뭐부터 바꿔 볼까?', '우리 나라 수도 어디야', '내 노트북 어떻게 빠르게 해', '한국 전쟁 언제였지']) expect(onlyIKnow(q), q).toBe(false);
  });
});
