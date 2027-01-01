// 질문에 답하는 순서(D-76·D-77): 기억 → PC 의 Claude → 클라우드 Claude → 예비. 2026-12-24 에 실제로 엉뚱하게 답한 대화를 그대로 넣었다
import { answerText, createHarness, fakeAi, json, mockFetch } from '../helpers/harness';
import { finishJob, notifyIfUnread, runnerOnline } from '../../worker/src/claude/jobs';
import type { AiLike } from '../../worker/src/env';

const NOW = new Date('2026-12-24T00:19:00Z'); // KST 09:19
const RUNNER = 'r'.repeat(48);
const FIRE = 'https://api.anthropic.com/v1/claude_code/routines/trig_test1/fire';
const LOGIN_FAIL = 'Failed to authenticate: OAuth session expired and could not be refreshed';
const TRIP = '우리집은 등촌역인데 2시 20분까지서울 송파구 백제고분로33길 31-15 (석촌동) 대성빌딩 2층로 가야해 언제 출발해야해 9호선 탄다고하면';

/** cloud: 루틴이 돌려줄 답(null 이면 회신하지 않음). 부르면 곧바로 회신한다 */
async function setup(opts: { cloud?: string | null; env?: Record<string, string>; ai?: AiLike; fire?: number } = {}) {
  const asked: string[] = [];
  let reply: Promise<unknown> = Promise.resolve();
  const f = mockFetch((c) => {
    if (c.url !== FIRE) throw new Error(`예상하지 못한 호출: ${c.url}`);
    if (opts.fire) return json({}, opts.fire);
    const p = JSON.parse((JSON.parse(c.body) as { text: string }).text) as { question: string; callback_url: string; callback_token: string };
    asked.push(p.question);
    if (opts.cloud !== null) reply = new Promise((r) => setTimeout(r, 30)).then(() => h.request('POST', new URL(p.callback_url).pathname, { ok: true, text: opts.cloud ?? `답 ${asked.length}` }, { Authorization: `Bearer ${p.callback_token}`, Cookie: '' }));
    return json({ claude_code_session_url: 'https://claude.ai/code/session_1' });
  });
  const h = await createHarness({ now: NOW, fetch: f.fn, env: { RANG_RUNNER_TOKEN: RUNNER, CLAUDE_ROUTINE_FIRE_URL: FIRE, CLAUDE_ROUTINE_TOKEN: 'secret', CLAUDE_WAIT_MS: '1500', ...(opts.ai ? { AI: opts.ai } : {}), ...opts.env } });
  await h.login();
  const runner = (body: unknown = {}) => h.request('POST', '/api/claude/runner/next', body, { Authorization: `Bearer ${RUNNER}` });
  const remember = (text: string) => h.db.prepare(`INSERT INTO memories (id, kind, text, source, created_at, updated_at) VALUES (?, 'fact', ?, 'user_said', ?, ?)`).bind(`m${Math.random()}`, text, NOW.toISOString(), NOW.toISOString()).run();
  const say = async (t: string) => {
    h.clock.now = new Date(h.clock.now.getTime() + 20_000);
    const ev = await h.chat(t);
    await reply;
    return ev;
  };
  return { h, asked, runner, remember, say };
}
const chips = (ev: { type: string }[]) => (ev.find((e) => e.type === 'sources') as unknown as { sources: { label: string; href: string | null }[] } | undefined)?.sources ?? [];

describe('PC 가 꺼져 있어도 질문에 답한다', () => {
  it('실제 길 찾기 대화: 바로 Claude 에게 묻고, 이어 말한 정정도 앞 대화와 함께 묻는다', async () => {
    const t = await setup({ cloud: '1시 5분에 출발하세요.' });
    const a = await t.say(TRIP);
    expect(answerText(a)).toBe('1시 5분에 출발하세요.');
    expect(t.asked[0]).toContain('지금 시각: 12월 24일(목) 오전 9시 19분');
    expect(t.asked[0]).toContain('출발지는 등촌역');
    expect(t.asked[0]).not.toMatch(/우리\s*집/); // 집이라는 관계는 보내지 않는다
    expect(chips(a)[0]).toMatchObject({ label: '지도 길찾기', href: expect.stringContaining(encodeURIComponent('등촌역')) });

    const b = await t.say('아니 도착시간이 2시 20분이여애해');
    expect(answerText(b)).not.toContain('기억해 드릴까요');
    expect(t.asked[1]).toMatch(/앞 대화[\s\S]*사용자: .*등촌역[\s\S]*랭: 1시 5분에 출발하세요\.\n질문: 아니 도착시간이 2시 20분이여애해$/);
  });

  it('출발지를 모르면 되묻고, 역 이름만 말해도 이어서 답한다', async () => {
    const t = await setup();
    const a = await t.say('선릉역까지지금 내가 어디서 부터 출발했을때 몇시 몇분에 도착하려면 어케가야해');
    expect(answerText(a)).toContain('어디서 출발하세요?');
    expect(t.asked).toHaveLength(0);
    const b = await t.say('등촌역이야');
    expect(answerText(b)).toBe('답 1');
    expect(t.asked[0]).toMatch(/질문: 선릉역까지.*등촌역에서 출발$/);
    expect(chips(b)[0]!.href).toContain(`destination=${encodeURIComponent('선릉역')}`);
  });

  it('집 근처 역을 기억해 뒀으면 묻지 않고, 어디로 봤는지 말한다', async () => {
    const t = await setup();
    await t.remember('우리 집은 등촌역이야');
    const a = await t.say('집에서 선릉역까지 2시까지 가려면 언제 출발해야 하는지 알려줘');
    expect(answerText(a)).toBe('기억해 둔 집(등촌역)에서 출발하는 것으로 봤어요.\n답 1');
    expect(t.asked[0]).toContain('등촌역에서 선릉역까지');
    expect(t.asked[0]).not.toContain('집');
    expect(t.h.db.count('tasks')).toBe(0); // 알림으로 잘못 알아듣지 않는다
  });

  it.each(['삼전역은 삼성전자역이야?', '블랙홀은 왜 검은색이야?', '내가 요즘 잠을 못 자는데 뭐부터 바꿔 볼까?', '아내 선물 추천해줘'])('일반 질문: %s', async (q) => {
    const t = await setup();
    expect(answerText(await t.say(q))).toBe('답 1');
    expect(t.asked[0]).toContain(`질문: ${q}`);
  });

  it.each([
    '등촌역 주변에 오늘 문연 가게 체크 해 봐',
    '등촌역 근처 지금 영업하는 약국',
    '오늘 문 여는 빵집 어디야',
    '이마트 가양점 오늘 영업해?',
    '지금 환율 확인해줘',
    '어제 손흥민 경기 결과',
    '9호선 지금 지연됐는지 봐줘',
    '강서구 이번 주 행사 확인해봐',
    '아이폰 가격 조회해줘',
  ])('지금 정보는 웹에서 찾아 답한다(D-96): %s', async (q) => {
    const t = await setup({ cloud: '찾은 답' });
    expect(answerText(await t.say(q))).toBe('찾은 답');
    expect(t.asked[0]).toMatch(new RegExp(`질문: ${q.replace(/[?]/g, '\\?')}$`));
  });

  it('지금 정보라는 것을 Claude 에게 알리고, 못 물으면 지어내지 않는다(D-96)', async () => {
    const q = '등촌역 주변에 오늘 문연 가게 체크 해 봐';
    const t = await setup();
    await t.say(q);
    expect(t.asked[0]).toContain('웹에서 찾아 확인한다');
    await t.say('블랙홀은 왜 검은색이야?');
    expect(t.asked[1]).not.toContain('웹에서 찾아 확인한다');
    // 클라우드도 못 쓰고 Gemini 키만 있을 때: Gemini 를 부르면 mockFetch 가 실패시킨다
    const off = await setup({ env: { CLAUDE_ROUTINE_TOKEN: '', GEMINI_API_KEY: 'k' } });
    const ev = await off.say(q);
    expect(answerText(ev)).toContain('지어내지 않고');
    expect(chips(ev)[0]!.href).toContain('search.naver.com');
  });

  it('개인정보 규칙에 막힌 말은 보내지 않고 이유를 말한다(D-96)', async () => {
    const t = await setup();
    const ev = await t.say('오늘 문 여는 병원 어디야');
    expect(answerText(ev)).toContain('생활 정보가 있어');
    expect(t.asked).toEqual([]);
    expect(JSON.stringify(ev)).not.toContain(encodeURIComponent('병원'));
  });

  it('내 자료를 확인해 달라는 말은 밖에 묻지 않는다(D-96)', async () => {
    const t = await setup();
    for (const q of ['내일 일정 확인해줘', '고정비 확인해줘', '청약 체크해줘', '내 할 일 확인해봐']) await t.say(q);
    expect(t.asked).toEqual([]);
  });

  it('"클로드한테 물어봐"만 말하면 바로 앞 질문을 묻는다', async () => {
    const t = await setup();
    await t.remember('화장실 청소는 주 1회');
    expect(answerText(await t.say('화장실 청소 언제 해?'))).toContain('주 1회');
    expect(t.asked).toHaveLength(0);
    await t.say('클로드한테 물어봐');
    expect(t.asked[0]).toMatch(/질문: 화장실 청소 언제 해\?$/);
    expect(t.asked[0]).not.toContain('주 1회'); // 기억 내용은 앞 대화로도 나가지 않는다
  });
});

describe('기억이 먼저', () => {
  it('기억에 답이 있으면 밖에 묻지 않고, 낱말만 겹치면 Claude 에게 묻는다', async () => {
    const t = await setup();
    await t.remember('집안일 분담(남편): 화장실 전체 청소 주 1회, 쓰레기·분리수거는 배출일에 맞춰.');
    await t.remember('집안일 공동 담당: 로봇청소기 주 3~5회, 대청소 매월 첫째 주 토요일 아침.');
    for (const q of ['화장실 청소 누가 해?', '쓰레기 누가 버려?', '대청소 언제야?']) expect(answerText(await t.say(q)), q).toMatch(/^기억해 둔 내용이에요\.\n— 집안일/);
    expect(t.asked).toHaveLength(0);
    const out = ['로봇청소기 추천해줘', '로봇청소기 언제 나왔어?', '토요일에 뭐 하지?', '화장실 청소 어떻게 하면 쉬워?'];
    for (const q of out) expect(answerText(await t.say(q)), q).toMatch(/^답 \d$/);
    expect(t.asked).toHaveLength(out.length);
    expect(t.asked.join('\n')).not.toMatch(/분담|공동 담당/);
  });
});

describe('보내지 않는 것', () => {
  it('금액·생활·번호가 섞이면 클라우드를 부르지 않고 예비 AI 와 직접 묻는 링크로 답한다', async () => {
    const { ai } = fakeAi([{ response: '비교해 보세요.' }]);
    const t = await setup({ ai });
    const ev = await t.say('월 30만원 적금 어떤 게 좋아?');
    expect(t.asked).toHaveLength(0);
    expect(answerText(ev)).toBe('비교해 보세요.');
    expect(ev.some((e) => e.type === 'handoff')).toBe(true);
  });

  it('랭 자료로 답한 내용과 개인 정보가 든 말은 앞 대화에서 빠진다', async () => {
    const t = await setup();
    await t.say('내 카드값 줄이는 방법 뭐가 있어?');
    await t.say('내 번호는 010-1234-5678 이야');
    await t.say('광합성은 왜 필요해?');
    expect(t.asked.at(-1)).toMatch(/질문: 광합성은 왜 필요해\?$/);
    expect(t.asked.join('\n')).not.toMatch(/카드값|010-1234/);
  });

  it('인사·짧은 대답에는 클라우드를 쓰지 않는다', async () => {
    const { ai } = fakeAi([{ response: '안녕하세요.' }, { response: '네.' }]);
    const t = await setup({ ai });
    await t.say('안녕');
    await t.say('고마워!');
    expect(t.asked).toHaveLength(0);
  });
});

describe('PC 의 Claude 를 쓸 수 없으면 클라우드로 넘긴다', () => {
  it('러너가 켜져 있는데 일을 가져가지 않으면 줄에서 빼고 클라우드에 묻는다', async () => {
    const t = await setup();
    t.h.clock.now = new Date(NOW.getTime() + 20_000);
    await t.runner();
    expect(answerText(await t.h.chat('블랙홀은 왜 검은색이야?'))).toBe('답 1');
    expect(t.h.db.count('claude_jobs', `executor = 'pc' AND status = 'cancelled'`)).toBe(1);
  });

  it('로그인 만료로 실패하면 클라우드로 답하고, 다음 질문부터 PC 를 건너뛴다. 알림은 한 번', async () => {
    const t = await setup();
    t.h.clock.now = new Date(NOW.getTime() + 20_000);
    await t.runner();
    const chat = t.h.chat('블랙홀은 왜 검은색이야?');
    let id = '';
    for (let i = 0; i < 40 && !id; i++) {
      id = ((await (await t.runner()).json()) as { data: { id: string } | null }).data?.id ?? '';
      if (!id) await new Promise((r) => setTimeout(r, 10));
    }
    await t.h.request('POST', `/api/claude/runner/${id}/result`, { ok: false, error: LOGIN_FAIL }, { Authorization: `Bearer ${RUNNER}` });
    expect(answerText(await chat)).toBe('답 1');
    await t.runner(); // 옛 러너는 만료를 모르고 계속 묻는다
    expect(await runnerOnline(t.h.env, t.h.deps.now())).toMatchObject({ online: false, problem: 'login' });
    expect(answerText(await t.h.chat('하늘은 왜 파래?'))).toBe('답 2');
    expect(t.h.db.count('claude_jobs', `executor = 'pc'`)).toBe(1);
    expect(t.h.db.count('notifications', `body LIKE '%로그인이 만료%'`)).toBe(1);
  });

  it('러너가 만료를 알리면 일을 주지 않고, 다시 로그인하면 풀린다', async () => {
    const t = await setup();
    await t.runner({ ready: true });
    expect((await runnerOnline(t.h.env, t.h.deps.now())).online).toBe(true);
    for (let i = 0; i < 3; i++) await t.runner({ ready: false });
    expect(await runnerOnline(t.h.env, t.h.deps.now())).toMatchObject({ online: false, problem: 'login' });
    expect(t.h.db.count('notifications')).toBe(1);
    await t.runner({ ready: true });
    expect(await runnerOnline(t.h.env, t.h.deps.now())).toMatchObject({ online: true, problem: null });
  });

  it('클라우드도 안 되면 이동 시간을 지어내지 않고 지도와 링크를 준다', async () => {
    const t = await setup({ fire: 429 });
    const ev = await t.say('등촌역에서 선릉역까지 얼마나 걸려?');
    expect(answerText(ev)).toContain('이동 시간을 확인하지 못했어요');
    expect(chips(ev)[0]!.label).toBe('지도 길찾기');
    expect(ev.some((e) => e.type === 'handoff')).toBe(true);
  });
});

describe('화면이 꺼져 답을 못 본 경우', () => {
  it('대화에 답이 남지 않았으면 알림으로 보내고, 이미 보여 줬으면 보내지 않는다', async () => {
    const t = await setup();
    await t.say('블랙홀은 왜 검은색이야?');
    const shown = await t.h.db.prepare(`SELECT id FROM claude_jobs`).first<{ id: string }>();
    expect(await notifyIfUnread(t.h.env, t.h.deps, shown!.id)).toBe(false);
    await t.h.db.prepare(`INSERT INTO claude_jobs (id, mode, prompt, status, created_at, claimed_at, executor, origin) VALUES ('cj_lost', 'web', 'q', 'running', ?, ?, 'cloud', 'chat')`).bind(t.h.clock.now.toISOString(), t.h.clock.now.toISOString()).run();
    await finishJob(t.h.env, t.h.deps, 'cj_lost', { ok: true, text: '보지 못한 답' }, 'cloud');
    expect(t.h.db.count('notifications')).toBe(0);
    expect(await notifyIfUnread(t.h.env, t.h.deps, 'cj_lost')).toBe(true);
    expect(t.h.db.count('notifications')).toBe(1);
  });
});
