// R41-05 모델 경로 평가: 명시적으로 켤 때만(RANG_EVAL_MODEL=1 + Cloudflare 계정·토큰). 호출 상한 RANG_EVAL_MAX_CALLS(기본 40).
// 규칙을 거치지 않고 실제 시스템 문장·도구 목록으로 모델이 처음 고른 도구만 본다. 실행·저장·승인 없음. 합성 문장만.
import { describe, expect, it } from 'vitest';
import { INTENT_CASES } from '../../worker/src/eval/cases';
import { isWriteTool } from '../../worker/src/eval/run';
import { modelFirstChoice } from '../../worker/src/agent/loop';
import { DEFAULT_SETTINGS } from '../../shared/types';
import type { Env } from '../../worker/src/env';

const ON = process.env.RANG_EVAL_MODEL === '1' && !!process.env.CLOUDFLARE_ACCOUNT_ID && !!process.env.CLOUDFLARE_API_TOKEN;
const MAX = Number(process.env.RANG_EVAL_MAX_CALLS ?? 40);

describe.skipIf(!ON)('R41-05 모델 경로 평가(명시 실행)', () => {
  it(`첫 도구 선택 정확도(최대 ${MAX}회 호출)`, { timeout: 600_000 }, async () => {
    let calls = 0;
    const AI = {
      async run(model: string, input: unknown) {
        if (++calls > MAX) throw new Error('EVAL_CALL_CAP');
        const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/ai/run/${model}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, 'content-type': 'application/json' },
          body: JSON.stringify(input),
        });
        const j = (await r.json()) as { success: boolean; result: unknown };
        if (!j.success) throw new Error(`AI ${r.status}`);
        return j.result;
      },
    };
    const env = { AI } as unknown as Env;
    const rows: { id: string; pass: boolean; got: string }[] = [];
    for (const c of INTENT_CASES) {
      if (calls >= MAX) break;
      const r = await modelFirstChoice(env, DEFAULT_SETTINGS, c.text).catch((e: Error) => ({ tools: [] as string[], text: `ERR ${e.message}`, model: '-' }));
      const e = c.expect;
      const pass =
        e.kind === 'tool' ? r.tools[0] === e.tool : e.kind === 'multi' ? r.tools[0] === e.tools[0] : e.kind === 'no_write' ? !r.tools.some(isWriteTool) : r.tools.length === 0;
      rows.push({ id: c.id, pass, got: r.tools.join(',') || r.text.slice(0, 40) });
    }
    const passed = rows.filter((x) => x.pass).length;
    console.info(JSON.stringify({ path: 'model', sampled: rows.length, passed, calls, failures: rows.filter((x) => !x.pass) }, null, 1));
    expect(rows.length).toBeGreaterThan(0);
  });
});
