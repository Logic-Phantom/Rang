// 랭 3.0 발화 회귀: 작업 제어·상태·목표·제안·기록·진단·복합 요청. 기존 발화(1·2차)는 그대로 두고 따로 검사한다.
// 마지막 몇 줄은 "기존 기능으로 가야 하는 말"(루틴 멈춤·일정 취소·HQ 상태)이 새 의도에 뺏기지 않는지 본다.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseIntent } from '../../worker/src/agent/parser';

interface Case {
  text: string;
  tool: string;
  args?: Record<string, unknown>;
}
const CASES: Case[] = readFileSync(join(process.cwd(), 'tests/agent/utterances3.ko.jsonl'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l) as Case);
const NOW = new Date('2026-12-15T00:00:00Z');

describe('Rang 3.0 발화', () => {
  it('38개다', () => expect(CASES).toHaveLength(38));
  it.each(CASES.map((c) => [c.text, c] as const))('규칙: %s', (_t, c) => {
    const p = parseIntent(c.text, NOW);
    expect(p.kind).toBe('tool');
    if (p.kind !== 'tool') return;
    expect(p.tool).toBe(c.tool);
    if (c.args) expect(p.args).toMatchObject(c.args);
  });
});
