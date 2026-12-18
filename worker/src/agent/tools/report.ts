// R60-01 대화 도구: "지난달 보고서 보여줘", "올해 결산", "11월 보고서"(읽기 A0)
import { z } from 'zod';
import { featureState } from '../../lib/features';
import { buildReport, ReportError, reportText } from '../../report/report';
import { addMonth, monthOf } from '../../report/rollup';
import { say, type ToolDef, type ToolOutput } from './types';

const args = z.object({ kind: z.enum(['month', 'year']).optional(), period: z.string().regex(/^20\d{2}(-(0[1-9]|1[0-2]))?$/).optional() }).strict();

/** "지난달"·"작년"·"11월"·"2025년 3월" → 기간. 앞으로 올 달을 말했으면 작년 그 달로 본다 */
export function reportPeriodKo(text: string, now: Date): { kind: 'month' | 'year'; period: string } {
  const m = monthOf(now);
  const y = Number(m.slice(0, 4));
  const ym = /(20\d{2})\s*년\s*(\d{1,2})\s*월/.exec(text);
  if (ym && Number(ym[2]) >= 1 && Number(ym[2]) <= 12) return { kind: 'month', period: `${ym[1]}-${ym[2]!.padStart(2, '0')}` };
  if (/(지난|저번)\s*달/.test(text)) return { kind: 'month', period: addMonth(m, -1) };
  const mm = /(?<!\d)(1[0-2]|[1-9])\s*월/.exec(text);
  if (mm) {
    const p = `${/작년/.test(text) ? y - 1 : y}-${mm[1]!.padStart(2, '0')}`;
    return { kind: 'month', period: p > m ? `${y - 1}${p.slice(4)}` : p };
  }
  if (/작년|지난\s*해/.test(text)) return { kind: 'year', period: String(y - 1) };
  const yy = /(20\d{2})\s*년/.exec(text);
  if (yy) return { kind: 'year', period: yy[1]! };
  if (/올해|연간|한\s*해|1\s*년/.test(text)) return { kind: 'year', period: String(y) };
  return { kind: 'month', period: m };
}

export const reportGet: ToolDef<z.infer<typeof args>> = {
  name: 'report_get',
  label: '보고서',
  description: '월간(YYYY-MM)·연간(YYYY) 보고서: 고정비 변화, 구독 갱신, 구매, 일정, 작업 완료율, 자동화 성공률, 감시 가격, 알림. 이전 기간과 비교',
  risk: 'A0',
  external: false,
  input: args,
  parameters: { type: 'object', properties: { kind: { type: 'string', enum: ['month', 'year'] }, period: { type: 'string', description: 'YYYY-MM 또는 YYYY' } } },
  async run(ctx, a): Promise<ToolOutput> {
    const st = await featureState(ctx.env.DB, 'reports');
    if (!st.on) return { facts: { off: true }, sensitive: [], text: st.reason!, sources: [] };
    const p = a.period ? { kind: a.period.length === 4 ? ('year' as const) : ('month' as const), period: a.period } : reportPeriodKo(ctx.userText, ctx.deps.now());
    const href = `/history?report=${p.period}`;
    try {
      const text = reportText(await buildReport(ctx.env, ctx.deps, p.kind, p.period));
      return { facts: { period: p.period, lines: text.split('\n') }, sensitive: ['lines[]'], text: text + say(ctx, '\n항목별 근거와 내보내기는 기록 화면에 있어요.', '\n근거랑 내보내기는 기록 화면에 있어.'), sources: [{ label: '기록 › 보고서', href }] };
    } catch (e) {
      if (e instanceof ReportError) return { facts: { ok: false }, sensitive: [], text: e.message, sources: [] };
      throw e;
    }
  },
};
export const REPORT_TOOLS = [reportGet];
