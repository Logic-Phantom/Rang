// 근거 검증기(JARVIS 원칙 이식): 최종 답의 숫자·URL은 이번 턴 도구 결과(또는 내 질문)에 있어야 한다.
// 없으면 그 문장을 버리고 템플릿 문장으로 바꾼다. 데이터가 없으면 메우지 않고 '확인 필요'로 남긴다.

const URL_RE = /https?:\/\/[^\s)<>"']+/g;
// 1,234 / 12.5 / -3.96 / 43.8만 — 숫자 덩어리
const NUM_RE = /-?\d[\d,]*(?:\.\d+)?/g;

function normNum(s: string): string {
  const n = Number(s.replace(/,/g, ''));
  return Number.isFinite(n) ? String(Math.abs(n)) : s;
}

/** 근거 텍스트에서 허용할 숫자 집합. 원 단위 금액의 만원 환산(438080 → 43.8, 44)도 허용한다. */
export function evidenceNumbers(evidence: string): Set<string> {
  const out = new Set<string>();
  for (const m of evidence.match(NUM_RE) ?? []) {
    const raw = m.replace(/,/g, '');
    const n = Math.abs(Number(raw));
    if (!Number.isFinite(n)) continue;
    out.add(String(n));
    // 반올림 표기 허용: 소수 1자리·정수
    out.add(String(Math.round(n)));
    out.add(String(Math.round(n * 10) / 10));
    out.add(String(Math.round(n * 100) / 100));
    if (n >= 10_000) {
      const man = n / 10_000;
      out.add(String(Math.round(man)));
      out.add(String(Math.round(man * 10) / 10));
    }
  }
  return out;
}

export interface GroundingResult {
  text: string;
  dropped: string[];
}

/**
 * 문장 단위로 검사한다. 날짜·시각처럼 이번 턴에 계산한 값은 evidence 에 넣어서 넘긴다.
 * 1~12 같은 작은 정수(순서·개수 표현)는 자주 쓰이므로 1자리 수는 허용한다.
 */
export function ground(answer: string, evidence: string, fallback = '이 부분은 확인이 필요해요.'): GroundingResult {
  const nums = evidenceNumbers(evidence);
  const urls = new Set(evidence.match(URL_RE) ?? []);
  const dropped: string[] = [];
  // 구분자를 함께 남긴다(줄바꿈이 있던 자리는 줄바꿈으로 되살려 여러 줄 답의 모양을 지킨다)
  const parts = answer.split(/((?<=[.!?。]|[요다죠]\.?|\n)\s+)/);
  const sentences = parts.filter((_, i) => i % 2 === 0);
  const seps = parts.filter((_, i) => i % 2 === 1).map((sep) => (sep.includes('\n') ? '\n'.repeat(Math.min(2, sep.split('\n').length - 1)) : ' '));
  const kept = sentences.map((s) => {
    const badUrl = (s.match(URL_RE) ?? []).some((u) => !urls.has(u));
    const badNum = (s.match(NUM_RE) ?? []).some((n) => {
      const v = normNum(n);
      if (v.replace('.', '').length <= 1) return false;
      return !nums.has(v);
    });
    if (badUrl || badNum) {
      dropped.push(s);
      return fallback;
    }
    return s;
  });
  // 같은 대체 문장이 연달아 나오면 하나로 줄인다
  let out = '';
  kept.forEach((s, i) => {
    if (s === fallback && kept[i - 1] === fallback) return;
    out += (i > 0 ? (seps[i - 1] ?? ' ') : '') + s;
  });
  return { text: out.replace(/[ \t]+\n/g, '\n').trim(), dropped };
}
