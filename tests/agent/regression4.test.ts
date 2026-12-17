// 랭 4.0 발화 회귀: 생활 정보 수집·조회. 마지막 묶음은 "기존 기능으로 가야 하는 말"이 새 규칙에 뺏기지 않는지 본다.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseIntent } from '../../worker/src/agent/parser';

interface Case {
  text: string;
  tool: string;
  args?: Record<string, unknown>;
}
const CASES: Case[] = readFileSync(join(process.cwd(), 'tests/agent/utterances4.ko.jsonl'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l) as Case);
const NOW = new Date('2026-12-15T00:00:00Z');

describe('Rang 4.0 발화', () => {
  it('26개다', () => expect(CASES).toHaveLength(26));
  it.each(CASES.map((c) => [c.text, c] as const))('규칙: %s', (_t, c) => {
    const p = parseIntent(c.text, NOW);
    expect(p.kind).toBe('tool');
    if (p.kind !== 'tool') return;
    expect(p.tool).toBe(c.tool);
    if (c.args) expect(p.args).toMatchObject(c.args);
  });
});

describe('기존 말은 그대로', () => {
  const keep: [string, string][] = [
    ['기억해: 서현이 생일은 3월 2일', 'memory_propose'],
    ['넷플릭스 구독 해지하고 싶어', 'handoff'],
    ['내일 오후 3시에 약 먹으라고 알려줘', 'reminder'],
    ['이번 달 고정비 얼마야?', 'fixed_cost'],
  ];
  it.each(keep)('%s → %s', (text, tool) => {
    const p = parseIntent(text, NOW);
    expect(p.kind === 'tool' ? p.tool : p.kind).toBe(tool);
  });
});
