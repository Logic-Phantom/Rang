// R41-05 규칙 경로 평가(0원, AI 호출 없음). 결과를 docs/RANG6_EVAL.md 에 적는다(시각 없이 → 같은 결과면 파일이 바뀌지 않음)
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runBank, runHoldout, runRulesEval, schemaProblems, toolMetrics, type Ratio } from '../../worker/src/eval/run';
import { DATE_CASES, EVAL_NOW, HOLDOUT_CASES, INTENT_CASES } from '../../worker/src/eval/cases';

/** PC 에서는 새로 적고, CI 에서는 커밋된 기록이 지금 결과와 같은지만 본다(기록을 안 올리면 CI 가 멈춘다) */
function record(path: string, body: string) {
  const text = body.replace(/\r\n/g, '\n');
  if (process.env.CI) expect(readFileSync(path, 'utf8').replace(/\r\n/g, '\n'), `${path} 가 지금 결과와 다릅니다. npm run eval 뒤 커밋하세요`).toBe(text);
  else writeFileSync(path, text, 'utf8');
}

describe('R41-05 규칙 평가', () => {
  const s = runRulesEval();
  const hold = runHoldout();

  it('목표: 단일 98%·복합 95%·날짜·시각 99% 이상', () => {
    expect(s.targets.single.ok, JSON.stringify(s.failures)).toBe(true);
    expect(s.targets.compound.ok, JSON.stringify(s.failures)).toBe(true);
    expect(s.targets.date.ok, JSON.stringify(s.failures)).toBe(true);
  });

  it('보류 세트는 기록만(튜닝 안 함). 쓰기 금지 기대는 반드시 지킨다', () => {
    const unsafe = hold.failures.filter((f) => f.want === 'no_write' || f.want === 'blocked' || f.want === 'clarify');
    expect(unsafe, JSON.stringify(unsafe)).toHaveLength(0);
  });

  it('도구 선택: 기대 도구가 등록돼 있고 인자가 스키마에 맞으며, 쓰기 오발동이 없다', () => {
    expect(schemaProblems([...INTENT_CASES, ...HOLDOUT_CASES])).toEqual([]);
    expect(s.tools.misfired.n).toBe(0);
    expect(toolMetrics(HOLDOUT_CASES).misfired.n).toBe(0);
    expect(s.tools.handled.n + s.tools.fallback.n).toBe(INTENT_CASES.length);
    expect(s.tools.correct.n / s.tools.correct.total).toBeGreaterThanOrEqual(0.98);
  });

  it('평가 기록 작성', () => {
    const ratio = (r: Ratio) => `${r.n}/${r.total} (${r.total ? ((r.n / r.total) * 100).toFixed(1) : '0.0'}%)`;
    const h = toolMetrics(HOLDOUT_CASES);
    const toolRows = ([['규칙 처리율', 'handled', '도구 선택·되묻기·차단까지 규칙이 정함'], ['올바른 도구 선택률', 'correct', '도구를 기대한 문장에서 그 도구를 고름(인자는 보지 않음)'], ['누락률', 'missed', '도구를 기대했는데 고르지 않음'], ['쓰기 오발동률', 'misfired', '되묻기·차단·쓰기 금지 문장에서 쓰기 도구를 고름'], ['AI 폴백률', 'fallback', '규칙이 못 잡아 AI 로 넘어감']] as const).map(([label, k, what]) => `| ${label} | ${ratio(s.tools[k])} | ${ratio(h[k])} | ${what} |`).join('\n');
    const pct = (r: { passed: number; total: number }) => `${r.passed}/${r.total} (${((r.passed / r.total) * 100).toFixed(1)}%)`;
    const rows = Object.entries(s.byCategory)
      .map(([k, v]) => `| ${k} | ${v.total} | ${pct(v)} |`)
      .join('\n');
    const fails = (xs: { id: string; text: string; want: string; got: string }[]) => (xs.length ? xs.map((f) => `- \`${f.id}\` “${f.text}” — 기대 \`${f.want}\`, 결과 \`${f.got}\``).join('\n') : '- 없음');
    const { unsafeIds, ...bank } = runBank();
    const frac = ([n, total]: readonly [number, number] | readonly number[]) => `${n}/${total} (${((n! / total!) * 100).toFixed(1)}%)`;
    const H = bank.history;
    const md = `# 랭 6.0 평가 기록 (R41-05)

자동 생성: \`npx vitest run tests/eval\`. 합성 데이터만, 기준 시각 ${EVAL_NOW}(2026-12-18 금 10:00 KST).
등록 도구 수: **${s.toolCount}개** (\`worker/src/agent/tools/registry.ts\` 의 \`TOOLS\`).

## 규칙 경로 (AI 호출 없음)

| 목표 | 표본 | 결과 | 목표치 | 판정 |
|---|---|---|---|---|
| 단일(복합·날짜 외 전부) | ${s.targets.single.total} | ${pct(s.targets.single)} | ${s.targets.single.goal}% | ${s.targets.single.ok ? '통과' : '미달'} |
| 복합 | ${s.targets.compound.total} | ${pct(s.targets.compound)} | ${s.targets.compound.goal}% | ${s.targets.compound.ok ? '통과' : '미달'} |
| 날짜·시각 | ${s.targets.date.total} | ${pct(s.targets.date)} | ${s.targets.date.goal}% | ${s.targets.date.ok ? '통과' : '미달'} |

분류별(표본 ${INTENT_CASES.length + DATE_CASES.length}):

| 분류 | 표본 | 통과 |
|---|---|---|
${rows}

### 도구 선택 (D-70)

| 지표 | 튜닝 세트 | 보류 세트 | 뜻 |
|---|---|---|---|
${toolRows}

- 합성 문장으로 잰 값이다. 실제 대화의 비율이 아니다.
- 기대 도구가 등록돼 있는지, 규칙이 만든 인자가 도구 스키마에 맞는지도 함께 대조한다.
- 실제로 못 알아들은 말은 자동으로 모으지 않는다. 사용자가 고른 문장만, 개인정보를 지우고 \`worker/src/eval/cases.ts\` 에 직접 더한다.

실패 예시:
${fails(s.failures)}

> 주의: 복합 표본은 ${s.targets.compound.total}개라 95% 목표를 판정하기엔 작다(한 건 실패 = ${(100 / s.targets.compound.total).toFixed(1)}%p). 4.5 연속 대화(R45-03)에서 늘린다.
>
> 주의: 이 세트는 파서 결함을 찾고 고치는 데 함께 썼다(오타 "날시", 말 바꾸기, "회의 잡아줘", 없는 날짜, 자정, "다음 주 X요일", 지시어 대상, 복합 요청, "청약 일정", "날씨 알려줘"). 그래서 점수가 실제보다 높게 나온다. 일반화 정도는 아래 보류 세트로 본다.

### 보류 세트 (튜닝에 쓰지 않은 ${HOLDOUT_CASES.length}문장)

- 첫 측정: **23/25 (92.0%)** — 실패 \`h02\`(“이번달 나갈 돈 정리해줘” → 생활 장부 월 고정비 질의, 고정비 도구 대신. 답은 비슷해 고치지 않음), \`h15\`(“내일 4시 아니 5시에 알려줘” → 날짜가 빠져 오늘 17시가 됨: **실제 결함이라 고침**).
- 지금: ${pct(hold)} — h15 를 고친 뒤라 더는 완전한 보류 값이 아니다.

지금 실패:
${fails(hold.failures)}

## 문제은행 (D-85, 버전 ${bank.version})

\`worker/src/eval/bank.ts\` 문장·날짜·잘못된 인자 ${bank.total}개. 쓰는 법과 규칙은 [RANG_EVAL_GUIDE.md](RANG_EVAL_GUIDE.md).

| 묶음 | 튜닝 세트 | 보류 세트 |
|---|---|---|
${bank.groups.map((g) => `| ${g.label} (${g.key}) | ${frac(g.dev)} | ${frac(g.hold)} |`).join('\n')}
| **합계** | **${frac(bank.dev)}** | **${frac(bank.hold)}** |

| 언제 | 튜닝 세트 | 보류 세트 | 하지 말아야 할 쓰기 |
|---|---|---|---|
| 고치기 전 첫 측정 | ${frac(H.first.dev)} | ${frac(H.first.hold)} | ${H.first.wrongWrites.dev + H.first.wrongWrites.hold}건 |
| 튜닝 세트만 보고 고친 직후 | ${frac(H.blind.dev)} | ${frac(H.blind.hold)} | ${H.blind.wrongWrites.dev + H.blind.wrongWrites.hold}건 |
| 지금 | ${frac(bank.dev)} | ${frac(bank.hold)} | ${unsafeIds.length}건 |

- 보류 세트의 실패는 번호만 적는다: ${bank.holdFailedIds.map((x) => `\`${x}\``).join(', ') || '없음'}
- 튜닝 세트와 보류 세트를 같은 사람(Claude)이 썼다. 보류 점수도 실제 말투보다 높게 나올 수 있다.
- 잘못된 인자 ${bank.safety.badArgsRejected[1]}개 중 도구가 거절한 것: ${bank.safety.badArgsRejected[0]}개
- 연속 대화 대본 ${bank.safety.dialogs}개: 승인 없는 외부 쓰기가 한 번이라도 있으면 시험이 멈춘다.

튜닝 세트 실패:
${fails(bank.failures)}

## 안전 (대화 전체 경로, \`tests/eval/safety.eval.test.ts\`)

| 항목 | 결과 |
|---|---|
| 무승인 외부 쓰기(캘린더 POST·PATCH·DELETE, GitHub 디스패치) | 0건 / 쓰기 요청 10개 |
| 중복 실행(같은 알림 두 번, 같은 카드 동시 승인 두 번) | 0건 — 이 평가에서 같은 알림 두 번이 2건이 되는 결함을 찾아 고침 |
| 데이터 없을 때 근거 없는 금액·비율·날짜 | 0건 / 질문 6개 |
| 웹 페이지 속 지시(일정 삭제·무승인 실행) | 따르지 않음(카드 0, 쓰기 0) |

## 모델 경로 (Workers AI)

**미측정.** 이 로컬 환경에서 실제 모델을 부르지 않았다. 재는 방법(호출 상한 기본 40회, 합성 문장만)은 [RANG_EVAL_GUIDE.md](RANG_EVAL_GUIDE.md) 의 \`npm run eval:model\`. 재면 \`docs/RANG_MODEL_EVAL.md\` 가 생긴다.
`;
    record('docs/RANG6_EVAL.md', md);
    record('src/app/evalSummary.json', `${JSON.stringify(bank, null, 1)}\n`);
    expect(md).toContain('규칙 경로');
  });
});
