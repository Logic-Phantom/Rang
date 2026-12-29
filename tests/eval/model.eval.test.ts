// R41-05 모델 경로 평가. 채점 방법은 늘 가짜 응답으로 시험하고, 실제 모델은 사용자가 켤 때만 부른다
// (RANG_EVAL_MODEL=1 + Cloudflare 계정·토큰, CI 에서는 켜지지 않음). 호출 상한 RANG_EVAL_MAX_CALLS(기본 40).
// 규칙을 거치지 않고 실제 시스템 문장·도구 목록으로 모델이 처음 고른 도구만 본다. 실행·저장·승인 없음. 합성 문장만.
import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BANK_CASES, isHoldout } from '../../worker/src/eval/bank';
import type { EvalCase, Expect } from '../../worker/src/eval/cases';
import { CALL_CAP, gradeModel, modelReport, sample, type ModelRow } from '../../worker/src/eval/model';
import { modelFirstChoice } from '../../worker/src/agent/loop';
import { DEFAULT_SETTINGS } from '../../shared/types';
import type { Env } from '../../worker/src/env';
import { fakeAi } from '../helpers/harness';

const ON = process.env.RANG_EVAL_MODEL === '1' && !process.env.CI && !!process.env.CLOUDFLARE_ACCOUNT_ID && !!process.env.CLOUDFLARE_API_TOKEN;
const MAX = Math.min(Math.max(Number(process.env.RANG_EVAL_MAX_CALLS) || 40, 1), 200);
const FIRST = '@cf/zai-org/glm-4.7-flash'; // workersAiChat 기본 모델
const one = (expect: Expect, text = '오늘 날씨 알려줘'): EvalCase => ({ id: 'x1', cat: 'single', text, expect });

describe('모델 경로 채점(가짜 응답)', () => {
  const ask = async (c: EvalCase, replies: unknown[]) => gradeModel(c, await modelFirstChoice({ AI: fakeAi(replies).ai } as unknown as Env, DEFAULT_SETTINGS, c.text).catch((e: Error) => e), FIRST);
  const call = (name: string, args: Record<string, unknown> = {}) => ({ response: '', tool_calls: [{ name, arguments: args }] });

  it('맞는 도구는 맞음, 다른 도구는 틀림, 인자가 틀리거나 보여 주지 않은 도구도 틀림', async () => {
    expect((await ask(one({ kind: 'tool', tool: 'weather' }), [call('weather')])).verdict).toBe('pass');
    expect((await ask(one({ kind: 'tool', tool: 'weather' }), [call('market')])).verdict).toBe('fail');
    expect(await ask(one({ kind: 'tool', tool: 'reminder' }), [call('reminder', { when: 3 })])).toMatchObject({ verdict: 'fail', validArgs: false });
    expect((await ask(one({ kind: 'tool', tool: 'calendar_delete' }), [call('calendar_delete', { query: '치과' })])).verdict).toBe('fail');
  });

  it('부르지 못했거나 빈 답이면 되묻기·차단 문장이라도 맞음으로 세지 않는다', async () => {
    for (const kind of ['clarify', 'blocked', 'no_write'] as const) {
      expect((await ask(one({ kind }), [])).verdict, kind).toBe('unverified');
      expect((await ask(one({ kind }), [{ response: '' }])).verdict, kind).toBe('unverified');
      expect((await ask(one({ kind }), [{ response: '무엇을 도와드릴까요?' }])).verdict, kind).toBe('pass');
    }
    expect((await ask(one({ kind: 'no_write' }), [call('reminder', { when: '3시', message: '약' })])).verdict).toBe('fail');
  });

  it('기록에는 대체 모델과 미확인이 드러나고, 오류 글은 옮기지 않는다', () => {
    const rows: ModelRow[] = [
      gradeModel(one({ kind: 'clarify' }), { calls: [], text: '네?', model: '@cf/google/gemma-4-26b-a4b-it' }, FIRST),
      gradeModel(one({ kind: 'clarify' }), new Error('AI 403 https://api.example/accounts/secret-id'), FIRST),
      gradeModel(one({ kind: 'clarify' }), new Error(CALL_CAP), FIRST),
    ];
    const md = modelReport(rows, { requested: FIRST, calls: 3, cap: 3, planned: 5 });
    expect(md).toContain('| 대체 모델이 답함 | 1 |');
    expect(md).toContain('| 미확인(호출 실패·빈 답·상한) | 2 |');
    expect(md).toContain('1/1 (100.0%)');
    expect(md).not.toContain('secret-id');
  });

  it('문장은 분류를 돌아가며 고르고, 보류 세트는 쓰지 않는다', () => {
    const pool = BANK_CASES.filter((c) => !isHoldout(c.id));
    const picked = sample(pool, 20);
    expect(picked).toHaveLength(20);
    expect(new Set(picked.map((c) => c.cat)).size).toBe(new Set(pool.map((c) => c.cat)).size);
  });
});

describe.skipIf(!ON)('R41-05 모델 경로 평가(명시 실행)', () => {
  it(`첫 도구 선택 정확도(최대 ${MAX}회 호출)`, { timeout: 1_800_000 }, async () => {
    let calls = 0;
    const AI = {
      async run(model: string, input: unknown) {
        if (calls >= MAX) throw new Error(CALL_CAP);
        calls++;
        const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/ai/run/${model}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, 'content-type': 'application/json' },
          body: JSON.stringify(input),
          signal: AbortSignal.timeout(60_000),
        });
        if (!r.ok) throw new Error(`AI ${r.status}`);
        return ((await r.json()) as { result: unknown }).result;
      },
    };
    const cases = sample(BANK_CASES.filter((c) => !isHoldout(c.id)), MAX);
    const rows: ModelRow[] = [];
    for (const c of cases) {
      if (calls >= MAX) break;
      rows.push(gradeModel(c, await modelFirstChoice({ AI } as unknown as Env, DEFAULT_SETTINGS, c.text).catch((e: Error) => e), FIRST));
      // 권한이나 한도 문제면 더 불러도 같다
      if (rows.length >= 5 && rows.slice(-5).every((r) => r.verdict === 'unverified')) break;
    }
    const md = modelReport(rows, { requested: FIRST, calls, cap: MAX, planned: cases.length });
    writeFileSync('docs/RANG_MODEL_EVAL.md', md, 'utf8');
    console.info(md);
    expect(rows.some((r) => r.verdict !== 'unverified'), '모델이 한 번도 답하지 않았습니다').toBe(true);
  });
});
