// 랭 → Claude 맡기기(D-28): 꺼져 있으면 링크만, 켜져 있으면 웹은 바로 묻고 대화에 답함, 크롬은 승인 → 줄 → 러너 → 결과·알림, 만료·취소·인증
import { answerText, createHarness } from '../helpers/harness';

const NOW = new Date('2026-12-16T05:00:00Z');
const TOKEN = 'r'.repeat(48);
const auth = { Authorization: `Bearer ${TOKEN}` };

async function setup(env: Record<string, string> = {}) {
  const h = await createHarness({ now: NOW, env: { RANG_RUNNER_TOKEN: TOKEN, ...env } });
  await h.login();
  const next = () => h.request('POST', '/api/claude/runner/next', {}, auth);
  return { h, next };
}
type Card = { task: { id: string; risk: string; status: string } };
const cardOf = (ev: { type: string }[]) => ev.find((e) => e.type === 'approval') as unknown as Card | undefined;
const linkOf = (ev: { type: string }[]) => ev.find((e) => e.type === 'handoff') as unknown as { links: { href: string }[] } | undefined;

describe('Claude 맡기기', () => {
  it('러너가 꺼져 있으면 카드 없이 claude.ai 링크만', async () => {
    const { h } = await setup();
    const ev = await h.chat('클로드한테 아이폰 17 출시일 찾아달라고 해');
    expect(cardOf(ev)).toBeUndefined();
    expect(answerText(ev)).toContain('PC 의 Claude 가 꺼져 있어서');
    expect(linkOf(ev)!.links[0]!.href).toContain('https://claude.ai/new?q=');
    expect(h.db.count('tasks')).toBe(0);
  });

  it('켜져 있으면 승인 없이 바로 Claude 에게 묻고 대화에 답한다(알림은 따로 안 보냄)', async () => {
    const { h, next } = await setup({ CLAUDE_WAIT_MS: '3000' });
    expect(((await (await next()).json()) as { data: unknown }).data).toBeNull(); // 켜져 있음 신호
    // 러너 흉내: 일이 생기면 가져가 결과를 돌려준다
    const runner = (async () => {
      for (let i = 0; i < 60; i++) {
        const job = ((await (await next()).json()) as { data: { id: string; mode: string; prompt: string } | null }).data;
        if (job) {
          expect(job.mode).toBe('web');
          expect(job.prompt).toMatch(/^지금 시각: .+\n질문: 최신 맥북 에어 리뷰 찾아줘$/);
          const res = await h.request('POST', `/api/claude/runner/${job.id}/result`, { ok: true, text: '배터리가 좋다는 평이 많아요.\n\n출처:\n- https://example.com/r', sources: [{ label: '리뷰', href: 'https://example.com/r' }, { href: 'http://insecure.example.com' }, { href: 'javascript:alert(1)' }] }, auth);
          expect(res.status).toBe(200);
          expect(((await (await next()).json()) as { data: unknown }).data).toBeNull(); // 같은 일을 두 번 주지 않음
          return job.id;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error('no job');
    })();
    const ev = await h.chat('최신 맥북 에어 리뷰 찾아줘');
    const jobId = await runner;
    expect(cardOf(ev)).toBeUndefined();
    const text = answerText(ev);
    expect(text).toContain('배터리가 좋다는 평');
    expect(text).not.toContain('출처:'); // 출처는 칩으로
    const src = ev.find((e) => e.type === 'sources') as unknown as { sources: { href: string }[] };
    expect(src.sources.map((s) => s.href)).toEqual(['https://example.com/r']); // https 만
    expect(h.db.count('notifications')).toBe(0); // 대화에 이미 답함
    expect(h.db.count('tasks')).toBe(0);
    const jobs = ((await (await h.request('GET', '/api/claude/jobs')).json()) as { data: { id: string; status: string }[] }).data;
    expect(jobs[0]).toMatchObject({ id: jobId, status: 'done' });
    expect(answerText(await h.chat('클로드 결과 어떻게 됐어?'))).toContain('배터리가 좋다는 평');
    expect((await h.request('POST', `/api/claude/runner/${jobId}/result`, { ok: true, text: 'x' }, auth)).status).toBe(409);
  });

  it('일반 지식 질문도 켜져 있으면 Claude 로, 시간 안에 못 끝나면 끝날 때 알림', async () => {
    const { h, next } = await setup({ CLAUDE_WAIT_MS: '0' });
    await next();
    const ev = await h.chat('블랙홀은 왜 검은색이야?');
    expect(answerText(ev)).toContain('아직 찾고 있어요');
    const job = ((await (await next()).json()) as { data: { id: string; prompt: string } }).data;
    expect(job.prompt).toMatch(/질문: 블랙홀은 왜 검은색이야\?$/);
    h.clock.now = new Date(NOW.getTime() + 3 * 60_000); // 대화가 기다린 시간 뒤에 끝남
    await h.request('POST', `/api/claude/runner/${job.id}/result`, { ok: true, text: '빛도 빠져나오지 못해서예요.' }, auth);
    expect(h.db.count('notifications')).toBe(1);
  });

  it('크롬·로그인된 계정을 말하면 A3(실제 크롬) 카드', async () => {
    const { h, next } = await setup();
    await next();
    const card = cardOf(await h.chat('크롬에서 로그인된 내 계정으로 주문 내역 찾아봐 줘'));
    expect(card?.task.risk).toBe('A3');
    await h.request('POST', `/api/tasks/${card!.task.id}/approve`);
    const job = ((await (await next()).json()) as { data: { mode: string } }).data;
    expect(job.mode).toBe('chrome');
  });

  it('러너 토큰이 틀리면 401, 세션 쿠키로는 못 들어온다', async () => {
    const { h } = await setup();
    expect((await h.request('POST', '/api/claude/runner/next', {}, { Authorization: 'Bearer wrong' })).status).toBe(401);
    expect((await h.request('POST', '/api/claude/runner/next', {})).status).toBe(401);
    const off = await createHarness({ now: NOW });
    expect((await off.request('POST', '/api/claude/runner/next', {}, auth)).status).toBe(401); // 토큰 미설정이면 기능 꺼짐
  });

  it('30분 안에 아무도 안 가져가면 만료·작업 실패·알림, 취소한 일은 결과를 받지 않는다', async () => {
    const { h, next } = await setup();
    await next();
    const a = cardOf(await h.chat('크롬에서 제주 맛집 찾아봐 줘'))!;
    await h.request('POST', `/api/tasks/${a.task.id}/approve`);
    h.clock.now = new Date(NOW.getTime() + 31 * 60_000);
    const { expireJobs } = await import('../../worker/src/claude/jobs');
    expect(await expireJobs(h.env, h.deps)).toBe(1);
    const tasks = ((await (await h.request('GET', '/api/tasks')).json()) as { data: { id: string; status: string }[] }).data;
    expect(tasks.find((t) => t.id === a.task.id)!.status).toBe('failed');
    expect(h.db.count('notifications')).toBe(1);
    // 취소
    await next();
    const b = cardOf(await h.chat('크롬에서 부산 호텔 리뷰 찾아봐 줘'))!;
    await h.request('POST', `/api/tasks/${b.task.id}/approve`);
    const job = ((await (await next()).json()) as { data: { id: string } }).data;
    await h.request('POST', `/api/tasks/${b.task.id}/cancel`);
    expect((await h.request('POST', `/api/claude/runner/${job.id}/result`, { ok: true, text: '맑음' }, auth)).status).toBe(409);
  });
});
