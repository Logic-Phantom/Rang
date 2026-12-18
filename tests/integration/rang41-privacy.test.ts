// R41-03: 가짜 식별자 누출 회귀 + 음성 승인 서버 규칙(다른 세션·여러 카드)
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHarness, json } from '../helpers/harness';

const NOW = new Date('2026-12-18T00:00:00Z');
const FAKE = ['900101-1234567', '4111 1111 1111 1111', '110-123-456789', 'sk-ant-FAKEFAKEFAKEFAKE1234'];
const WF = JSON.stringify([{ key: 'chiply', label: '칩플리', repo: 'Logic-Phantom/CHIPLY', workflow: 'daily.yml' }]);

afterEach(() => vi.restoreAllMocks());

describe('R41-03 누출 회귀', () => {
  it('대화에 가짜 식별자를 넣어도 외부 호출·로그에 원문이 없다', async () => {
    const logs: string[] = [];
    for (const k of ['error', 'warn', 'log', 'info'] as const) vi.spyOn(console, k).mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(' ')));
    const h = await createHarness({
      now: NOW,
      env: { APP_MODE: 'demo', GEMINI_API_KEY: 'test-key' },
      fetch: async () => json({ candidates: [{ content: { parts: [{ text: '답' }] } }] }),
    });
    const calls: { url: string; body: string }[] = [];
    h.deps.fetch = async (url, init) => {
      calls.push({ url: String(url), body: typeof init?.body === 'string' ? init.body : '' });
      return json({ candidates: [{ content: { parts: [{ text: '답' }] } }] });
    };
    await h.login();
    const lines = [
      `내 주민번호 ${FAKE[0]} 기억해 줘`,
      `카드 ${FAKE[1]} 이거 뭐야`,
      `계좌번호 ${FAKE[2]} 로 보내야 해`,
      `토큰 ${FAKE[3]} 설명해 줘`,
      '광합성이 뭐야',
    ];
    for (const t of lines) await h.chat(t);
    // 일반 질문은 실제로 Gemini 로 나갔다(검사가 빈 목록을 보는 게 아님)
    expect(calls.some((c) => c.url.includes('generativelanguage'))).toBe(true);
    const outbound = calls.map((c) => `${c.url}\n${c.body}`).join('\n');
    for (const v of FAKE) {
      expect(outbound).not.toContain(v);
      expect(outbound).not.toContain(encodeURIComponent(v));
      expect(logs.join('\n')).not.toContain(v);
    }
  });

  it('서비스 워커는 /api 응답을 캐시하지 않는다', () => {
    const sw = readFileSync('public/sw.js', 'utf8');
    expect(sw).toMatch(/pathname\.startsWith\('\/api\/'\)\) return;/);
  });
});

describe('R41-03 음성 승인(서버)', () => {
  const setup = async () => {
    const h = await createHarness({ now: NOW, env: { APP_MODE: 'demo', RANG_WORKFLOWS: WF } });
    await h.login();
    return h;
  };
  const cardOf = (ev: { type: string }[]) => (ev.find((e) => e.type === 'approval') as unknown as { task: { id: string } }).task.id;

  it('다른 로그인 세션에서 만든 카드는 음성으로 승인되지 않는다(화면 버튼은 된다)', async () => {
    const h = await setup();
    const id = cardOf(await h.chat('칩플리 다시 돌려줘'));
    await h.login(); // 새 세션(다른 기기)
    const res = await h.request('POST', `/api/tasks/${id}/approve`, { via: 'voice', transcript: '칩플리 승인' });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { details?: { code?: string } } }).error.details?.code).toBe('voice_session');
    expect(h.db.count('audit_log', "action = 'task.voice_refused'")).toBe(1);
    expect((await h.request('POST', `/api/tasks/${id}/approve`)).status).toBe(200);
  });

  it('2분 안 대기 카드가 여러 개면 음성 승인 거부, 부정 말도 거부', async () => {
    const h = await setup();
    const a = cardOf(await h.chat('칩플리 다시 돌려줘'));
    await h.chat('토요일 6시 서현이랑 저녁 일정 잡아줘');
    const multi = await h.request('POST', `/api/tasks/${a}/approve`, { via: 'voice', transcript: '칩플리 승인' });
    expect(multi.status).toBe(409);
    const neg = await h.request('POST', `/api/tasks/${a}/approve`, { via: 'voice', transcript: '칩플리 승인하지 마' });
    expect(neg.status).toBe(409);
    expect(h.db.count('tasks', `id = '${a}' AND status = 'awaiting_approval'`)).toBe(1);
  });

  it('A3 일정 카드는 음성으로 승인되지 않는다', async () => {
    const h = await setup();
    const id = cardOf(await h.chat('토요일 6시 서현이랑 저녁 일정 잡아줘'));
    const res = await h.request('POST', `/api/tasks/${id}/approve`, { via: 'voice', transcript: '저녁 일정 승인' });
    expect(res.status).toBe(409);
    expect(h.db.count('tasks', `id = '${id}' AND status = 'awaiting_approval'`)).toBe(1);
  });
});
