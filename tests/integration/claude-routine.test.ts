// PC 가 꺼져 있을 때 Claude 클라우드(루틴)로 맡기기: 고르기, 하루 상한, 개인정보, 호출 실패, 1회용 회신 토큰, 취소·시간 초과
import { answerText, createHarness, json, mockFetch } from '../helpers/harness';
import { expireJobs, nextJobDeadline } from '../../worker/src/claude/jobs';
import { egress } from '../../worker/src/privacy/policy';

const NOW = new Date('2026-12-22T05:00:00Z');
const RUNNER = 'r'.repeat(48);
const FIRE = 'https://api.anthropic.com/v1/claude_code/routines/trig_test1/fire';
const SECRET = 'routine-secret-token';
const ASK = '최신 맥북 에어 리뷰 찾아줘';
const started = () => json({ type: 'routine_fire', claude_code_session_id: 's', claude_code_session_url: 'https://claude.ai/code/session_1' });

async function setup(env: Record<string, string> = {}, respond: () => Response | Promise<Response> = started) {
  const f = mockFetch(() => respond());
  const h = await createHarness({ now: NOW, fetch: f.fn, env: { RANG_RUNNER_TOKEN: RUNNER, CLAUDE_ROUTINE_FIRE_URL: FIRE, CLAUDE_ROUTINE_TOKEN: SECRET, CLAUDE_WAIT_MS: '0', ...env } });
  await h.login();
  /** n 번째 호출이 보낸 질문·회신 주소·토큰 */
  const sent = (n = 0) => JSON.parse((JSON.parse(f.calls[n]!.body) as { text: string }).text) as { question: string; callback_url: string; callback_token: string };
  const reply = (body: unknown, token = sent().callback_token, url = sent().callback_url) => h.request('POST', new URL(url).pathname, body, { Authorization: `Bearer ${token}`, Cookie: '' });
  const jobs = async () => ((await (await h.request('GET', '/api/claude/jobs')).json()) as { data: { id: string; status: string; executor: string; result: string | null; error: string | null; sessionUrl: string | null; sources: { href: string }[] }[] }).data;
  const runnerNext = () => h.request('POST', '/api/claude/runner/next', {}, { Authorization: `Bearer ${RUNNER}` });
  return { h, calls: f.calls, sent, reply, jobs, runnerNext };
}
const hasLink = (ev: { type: string }[]) => ev.some((e) => e.type === 'handoff');

describe('Claude 클라우드 맡기기', () => {
  it('러너가 켜져 있으면 클라우드를 부르지 않는다', async () => {
    const t = await setup();
    await t.runnerNext();
    await t.h.chat(ASK);
    expect(t.calls).toHaveLength(0);
    expect((await t.jobs())[0]).toMatchObject({ executor: 'pc', status: 'queued' });
  });

  it('러너가 꺼져 있으면 루틴을 한 번 부르고, 회신을 받아 저장하고 알린다', async () => {
    const t = await setup();
    const ev = await t.h.chat(ASK);
    expect(answerText(ev)).toContain('아직 찾고 있어요');
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]).toMatchObject({ url: FIRE, method: 'POST' });
    expect(t.calls[0]!.headers.authorization).toBe(`Bearer ${SECRET}`);
    expect(t.sent().question).toMatch(new RegExp(`^지금 시각: .+\n질문: ${ASK}$`));
    expect(t.sent().callback_url).toMatch(/^https:\/\/rang\.example\.test\/api\/claude\/routine\/[^/]+\/result$/);
    expect(t.calls[0]!.body).not.toContain(RUNNER); // 러너 토큰은 루틴에 주지 않는다
    expect((await t.jobs())[0]).toMatchObject({ executor: 'cloud', status: 'running', sessionUrl: 'https://claude.ai/code/session_1' });
    expect(((await (await t.runnerNext()).json()) as { data: unknown }).data).toBeNull(); // PC 가 켜져도 가져가지 않는다
    // DB 에는 토큰 원문이 없다
    const row = await t.h.db.prepare('SELECT * FROM claude_jobs').first<Record<string, unknown>>();
    expect(JSON.stringify(row)).not.toContain(t.sent().callback_token);

    t.h.clock.now = new Date(NOW.getTime() + 5 * 60_000);
    const res = await t.reply({ ok: true, text: '배터리 평이 좋아요.', sources: [{ href: 'https://example.com/r' }, { href: 'javascript:alert(1)' }] });
    expect(res.status).toBe(200);
    const [job] = await t.jobs();
    expect(job).toMatchObject({ status: 'done', result: '배터리 평이 좋아요.' });
    expect(job!.sources.map((s) => s.href)).toEqual(['https://example.com/r']);
    expect(t.h.db.count('notifications')).toBe(1);
    expect((await t.reply({ ok: true, text: '바꿔치기' })).status).toBe(401); // 한 번 쓴 토큰
    expect((await t.jobs())[0]!.result).toBe('배터리 평이 좋아요.');
  });

  it.each([
    ['설정 없음', { CLAUDE_ROUTINE_TOKEN: '' }],
    ['주소가 다름', { CLAUDE_ROUTINE_FIRE_URL: 'https://evil.example/v1/claude_code/routines/trig_a/fire' }],
    ['회신 주소가 https 가 아님', { PUBLIC_BASE_URL: 'http://localhost:5173' }],
    ['데모', { APP_MODE: 'demo' }],
    ['상한 0', { CLAUDE_ROUTINE_DAILY_LIMIT: '0' }],
  ])('%s: 부르지 않고 기존처럼 링크만', async (_n, env) => {
    const t = await setup(env as Record<string, string>);
    const ev = await t.h.chat(ASK);
    expect(t.calls).toHaveLength(0);
    expect(hasLink(ev)).toBe(true);
    expect(await t.jobs()).toHaveLength(0);
  });

  it('하루 상한을 넘으면 링크로 돌아가고, 날이 바뀌면(KST) 다시 된다. 같은 질문이 진행 중이면 새로 부르지 않는다', async () => {
    const t = await setup({ CLAUDE_ROUTINE_DAILY_LIMIT: '2' });
    await t.h.chat(ASK);
    await t.h.chat(ASK);
    expect(t.calls).toHaveLength(1);
    await t.h.chat('최신 갤럭시 탭 리뷰 찾아줘');
    expect(t.calls).toHaveLength(2);
    const ev = await t.h.chat('최신 아이패드 리뷰 찾아줘');
    expect(t.calls).toHaveLength(2);
    expect(hasLink(ev)).toBe(true);
    expect(answerText(ev)).toContain('2번도 다 썼어요');
    const st = ((await (await t.h.request('GET', '/api/claude/status')).json()) as { data: { cloud: unknown } }).data;
    expect(st.cloud).toEqual({ enabled: true, left: 0, limit: 2 });
    t.h.clock.now = new Date('2026-12-22T15:00:01Z'); // KST 12-23 00:00
    await t.h.chat('최신 아이패드 리뷰 찾아줘');
    expect(t.calls).toHaveLength(3);
  });

  it('동시에 두 번 물어도 한 번만 부른다', async () => {
    const t = await setup();
    await Promise.all([t.h.chat(ASK), t.h.chat(ASK)]);
    expect(t.calls).toHaveLength(1);
  });

  it('일반 내용이 아니면 승인 여부와 관계없이 막고 이유를 말한다', async () => {
    for (const s of ['내 카드값 줄이는 방법', '병원 예약하는 법', '월 30만원 적금 추천', '010-1234-5678 누구 번호야', '01012345678 스팸인지', 'hong@example.com 이 누구인지']) {
      expect(egress('claude_routine', s).allowed, s).toBe(false);
    }
    // 사용자가 직접 한 질문은 "내가·우리"가 있어도 보낸다(D-76)
    for (const s of [ASK, '우리 집 근처 맛집', '내가 어디서 출발해야 해?']) expect(egress('claude_routine', s).allowed, s).toBe(true);
    // 저장된 기억은 말과 상관없이 보내지 않는다
    expect(egress('claude_routine', '등촌역', ['memory']).allowed).toBe(false);
    const t = await setup();
    const ev = await t.h.chat('클로드한테 내 보험 갈아타는 방법 찾아달라고 해');
    expect(t.calls).toHaveLength(0);
    expect(answerText(ev)).toContain('Claude 클라우드(으)로 보내지 않았어요');
    const { enqueueCloudJob } = await import('../../worker/src/claude/routine');
    await expect(enqueueCloudJob(t.h.env, t.h.deps, { taskId: 'tk_x', prompt: '내 보험 갈아타기' })).rejects.toThrow('보내지 않았어요');
    expect(await t.jobs()).toHaveLength(0);
  });

  it('크롬이 필요한 말은 클라우드로 보내지 않는다', async () => {
    const t = await setup();
    const ev = await t.h.chat('크롬에서 제주 맛집 찾아봐 줘');
    expect(t.calls).toHaveLength(0);
    expect(answerText(ev)).toContain('PC 의 Claude 가 꺼져 있어서');
  });

  it('호출이 거절되면 실패로 닫고 링크를 준다. 응답 본문과 토큰은 남기지 않는다', async () => {
    const t = await setup({}, () => json({ error: { message: 'SECRET-BODY' } }, 401));
    const ev = await t.h.chat(ASK);
    expect(hasLink(ev)).toBe(true);
    const [job] = await t.jobs();
    expect(job).toMatchObject({ status: 'failed' });
    expect(job!.error).toContain('401');
    expect(answerText(ev) + job!.error).not.toMatch(/SECRET-BODY|routine-secret/);
    expect((await t.reply({ ok: true, text: '늦은 결과' })).status).toBe(401);
    expect(t.h.db.count('notifications')).toBe(0); // 대화에서 이미 알렸다
  });

  it('시간 초과는 시작됐을 수 있으므로 다시 부르지 않고 회신을 기다린다', async () => {
    const t = await setup({}, () => Promise.reject(new DOMException('t', 'TimeoutError')));
    await t.h.chat(ASK);
    expect(t.calls).toHaveLength(1);
    expect((await t.jobs())[0]!.status).toBe('running');
    expect((await t.reply({ ok: true, text: '결과' })).status).toBe(200);
  });

  it('회신 인증: 토큰 없음·틀림·다른 작업·러너 토큰은 401, 너무 크면 413, 형식이 틀리면 400이고 작업은 그대로', async () => {
    const t = await setup();
    await t.h.chat(ASK);
    await t.h.chat('최신 갤럭시 탭 리뷰 찾아줘');
    const path = new URL(t.sent().callback_url).pathname;
    expect((await t.h.request('POST', path, { ok: true, text: 'x' })).status).toBe(401); // 로그인 세션만으로는 안 됨
    for (const bad of ['wrong', RUNNER, SECRET, t.sent(1).callback_token]) expect((await t.reply({ ok: true, text: 'x' }, bad)).status).toBe(401);
    expect((await t.reply({ ok: true, text: 'x' }, t.sent().callback_token, 'https://rang.example.test/api/claude/routine/cj_none/result')).status).toBe(401);
    expect((await t.reply({ ok: true, text: 'x'.repeat(70_000) })).status).toBe(413);
    expect((await t.reply({ text: 'ok 가 없음' })).status).toBe(400);
    const id = (await t.jobs()).find((j) => j.executor === 'cloud')!.id;
    expect((await t.h.request('POST', `/api/claude/runner/${id}/result`, { ok: true, text: 'x' }, { Authorization: `Bearer ${RUNNER}` })).status).toBe(404); // 러너가 클라우드 작업을 닫지 못한다
    expect((await t.jobs()).every((j) => j.status === 'running')).toBe(true);
    expect((await t.reply({ ok: true, text: '정상' })).status).toBe(200);
  });

  it('회신이 없으면 30분 뒤 실패로 닫고, 늦게 온 결과는 상태를 뒤집지 못한다', async () => {
    const t = await setup();
    await t.h.chat(ASK);
    expect(await nextJobDeadline(t.h.env)).toBe(NOW.getTime() + 30 * 60_000 + 1000);
    t.h.clock.now = new Date(NOW.getTime() + 16 * 60_000);
    expect(await expireJobs(t.h.env, t.h.deps)).toBe(0); // PC 의 15분 규칙을 쓰지 않는다
    t.h.clock.now = new Date(NOW.getTime() + 31 * 60_000);
    expect((await t.reply({ ok: true, text: '늦음' })).status).toBe(401); // 토큰도 만료
    expect(await expireJobs(t.h.env, t.h.deps)).toBe(1);
    expect((await t.jobs())[0]).toMatchObject({ status: 'failed', error: 'Claude 클라우드가 30분 안에 결과를 보내지 않음' });
    expect((await t.reply({ ok: true, text: '늦음' })).status).toBe(401);
  });

  it('승인한 작업: 취소하면 회신을 거절하고, 회신이 오면 작업이 끝난다', async () => {
    const t = await setup();
    const { enqueueCloudJob } = await import('../../worker/src/claude/routine');
    const task = async (id: string) => {
      await t.h.db.prepare(`INSERT INTO tasks (id, title, tool, risk, status, plan_json, what, target, reversible, created_at, updated_at) VALUES (?, 't', 'claude_ask', 'A2', 'running', '{}', '', '', '', ?, ?)`).bind(id, NOW.toISOString(), NOW.toISOString()).run();
    };
    await task('tk_a');
    await task('tk_b');
    await enqueueCloudJob(t.h.env, t.h.deps, { taskId: 'tk_a', prompt: '제주 날씨 좋은 달' });
    await enqueueCloudJob(t.h.env, t.h.deps, { taskId: 'tk_b', prompt: '부산 날씨 좋은 달' });
    await expect(enqueueCloudJob(t.h.env, t.h.deps, { taskId: 'tk_c', prompt: '부산 날씨 좋은 달' })).rejects.toThrow('이미 찾고');
    expect((await t.h.request('POST', '/api/tasks/tk_a/cancel')).status).toBe(200);
    expect((await t.reply({ ok: true, text: '늦음' }, t.sent(0).callback_token, t.sent(0).callback_url)).status).toBe(409);
    expect((await t.reply({ ok: true, text: '가을' }, t.sent(1).callback_token, t.sent(1).callback_url)).status).toBe(200);
    const status = async (id: string) => (await t.h.db.prepare('SELECT status FROM tasks WHERE id = ?').bind(id).first<{ status: string }>())!.status;
    expect(await status('tk_a')).toBe('cancelled');
    expect(await status('tk_b')).toBe('done');
  });
});
