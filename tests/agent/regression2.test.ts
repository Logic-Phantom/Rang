// Rang 2.0 발화 회귀: 새 기능을 대화로 쓸 수 있는지(규칙 경로). 기존 40개(utterances.ko.jsonl)는 그대로 두고 따로 검사한다.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseIntent } from '../../worker/src/agent/parser';
import { toolsFor } from '../../worker/src/agent/loop';

interface Case {
  text: string;
  tool?: string;
  args?: Record<string, unknown>;
  blocked?: boolean;
}
const CASES: Case[] = readFileSync(join(process.cwd(), 'tests/agent/utterances2.ko.jsonl'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l) as Case);
const NOW = new Date('2026-12-15T00:00:00Z');

describe('Rang 2.0 발화', () => {
  it('31개다', () => expect(CASES).toHaveLength(31));
  it.each(CASES.filter((c) => c.tool).map((c) => [c.text, c] as const))('규칙: %s', (_t, c) => {
    const p = parseIntent(c.text, NOW);
    expect(p.kind).toBe('tool');
    if (p.kind !== 'tool') return;
    expect(p.tool).toBe(c.tool);
    if (c.args) expect(p.args).toMatchObject(c.args);
  });
  it.each(CASES.filter((c) => c.blocked).map((c) => [c.text] as const))('차단: %s', (text) => {
    expect(parseIntent(text, NOW).kind).toBe('blocked');
  });
});

describe('LLM 도구 묶음(뉴런 절약)', () => {
  it('기본 도구만 + 말에 맞는 묶음', () => {
    const base = toolsFor('반도체 쪽 분위기는').map((t) => t.name);
    expect(base).toContain('market');
    expect(base).not.toContain('calendar_create');
    expect(toolsFor('다음 주 회의 언제였지').map((t) => t.name)).toContain('calendar_list');
    expect(toolsFor('평일마다 뭐 해 줄 수 있어').map((t) => t.name)).toContain('routine_create');
  });
});
