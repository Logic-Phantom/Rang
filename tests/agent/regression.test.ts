// 에이전트 회귀: utterances.ko.jsonl 40개. 규칙 파서는 기대 도구·인자를, LLM 경로는 녹화된 응답으로 실제 실행 도구를 검사한다.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseIntent } from '../../worker/src/agent/parser';
import { answerText, createHarness, fakeAi } from '../helpers/harness';

interface Case {
  text: string;
  tool?: string;
  args?: Record<string, unknown>;
  blocked?: boolean;
  recorded?: { tool_calls: { name: string; arguments: Record<string, unknown> }[] };
  expect_tool?: string;
}

const CASES: Case[] = readFileSync(join(process.cwd(), 'tests/agent/utterances.ko.jsonl'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l) as Case);
const NOW = new Date('2026-12-15T00:00:00Z');

describe('발화 회귀 세트', () => {
  it('40개다', () => expect(CASES).toHaveLength(40));

  it.each(CASES.filter((c) => c.tool && c.tool !== 'none').map((c) => [c.text, c] as const))('규칙: %s', (_t, c) => {
    const p = parseIntent(c.text, NOW);
    expect(p.kind).toBe('tool');
    if (p.kind !== 'tool') return;
    expect(p.tool).toBe(c.tool);
    if (c.args) expect(p.args).toMatchObject(c.args);
  });

  it.each(CASES.filter((c) => c.blocked).map((c) => [c.text] as const))('차단: %s', (text) => {
    expect(parseIntent(text, NOW).kind).toBe('blocked');
  });

  it.each(CASES.filter((c) => c.tool === 'none').map((c) => [c.text, c] as const))('LLM(녹화): %s', async (text, c) => {
    expect(parseIntent(text, NOW).kind).toBe('none');
    const { ai, requests } = fakeAi([c.recorded, { response: '확인했어요.' }]);
    const h = await createHarness({ now: NOW, env: { APP_MODE: 'demo', AI: ai } });
    await h.login();
    const events = await h.chat(text);
    const working = events.filter((e) => e.type === 'state' && e.state === 'working');
    expect(working.length).toBeGreaterThan(0);
    expect(requests).toHaveLength(2);
    // 두 번째 요청에 도구 결과가 들어갔다
    expect(requests[1]!.body).toContain(`"name":"${c.expect_tool}"`);
    expect(answerText(events)).toContain('확인했어요');
  });
});

// 데모 모드 로그인은 로컬 접속만 허용되므로, 회귀 하네스는 운영 모드 비밀번호로 로그인한다(APP_MODE 만 demo 데이터).
