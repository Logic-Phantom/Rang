// 07:00 할 일 정리가 07:03 브리핑보다 먼저 돌아 매일 어제 자료를 보냈다 → 오늘 것이 나올 때까지 잠깐 기다린다
import { createHarness, json, mockFetch } from '../helpers/harness';
import { runDueRoutines } from '../../worker/src/routines/engine';
import { runDiagnostics } from '../../worker/src/diag/selfcheck';
import { geminiAnswer } from '../../worker/src/agent/providers/gemini';
import { bytesToBase64, encryptSecret } from '../../worker/src/security/crypto';

const kst = (s: string) => new Date(`${s}+09:00`);

async function setup(action: string, briefAt: () => string) {
  const key = bytesToBase64(crypto.getRandomValues(new Uint8Array(32)));
  const f = mockFetch(async (c) => {
    if (!c.url.includes('/contents/')) throw new Error(`예상하지 못한 호출: ${c.url}`);
    const at = briefAt();
    return new Response(await encryptSecret({ current: key }, JSON.stringify({ schema: 'rang-export.v1', generated_at: at, services: [{ key: 'jarvis', state: 'ok', digest: { date: at.slice(0, 10), headline: '맑음', lines: [], metrics: [] }, fetched_at: at }] }), 'rang-export'));
  });
  const h = await createHarness({ now: kst('2026-12-27T12:00:00'), fetch: f.fn, env: { RANG_READ_TOKEN: 't', RANG_SHARE_KEY: key } });
  await h.login();
  await h.request('POST', '/api/routines', { title: '정리', action, message: action === 'message' ? '물' : undefined, schedule: { type: 'daily', time: '07:00' } });
  const sent: string[] = [];
  const tick = async (t: string) => {
    h.clock.now = kst(t);
    const r = await runDueRoutines(h.env, h.deps, async (_e, d) => (sent.push(d.now().toISOString()), { ok: true, text: 'ok' }));
    return r.ran;
  };
  const next = async () => (await h.db.prepare('SELECT next_run_at AS t FROM routines').first<{ t: string }>())!.t;
  return { h, tick, next };
}

describe('아침 자료를 쓰는 루틴', () => {
  it('어제 브리핑이면 3분씩 미루고, 오늘 것이 나오면 한 번 보낸다', async () => {
    let at = '2026-12-27T07:03:32+09:00';
    const t = await setup('daily_plan', () => at);
    expect(await t.tick('2026-12-28T07:00:05')).toBe(0);
    expect(await t.next()).toBe(kst('2026-12-28T07:03:05').toISOString());
    expect(await t.tick('2026-12-28T07:03:05')).toBe(0);
    at = '2026-12-28T07:03:32+09:00';
    expect(await t.tick('2026-12-28T07:06:05')).toBe(1);
    expect(await t.tick('2026-12-28T07:06:10')).toBe(0);
    expect(await t.next()).toBe(kst('2026-12-29T07:00:00').toISOString());
  });
  it('끝내 오지 않으면 20분 뒤 있는 자료로 보낸다', async () => {
    const t = await setup('daily_plan', () => '2026-12-27T07:03:32+09:00');
    let ran = 0;
    for (let m = 0; m <= 24; m += 3) ran += await t.tick(`2026-12-28T07:${String(m).padStart(2, '0')}:05`);
    expect(ran).toBe(1);
    expect(await t.next()).toBe(kst('2026-12-29T07:00:00').toISOString());
  });
  it('브리핑과 상관없는 알림은 기다리지 않는다', async () => {
    const t = await setup('message', () => '2026-12-27T07:03:32+09:00');
    expect(await t.tick('2026-12-28T07:00:05')).toBe(1);
  });
});

describe('Gemini 가 조용히 실패하지 않는다', () => {
  it('실패 이유를 남기고 자가 진단에 보이며, 다시 되면 정상으로 돌아온다. 키는 남기지 않는다', async () => {
    let status = 403;
    const f = mockFetch(() => json(status === 200 ? { candidates: [{ content: { parts: [{ text: '답' }] } }] } : { error: { message: 'leaked' } }, status));
    const h = await createHarness({ now: kst('2026-12-28T09:00:00'), fetch: f.fn, env: { GEMINI_API_KEY: 'gem-secret' } });
    const check = async (mode: 'quick' | 'full' = 'quick') => (await runDiagnostics(h.env, h.deps, mode)).checks.find((c) => c.key === 'gemini')!;
    expect((await check()).state).toBe('unknown');
    expect(await geminiAnswer(h.env, h.deps, '광합성이 뭐야?', '')).toBeNull();
    const bad = await check();
    expect(bad).toMatchObject({ state: 'degraded' });
    expect(bad.detail).toContain('HTTP 403');
    expect(JSON.stringify(bad)).not.toMatch(/gem-secret|leaked/);
    expect((await check('full')).state).toBe('degraded');
    status = 200;
    expect((await check('full')).state).toBe('healthy');
    expect(await geminiAnswer(h.env, h.deps, '광합성이 뭐야?', '')).toMatchObject({ text: '답' });
    expect((await check()).state).toBe('healthy');
  });
});
