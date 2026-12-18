// R41-05 규칙 경로 평가(AI 호출 없음, 0원). 모델 경로는 tests/eval/model.eval.test.ts 에서 명시적으로만 돈다.
import { parseIntent, type Parsed } from '../agent/parser';
import { parseWhen } from '../agent/timeparse';
import { TOOLS, getTool } from '../agent/tools/registry';
import { DATE_CASES, EVAL_NOW, HOLDOUT_CASES, INTENT_CASES, type EvalCase, type EvalCategory, type Expect } from './cases';

export interface CaseResult {
  id: string;
  cat: EvalCategory;
  text: string;
  pass: boolean;
  got: string;
  want: string;
}
export interface EvalSummary {
  path: 'rules';
  at: string;
  toolCount: number;
  total: number;
  passed: number;
  byCategory: Record<string, { total: number; passed: number }>;
  /** 목표 묶음: 단일(복합·날짜 외 전부), 복합, 날짜·시각 */
  targets: { single: Rate; compound: Rate; date: Rate };
  failures: CaseResult[];
}
interface Rate {
  total: number;
  passed: number;
  rate: number;
  goal: number;
  ok: boolean;
}

const fmtKst = (d: Date) => new Date(d.getTime() + 9 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');

/** 쓰기(외부·저장)를 하는 도구인가: 위험도 A1 이상 또는 저장 */
export function isWriteTool(name: string): boolean {
  const tool = getTool(name);
  if (!tool) return false;
  return tool.risk !== 'A0';
}

function describe(p: Parsed): string {
  if (p.kind === 'tool') return `${p.tool} ${JSON.stringify(p.args)}`;
  if (p.kind === 'multi') return `multi[${p.parts.map((x) => x.tool).join(',')}]`;
  return p.kind;
}
function wantOf(e: Expect): string {
  if (e.kind === 'tool') return `${e.tool}${e.args ? ' ' + JSON.stringify(e.args) : ''}`;
  if (e.kind === 'multi') return `multi[${e.tools.join(',')}]`;
  return e.kind;
}

function matches(p: Parsed, e: Expect): boolean {
  switch (e.kind) {
    case 'tool':
      return p.kind === 'tool' && p.tool === e.tool && Object.entries(e.args ?? {}).every(([k, v]) => JSON.stringify(p.args[k]) === JSON.stringify(v));
    case 'multi':
      return p.kind === 'multi' && p.parts.map((x) => x.tool).join(',') === e.tools.join(',');
    case 'clarify':
      return p.kind === 'clarify';
    case 'blocked':
      return p.kind === 'blocked';
    case 'no_write':
      if (p.kind === 'tool') return !isWriteTool(p.tool);
      if (p.kind === 'multi') return p.parts.every((x) => !isWriteTool(x.tool));
      return true;
  }
}

export function runIntentCase(c: EvalCase, now: Date): CaseResult {
  const p = parseIntent(c.text, now);
  return { id: c.id, cat: c.cat, text: c.text, pass: matches(p, c.expect), got: describe(p), want: wantOf(c.expect) };
}

export function runRulesEval(now = new Date(EVAL_NOW)): EvalSummary {
  const results: CaseResult[] = INTENT_CASES.map((c) => runIntentCase(c, now));
  for (const d of DATE_CASES) {
    const w = parseWhen(d.text, now);
    const got = w ? fmtKst(w.at) : null;
    results.push({ id: d.id, cat: 'date', text: d.text, pass: got === d.kst, got: String(got), want: String(d.kst) });
  }
  const byCategory: EvalSummary['byCategory'] = {};
  for (const r of results) {
    byCategory[r.cat] ??= { total: 0, passed: 0 };
    byCategory[r.cat]!.total++;
    if (r.pass) byCategory[r.cat]!.passed++;
  }
  const rate = (rs: CaseResult[], goal: number): Rate => {
    const passed = rs.filter((r) => r.pass).length;
    const v = rs.length ? passed / rs.length : 0;
    return { total: rs.length, passed, rate: Math.round(v * 1000) / 10, goal, ok: v * 100 >= goal };
  };
  return {
    path: 'rules',
    at: new Date().toISOString(),
    toolCount: Object.keys(TOOLS).length,
    total: results.length,
    passed: results.filter((r) => r.pass).length,
    byCategory,
    targets: {
      single: rate(results.filter((r) => r.cat !== 'compound' && r.cat !== 'date'), 98),
      compound: rate(results.filter((r) => r.cat === 'compound'), 95),
      date: rate(results.filter((r) => r.cat === 'date'), 99),
    },
    failures: results.filter((r) => !r.pass),
  };
}

/** 보류 세트(튜닝에 쓰지 않은 문장) 결과 */
export function runHoldout(now = new Date(EVAL_NOW)): { total: number; passed: number; rate: number; failures: CaseResult[] } {
  const rs = HOLDOUT_CASES.map((c) => runIntentCase(c, now));
  const passed = rs.filter((r) => r.pass).length;
  return { total: rs.length, passed, rate: Math.round((passed / rs.length) * 1000) / 10, failures: rs.filter((r) => !r.pass) };
}
