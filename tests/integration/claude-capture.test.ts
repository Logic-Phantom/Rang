// 작업함에서 바로 맡기기(D-66): 빠른 요약(클라우드)·원문 정독(PC 대기열), 순서, 상한, 개인정보, 만료, 취소
import { createHarness, json, mockFetch } from '../helpers/harness';
import { expireJobs, nextJobDeadline } from '../../worker/src/claude/jobs';
import { CAPTURE_QUEUE_MAX, CAPTURE_TTL_MS } from '../../worker/src/claude/capture';

const NOW = new Date('2026-12-23T05:00:00Z');
const RUNNER = 'r'.repeat(48);
const auth = { Authorization: `Bearer ${RUNNER}` };
const CLOUD = { CLAUDE_ROUTINE_FIRE_URL: 'https://api.anthropic.com/v1/claude_code/routines/trig_test1/fire', CLAUDE_ROUTINE_TOKEN: 'routine-secret-token' };
type Job = { id: string; status: string; executor: string; origin: string; prompt: string; error: string | null; waitUntil: string | null };

async function setup(env: Record<string, string> = {}) {
  const f = mockFetch(() => json({ claude_code_session_url: 'https://claude.ai/code/session_1' }));
  const h = await createHarness({ now: NOW, fetch: f.fn, env: { RANG_RUNNER_TOKEN: RUNNER, CLAUDE_WAIT_MS: '0', ...env } });
  await h.login();
  const send = async (prompt: string, how: string) => {
    const res = await h.request('POST', '/api/claude/jobs', { prompt, how });
    const body = (await res.json()) as { data?: Job; error?: { message: string } };
    return { status: res.status, job: body.data!, message: body.error?.message ?? '' };
  };
  const next = async () => ((await (await h.request('POST', '/api/claude/runner/next', {}, auth)).json()) as { data: { id: string; prompt: string; deep: boolean } | null }).data;
  const finish = (id: string, text = '다 읽었어요.') => h.request('POST', `/api/claude/runner/${id}/result`, { ok: true, text }, auth);
  const jobs = async () => ((await (await h.request('GET', '/api/claude/jobs')).json()) as { data: Job[] }).data;
  const later = (ms: number) => (h.clock.now = new Date(NOW.getTime() + ms));
  return { h, calls: f.calls, send, next, finish, jobs, later };
}

describe('작업함에서 맡기기', () => {
  it('원문 정독은 PC 가 꺼져 있어도 쌓이고, 켜지면 오래된 것부터 하나씩 처리한다', async () => {
    const t = await setup(CLOUD);
    const a = await t.send('https://example.com/a 정리해 줘', 'deep');
    t.later(60_000);
    const b = await t.send('https://example.com/b', 'deep');
    expect(a.job).toMatchObject({ status: 'queued', executor: 'pc', origin: 'capture', waitUntil: new Date(NOW.getTime() + CAPTURE_TTL_MS).toISOString() });
    expect(t.calls).toHaveLength(0); // 클라우드로 몰래 보내지 않는다
    t.later(5 * 3600_000); // 30분이 훨씬 지난 뒤 PC 가 켜짐
    expect(await expireJobs(t.h.env, t.h.deps)).toBe(0);
    expect(await t.next()).toMatchObject({ id: a.job.id, deep: true });
    expect(await t.next()).toBeNull(); // 하나가 끝나기 전에는 다음을 주지 않는다
    expect((await t.finish(a.job.id)).status).toBe(200);
    expect(t.h.db.count('notifications')).toBe(1);
    expect((await t.next())!.id).toBe(b.job.id);
  });

  it('쌓인 정독이 있어도 대화 질문이 먼저 들어간다', async () => {
    const t = await setup();
    await t.send('https://example.com/a', 'deep');
    await t.send('https://example.com/b', 'deep');
    expect((await t.next())!.deep).toBe(true);
    await t.h.chat('최신 맥북 에어 리뷰 찾아줘');
    expect(await t.next()).toMatchObject({ prompt: expect.stringMatching(/질문: 최신 맥북 에어 리뷰 찾아줘$/), deep: false });
  });

  it('기다린 시간이 짧아도 작업함에서 맡긴 일은 끝나면 알린다', async () => {
    const t = await setup();
    const { job } = await t.send('https://example.com/a', 'deep');
    await t.next();
    t.later(30_000);
    await t.finish(job.id);
    expect(t.h.db.count('notifications')).toBe(1);
  });

  it('7일이 지나면 닫고 알린다. 다음 확인 시각도 그때다', async () => {
    const t = await setup();
    await t.send('https://example.com/a', 'deep');
    expect(await nextJobDeadline(t.h.env)).toBe(NOW.getTime() + CAPTURE_TTL_MS + 1000);
    t.later(CAPTURE_TTL_MS + 1000);
    expect(await expireJobs(t.h.env, t.h.deps)).toBe(1);
    expect((await t.jobs())[0]).toMatchObject({ status: 'expired', error: 'PC 가 7일 동안 켜지지 않아 닫음', waitUntil: null });
    expect(t.h.db.count('notifications')).toBe(1);
  });

  it('같은 글은 한 번만 세우고, 줄이 차면 더 받지 않는다', async () => {
    const t = await setup();
    const first = await t.send('https://example.com/0', 'deep');
    expect((await t.send('https://example.com/0', 'deep')).job.id).toBe(first.job.id);
    for (let i = 1; i < CAPTURE_QUEUE_MAX; i++) await t.send(`https://example.com/${i}`, 'deep');
    const over = await t.send('https://example.com/over', 'deep');
    expect(over.status).toBe(409);
    expect(over.message).toContain('20개');
    expect(t.h.db.count('claude_jobs')).toBe(CAPTURE_QUEUE_MAX);
  });

  it('빠른 요약은 클라우드로만 가고 하루 횟수를 함께 쓴다', async () => {
    const t = await setup({ ...CLOUD, CLAUDE_ROUTINE_DAILY_LIMIT: '1' });
    await t.next(); // PC 가 켜져 있어도 고른 방식대로
    const q = await t.send('https://example.com/a 요약', 'quick');
    expect(q.job).toMatchObject({ status: 'running', executor: 'cloud', origin: 'capture' });
    expect(t.calls).toHaveLength(1);
    const over = await t.send('https://example.com/b 요약', 'quick');
    expect(over.status).toBe(409);
    expect(over.message).toContain('1번을 다 썼어요');
    expect(t.calls).toHaveLength(1);
    t.later(31 * 60_000);
    await expireJobs(t.h.env, t.h.deps); // 회신이 없으면 실패로 닫고 알린다
    expect((await t.jobs())[0]!.status).toBe('failed');
    expect(t.h.db.count('notifications')).toBe(1);
  });

  it('개인정보 정책: 클라우드는 일반 내용만, PC 는 식별 번호를 가리고 인증 정보는 저장도 하지 않는다', async () => {
    const t = await setup(CLOUD);
    const cloud = await t.send('내 보험 계약 정리해 줘', 'quick');
    expect(cloud.status).toBe(409);
    expect(cloud.message).toContain('Claude 클라우드(으)로 보내지 않았어요');
    expect((await t.send('비밀번호: hunter2abc 로 로그인해서 읽어 줘', 'deep')).status).toBe(409);
    expect(t.h.db.count('claude_jobs')).toBe(0);
    expect(t.calls).toHaveLength(0);
    const masked = await t.send('900101-1234567, 010-1234-5678, me@example.com 이 들어간 양식 설명 찾아 줘', 'deep');
    expect(masked.job.prompt).not.toMatch(/1234567|5678|me@example/);
    expect(masked.job.prompt).toContain('양식 설명 찾아 줘');
  });

  it('설정이 없으면 이유를 알려 준다', async () => {
    const t = await setup({ RANG_RUNNER_TOKEN: '' });
    expect((await t.send('https://example.com/a', 'deep')).message).toContain('PC 러너가 아직 설정되지 않았어요');
    expect((await t.send('https://example.com/a', 'quick')).message).toContain('설정되지 않았어요');
    expect((await t.send('https://example.com/a', 'chrome')).status).toBe(400);
    expect((await t.send(' ', 'deep')).status).toBe(400);
  });

  it('취소하면 줄에서 빠지고 결과를 받지 않는다. 승인 카드에서 온 일은 여기서 취소하지 못한다', async () => {
    const t = await setup();
    const { job } = await t.send('https://example.com/a', 'deep');
    await t.next();
    expect((await t.h.request('POST', `/api/claude/jobs/${job.id}/cancel`)).status).toBe(200);
    expect((await t.finish(job.id)).status).toBe(409);
    expect((await t.h.request('POST', `/api/claude/jobs/${job.id}/cancel`)).status).toBe(409);
    await t.h.chat('최신 맥북 에어 리뷰 찾아줘');
    const chat = (await t.jobs()).find((j) => j.origin === 'chat')!;
    expect((await t.h.request('POST', `/api/claude/jobs/${chat.id}/cancel`)).status).toBe(404);
  });

  it('로그인하지 않으면 맡기거나 취소하지 못한다', async () => {
    const h = await createHarness({ now: NOW, env: { RANG_RUNNER_TOKEN: RUNNER } });
    expect((await h.request('POST', '/api/claude/jobs', { prompt: 'https://example.com', how: 'deep' })).status).toBe(401);
    expect((await h.request('POST', '/api/claude/jobs', { prompt: 'https://example.com', how: 'deep' }, auth)).status).toBe(401);
    expect((await h.request('POST', '/api/claude/jobs/cj_x/cancel')).status).toBe(401);
  });
});
