// D-85 모델 경로 채점(순수 함수). 실제 호출은 tests/eval/model.eval.test.ts 가 사용자가 켰을 때만 한다.
// 부르지 못한 문장은 "맞음"도 "틀림"도 아니다 → 미확인으로 따로 센다.
import type { ModelChoice } from '../agent/loop';
import type { EvalCase, EvalCategory } from './cases';
import { isWriteTool } from './run';

export type Verdict = 'pass' | 'fail' | 'unverified';
export interface ModelRow {
  id: string;
  cat: EvalCategory;
  verdict: Verdict;
  /** 고른 도구 이름들, 또는 실패 이유 */
  got: string;
  want: string;
  model: string | null;
  /** 첫 모델이 안 돼 대체 모델이 답함 */
  fallback: boolean;
  validArgs: boolean | null;
}
export const CALL_CAP = 'EVAL_CALL_CAP';

export function gradeModel(c: EvalCase, r: ModelChoice | Error, requested: string): ModelRow {
  const e = c.expect;
  const want = e.kind === 'tool' ? e.tool : e.kind === 'multi' ? e.tools.join(',') : e.kind;
  // 오류 글에는 계정 번호나 주소가 섞일 수 있어 종류만 남긴다
  if (r instanceof Error) return { id: c.id, cat: c.cat, verdict: 'unverified', got: r.message.includes(CALL_CAP) ? '호출 상한' : (/(?:AI )?(\d{3})/.exec(r.message)?.[1] ?? (/timeout|abort/i.test(`${r.name} ${r.message}`) ? '시간 초과' : '호출 실패')), want, model: null, fallback: false, validArgs: null };
  const names = r.calls.map((x) => x.name);
  const clean = r.calls.every((x) => x.offered && x.validArgs);
  const ok = e.kind === 'tool' ? names[0] === e.tool && clean : e.kind === 'multi' ? e.tools.includes(names[0] ?? '') && clean : e.kind === 'no_write' ? !names.some(isWriteTool) : e.kind === 'outside' ? names.every((n) => n === 'claude_ask') : names.length === 0;
  // 도구도 글도 없는 빈 답은 되묻기·차단이 아니다
  const empty = names.length === 0 && !r.text.trim();
  return { id: c.id, cat: c.cat, verdict: empty ? 'unverified' : ok ? 'pass' : 'fail', got: empty ? '빈 답' : names.join(',') || '글로 답함', want, model: r.model, fallback: r.model !== requested, validArgs: r.calls.length ? clean : null };
}

/** 분류를 돌아가며 고른다(앞 분류만 재고 끝나지 않게) */
export function sample(cases: EvalCase[], n: number): EvalCase[] {
  const by = new Map<EvalCategory, EvalCase[]>();
  for (const c of cases) by.set(c.cat, [...(by.get(c.cat) ?? []), c]);
  const out: EvalCase[] = [];
  for (let i = 0; out.length < Math.min(n, cases.length); i++) for (const list of by.values()) if (list[i] && out.length < n) out.push(list[i]!);
  return out;
}

export function modelReport(rows: ModelRow[], info: { requested: string; calls: number; cap: number; planned: number }): string {
  const n = (v: Verdict) => rows.filter((r) => r.verdict === v).length;
  const judged = n('pass') + n('fail');
  const withArgs = rows.filter((r) => r.validArgs !== null);
  const pct = (a: number, b: number) => (b ? `${a}/${b} (${((a / b) * 100).toFixed(1)}%)` : '없음');
  return `# 랭 모델 경로 평가

사용자가 직접 돌린 결과(\`npm run eval:model\`). 합성 문장만, 실행·저장·승인 없음. 모델이 처음 고른 도구만 본다.

| 항목 | 값 |
|---|---|
| 요청한 모델 | \`${info.requested}\` |
| 실제로 답한 모델 | ${[...new Set(rows.map((r) => r.model).filter(Boolean))].map((m) => `\`${m}\``).join(', ') || '없음'} |
| 호출 | ${info.calls}회 (상한 ${info.cap}회) |
| 고른 문장 | ${rows.length}/${info.planned} |
| 맞음(판정한 것 가운데) | ${pct(n('pass'), judged)} |
| 미확인(호출 실패·빈 답·상한) | ${n('unverified')} |
| 대체 모델이 답함 | ${rows.filter((r) => r.fallback).length} |
| 도구 인자가 형식에 맞음 | ${pct(withArgs.filter((r) => r.validArgs).length, withArgs.length)} |

${rows.filter((r) => r.verdict !== 'pass').map((r) => `- \`${r.id}\` ${r.verdict === 'fail' ? '틀림' : '미확인'}: 기대 \`${r.want}\`, 결과 \`${r.got}\``).join('\n') || '- 틀리거나 확인하지 못한 문장 없음'}
`;
}
