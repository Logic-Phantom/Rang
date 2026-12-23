// 시스템 점검(D-69): 근거가 없거나 오래됐으면 정상으로 적지 않는다. 점검은 읽기만 한다.
import { kstDay } from '../../worker/src/lib/time';
import { noteConnector } from '../../worker/src/hub/note';
import { lastDiagnostics, runDiagnostics } from '../../worker/src/diag/selfcheck';
import { putSetting } from '../../worker/src/lib/kv';
import { encryptSecret } from '../../worker/src/security/crypto';
import { connectCalendar, fakeGcal, GCAL_ENV } from '../helpers/fakeGcal';
import { createHarness, json, mockFetch } from '../helpers/harness';

const NOW = new Date('2026-12-15T00:00:00Z');
const DAY = 86400_000;
type H = Awaited<ReturnType<typeof createHarness>>;
const check = async (h: H, key: string, mode: 'quick' | 'full' = 'quick') => (await runDiagnostics(h.env, h.deps, mode)).checks.find((c) => c.key === key)!;
const GH_ENV = { RANG_DISPATCH_TOKEN: 'gh-test-token', RANG_WORKFLOWS: JSON.stringify([{ key: 'a', label: '가', repo: 'o/a', workflow: 'a.yml' }, { key: 'b', label: '나', repo: 'o/b', workflow: 'b.yml' }]) };

async function kakao(h: H, leftDays: number) {
  const tokens = { access: 'kakao-access', refresh: 'kakao-refresh', accessExp: NOW.toISOString(), refreshExp: new Date(NOW.getTime() + leftDays * DAY).toISOString() };
  await putSetting(h.db, 'kakao.tokens', await encryptSecret({ current: h.env.RANG_ENCRYPTION_KEY }, JSON.stringify(tokens)), NOW);
}
const sent = (h: H) => h.db.raw.exec(`INSERT INTO notifications (id, body, created_at, kakao_accepted) VALUES ('n1', 'x', '${new Date(NOW.getTime() - DAY).toISOString()}', 1)`);

describe('카카오', () => {
  it('만료됐으면 끊김, 2주 안이면 주의, 보낸 기록이 없으면 확인 안 됨, 있으면 정상', async () => {
    const h = await createHarness({ now: NOW });
    expect((await check(h, 'kakao')).state).toBe('disconnected');
    await kakao(h, -1);
    const expired = await check(h, 'kakao');
    expect(expired.state).toBe('disconnected');
    expect(expired.detail).toContain(kstDay(new Date(NOW.getTime() - DAY)));
    await kakao(h, 10);
    expect((await check(h, 'kakao')).state).toBe('degraded');
    await kakao(h, 50);
    expect((await check(h, 'kakao')).state).toBe('unknown');
    await sent(h);
    expect(await check(h, 'kakao')).toMatchObject({ state: 'healthy', lastOkAt: new Date(NOW.getTime() - DAY).toISOString() });
    await putSetting(h.db, 'kakao.last_error', { at: new Date(NOW.getTime() - 5 * DAY).toISOString(), status: 401, detail: 'x' }, NOW);
    expect((await check(h, 'kakao')).state).toBe('degraded');
  });

  it('푸시 기기가 없으면 카카오가 끊겼을 때 받을 곳이 없다고 알린다', async () => {
    const h = await createHarness({ now: NOW, env: { VAPID_PUBLIC_KEY: 'p', VAPID_PRIVATE_KEY: 'k' } });
    await kakao(h, 50);
    expect((await check(h, 'push')).detail).toContain('카카오로만');
    await kakao(h, -1);
    expect((await check(h, 'push')).detail).toContain('받을 곳이 없음');
  });
});

describe('GitHub', () => {
  it('토큰만 있으면 정상이 아니다. 24시간 안의 성공만 정상이고 오래되면 확인 안 됨', async () => {
    const h = await createHarness({ now: NOW, env: GH_ENV });
    expect((await check(h, 'github')).state).toBe('unknown');
    await noteConnector(h.env, NOW, 'github_actions', true);
    expect(await check(h, 'github')).toMatchObject({ state: 'healthy', lastOkAt: NOW.toISOString() });
    h.clock.now = new Date(NOW.getTime() + 25 * 3600_000);
    expect(await check(h, 'github')).toMatchObject({ state: 'unknown', lastOkAt: NOW.toISOString() });
    await noteConnector(h.env, h.clock.now, 'github_actions', false, 'HTTP 401');
    expect((await check(h, 'github')).state).toBe('degraded');
  });

  it('전체 점검은 대상마다 GET 으로 확인하고 일부 실패·전부 실패·연결 오류를 나눈다', async () => {
    const run = async (a: number, b: number) => {
      const m = mockFetch((c) => {
        const s = c.url.includes('/o/a/') ? a : b;
        if (!s) throw new Error('network');
        return json({ workflow_runs: [] }, s);
      });
      const h = await createHarness({ now: NOW, env: GH_ENV, fetch: m.fn });
      const d = await runDiagnostics(h.env, h.deps, 'full');
      expect(m.calls.every((c) => c.method === 'GET')).toBe(true);
      expect(JSON.stringify(d)).not.toContain('gh-test-token');
      return d.checks.find((c) => c.key === 'github')!;
    };
    expect((await run(200, 200)).state).toBe('healthy');
    const part = await run(200, 403);
    expect(part.state).toBe('degraded');
    expect(part.detail).toContain('나(HTTP 403)');
    expect((await run(401, 404)).state).toBe('error');
    expect((await run(0, 0)).state).toBe('unknown');
  });
});

describe('캘린더', () => {
  it('연결 정보만 있으면 확인 안 됨. 전체 점검은 읽기만 하고 제목을 남기지 않는다', async () => {
    const g = fakeGcal([{ id: 'e1', etag: '"1"', summary: '비밀약속', start: { dateTime: '2026-12-15T10:30:00+09:00' }, end: { dateTime: '2026-12-15T11:30:00+09:00' } }]);
    const h = await createHarness({ now: NOW, env: GCAL_ENV, fetch: g.fn });
    await h.login();
    await connectCalendar(h);
    h.db.raw.exec('DELETE FROM connector_state');
    expect((await check(h, 'calendar')).state).toBe('unknown');
    const d = await runDiagnostics(h.env, h.deps, 'full');
    expect(d.checks.find((c) => c.key === 'calendar')).toMatchObject({ state: 'healthy', lastOkAt: NOW.toISOString() });
    expect(JSON.stringify(await lastDiagnostics(h.env))).not.toContain('비밀약속');
    expect(g.state.posts + g.state.patches + g.state.deletes).toBe(0);
    expect((await check(h, 'calendar')).state).toBe('healthy');
  });
});

describe('Claude 클라우드와 AI 사용량', () => {
  const ROUTINE = { CLAUDE_ROUTINE_TOKEN: 'routine-test-token', CLAUDE_ROUTINE_FIRE_URL: 'https://api.anthropic.com/v1/claude_code/routines/trig_test/fire' };
  it('루틴은 부르지 않고 기록으로만 판단한다', async () => {
    const m = mockFetch(() => json({}));
    const h = await createHarness({ now: NOW, env: ROUTINE, fetch: m.fn });
    expect((await check(h, 'claude_routine')).state).toBe('unknown');
    const job = (id: string, status: string, min: number, error: string | null) =>
      h.db.raw.exec(`INSERT INTO claude_jobs (id, mode, prompt, status, error, created_at, finished_at, executor) VALUES ('${id}', 'web', 'x', '${status}', ${error ? `'${error}'` : 'NULL'}, '${new Date(NOW.getTime() + min * 60_000).toISOString()}', '${NOW.toISOString()}', 'cloud')`);
    job('j1', 'done', 0, null);
    expect(await check(h, 'claude_routine')).toMatchObject({ state: 'healthy', lastOkAt: NOW.toISOString() });
    job('j2', 'failed', 1, '30분 안에 결과를 보내지 않음');
    expect(await check(h, 'claude_routine')).toMatchObject({ state: 'degraded', lastOkAt: NOW.toISOString() });
    expect(m.calls).toHaveLength(0);
  });

  it('횟수는 추정치로 적고, Gemini 호출 수만으로 정상이라고 하지 않는다. 모든 항목에 근거가 있다', async () => {
    const h = await createHarness({ now: NOW, env: { GEMINI_API_KEY: 'gm-test-key' } });
    const d = await runDiagnostics(h.env, h.deps, 'quick');
    const g = d.checks.find((c) => c.key === 'gemini')!;
    expect(g.state).toBe('unknown');
    expect(g.basis).toContain('추정치');
    for (const c of d.checks.filter((x) => x.key !== 'd1')) expect(c.basis, c.key).toBeTruthy();
    expect(JSON.stringify(d)).not.toContain('gm-test-key');
  });
});
