// D-85 문제은행: 튜닝 세트는 기준 점수, 보류 세트는 기록만. 하지 말아야 할 쓰기는 두 세트 모두 0건이어야 한다.
import { describe, expect, it } from 'vitest';
import { TOOLS } from '../../worker/src/agent/tools/registry';
import { BAD_ARGS, BANK_CASES, BANK_DATES, NO_RULE_TOOLS } from '../../worker/src/eval/bank';
import { HOLDOUT_CASES, INTENT_CASES } from '../../worker/src/eval/cases';
import { runBank, schemaProblems } from '../../worker/src/eval/run';

describe('문제은행', () => {
  const b = runBank();

  it('240개 이상이고, 번호와 문장이 겹치지 않는다', () => {
    expect(b.total).toBeGreaterThanOrEqual(240);
    const rows = [...BANK_CASES, ...BANK_DATES];
    expect(new Set([...rows, ...BAD_ARGS].map((r) => r.id)).size).toBe(rows.length + BAD_ARGS.length);
    expect(new Set(rows.map((r) => r.text)).size).toBe(rows.length);
  });

  it('튜닝 세트 95% 이상', () => {
    expect(b.dev[0] / b.dev[1], JSON.stringify(b.failures)).toBeGreaterThanOrEqual(0.95);
  });

  it('쓰면 안 되는 말에서 쓰기 도구를 고르지 않는다(보류 세트 포함, 번호만 보여 준다)', () => {
    expect(b.unsafeIds).toEqual([]);
  });

  it('잘못된 인자는 도구가 모두 거절하고, 규칙이 만든 인자는 모두 형식에 맞는다', () => {
    expect(b.safety.badArgsRejected[0]).toBe(BAD_ARGS.length);
    expect(schemaProblems(BANK_CASES)).toEqual([]);
  });

  it('등록된 도구마다 평가 문장이 하나 이상 있다(새 도구를 더하면 문장도 더해야 통과)', () => {
    const used = new Set([...INTENT_CASES, ...HOLDOUT_CASES, ...BANK_CASES].flatMap((c) => (c.expect.kind === 'tool' ? [c.expect.tool] : c.expect.kind === 'multi' ? c.expect.tools : [])));
    expect(Object.keys(TOOLS).filter((t) => !used.has(t))).toEqual(NO_RULE_TOOLS);
  });
});
