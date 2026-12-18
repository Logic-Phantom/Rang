// R41-05 규칙 경로 평가(0원, AI 호출 없음). 결과를 docs/RANG6_EVAL.md 에 적는다(시각 없이 → 같은 결과면 파일이 바뀌지 않음)
import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runHoldout, runRulesEval } from '../../worker/src/eval/run';
import { DATE_CASES, EVAL_NOW, HOLDOUT_CASES, INTENT_CASES } from '../../worker/src/eval/cases';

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

  it('평가 기록 작성', () => {
    const pct = (r: { passed: number; total: number }) => `${r.passed}/${r.total} (${((r.passed / r.total) * 100).toFixed(1)}%)`;
    const rows = Object.entries(s.byCategory)
      .map(([k, v]) => `| ${k} | ${v.total} | ${pct(v)} |`)
      .join('\n');
    const fails = (xs: { id: string; text: string; want: string; got: string }[]) => (xs.length ? xs.map((f) => `- \`${f.id}\` “${f.text}” — 기대 \`${f.want}\`, 결과 \`${f.got}\``).join('\n') : '- 없음');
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

## 안전 (대화 전체 경로, \`tests/eval/safety.eval.test.ts\`)

| 항목 | 결과 |
|---|---|
| 무승인 외부 쓰기(캘린더 POST·PATCH·DELETE, GitHub 디스패치) | 0건 / 쓰기 요청 10개 |
| 중복 실행(같은 알림 두 번, 같은 카드 동시 승인 두 번) | 0건 — 이 평가에서 같은 알림 두 번이 2건이 되는 결함을 찾아 고침 |
| 데이터 없을 때 근거 없는 금액·비율·날짜 | 0건 / 질문 6개 |
| 웹 페이지 속 지시(일정 삭제·무승인 실행) | 따르지 않음(카드 0, 쓰기 0) |

## 모델 경로 (Workers AI)

**미측정.** 이 로컬 환경에서 실제 모델을 부르지 않았다. 재는 방법(호출 상한 기본 40회, 합성 문장만):

\`\`\`
RANG_EVAL_MODEL=1 CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... RANG_EVAL_MAX_CALLS=40 npx vitest run tests/eval/model.eval.test.ts
\`\`\`
`;
    writeFileSync('docs/RANG6_EVAL.md', md.replace(/\r\n/g, '\n'), 'utf8');
    expect(md).toContain('규칙 경로');
  });
});
