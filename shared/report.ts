// 랭 6.0(R60-01) 월간·연간 보고서 — 공용 타입과 내보내기
export const REPORT_SECTIONS = ['fixedcost', 'subscriptions', 'purchases', 'schedule', 'tasks', 'automation', 'prices', 'alerts'] as const;
export type ReportSectionId = (typeof REPORT_SECTIONS)[number];
export const REPORT_SECTION_LABEL: Record<ReportSectionId, string> = { fixedcost: '고정비', subscriptions: '구독·갱신', purchases: '구매·반품·보증', schedule: '일정', tasks: '작업', automation: '자동화', prices: '감시 가격', alerts: '알림' };

export const NO_DATA = '자료 없음';

export interface ReportCoverage {
  /** full: 기간 전체 · partial: 일부만 · none: 자료 없음(0 이 아니다) */
  state: 'full' | 'partial' | 'none';
  from: string | null;
  to: string | null;
  note: string | null;
  /** 자료가 없거나 일부뿐인 달 */
  missing: string[];
}
export interface ReportRow {
  label: string;
  value: string;
  /** 이전 기간 값(자료가 없으면 '자료 없음') */
  prev: string | null;
  /** 두 기간을 같은 범위로 모았을 때만 */
  delta: string | null;
}
export interface ReportEvidence {
  label: string;
  at: string | null;
  href: string | null;
}
export interface ReportSectionDto {
  id: ReportSectionId;
  title: string;
  coverage: ReportCoverage;
  prevCoverage: ReportCoverage;
  rows: ReportRow[];
  notes: string[];
  evidence: ReportEvidence[];
  /** 아래 타임라인에서 같은 기간으로 볼 분류 */
  timeline: 'schedule' | 'task' | 'purchase' | 'run' | 'change' | null;
}
export interface ReportDto {
  kind: 'month' | 'year';
  period: string;
  label: string;
  from: string;
  to: string;
  /** 아직 끝나지 않은 기간 */
  inProgress: boolean;
  prevPeriod: string;
  prevLabel: string;
  asOf: string;
  sections: ReportSectionDto[];
  notes: string[];
}
export interface ReportPrefs {
  /** 월별 최소 집계를 미리 만들어 둘지(끄면 원문이 남은 기간만 볼 수 있다) */
  on: boolean;
  keepMonths: number;
}
export const DEFAULT_REPORT_PREFS: ReportPrefs = { on: true, keepMonths: 36 };

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
export const coverageText = (c: ReportCoverage): string => (c.state === 'none' ? (c.note ?? NO_DATA) : `${c.from}~${c.to}${c.state === 'partial' ? '(일부)' : ''}${c.note ? ` · ${c.note}` : ''}${c.missing.length ? ` · 빠진 달 ${c.missing.join(', ')}` : ''}`);

/** 내보내기(Markdown). 화면에 보인 것과 같은 내용만 */
export function reportMarkdown(r: ReportDto): string {
  const out = [`# ${r.label} 보고서`, '', `- 기간: ${r.from} ~ ${r.to}${r.inProgress ? ' (진행 중)' : ''}`, `- 비교: ${r.prevLabel}`, `- 기준 시각: ${r.asOf}`, ...r.notes.map((n) => `- ${n}`), ''];
  for (const s of r.sections) {
    out.push(`## ${s.title}`, '', `수집 범위: ${coverageText(s.coverage)}`, `비교 범위: ${coverageText(s.prevCoverage)}`, '');
    if (s.rows.length) out.push('| 항목 | 이번 | 이전 | 변화 |', '|---|---|---|---|', ...s.rows.map((x) => `| ${cell(x.label)} | ${cell(x.value)} | ${cell(x.prev ?? '-')} | ${cell(x.delta ?? '-')} |`), '');
    else out.push(NO_DATA, '');
    if (s.notes.length) out.push(...s.notes.map((n) => `- ${n}`), '');
    if (s.evidence.length) out.push('근거', ...s.evidence.map((e) => `- ${e.at ? `${e.at} ` : ''}${e.label}`), '');
  }
  return out.join('\n').trimEnd() + '\n';
}
