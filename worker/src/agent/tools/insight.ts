// R50-01 대화 도구: "오늘 뭐 챙겨야 해?" → 상황 판단 상위 3개, "왜 이 제안이 나왔어?" → 근거·버전·기준 시각·해제 조건.
// 읽기만 한다(A0). 제안 행동이 외부 변경이면 그 말로 다시 요청할 때 승인 카드를 만든다.
import { z } from 'zod';
import { INSIGHT_RULES, type InsightRuleId } from '../../../../shared/insight';
import { computeInsights, explainInsight, getInsight, listInsights } from '../../insight/engine';
import { featureOn } from '../../lib/features';
import { say, type ToolDef, type ToolOutput } from './types';

const CHIP = { label: '오늘', href: '/today' };
const OFF = (ctx: Parameters<ToolDef['run']>[0]): ToolOutput => ({ facts: { off: true }, sensitive: [], text: say(ctx, '상황 판단이 꺼져 있어요(마이그레이션 0011 또는 설정의 롤백 플래그).', '상황 판단이 꺼져 있어.'), sources: [] });

const checkArgs = z.object({ rules: z.array(z.enum(INSIGHT_RULES)).max(8).optional() });
export const situationCheck: ToolDef<z.infer<typeof checkArgs>> = {
  name: 'situation_check',
  label: '상황 판단',
  description: '일정 충돌·날씨와 외출·반품 기한·기념일 준비·구독 중복·배송비 포함 목표가·자동화 실패·목표 정체를 규칙으로 점검해 지금 챙길 것 상위 3개를 근거와 함께 알려 준다',
  risk: 'A0',
  external: false,
  input: checkArgs,
  parameters: { type: 'object', properties: { rules: { type: 'array', items: { type: 'string', enum: [...INSIGHT_RULES] } } } },
  async run(ctx, a): Promise<ToolOutput> {
    if (!(await featureOn(ctx.env.DB, 'insight'))) return OFF(ctx);
    const r = await computeInsights(ctx.env, ctx.deps, { rules: a.rules as InsightRuleId[] | undefined });
    const all = [...r.top, ...r.more];
    if (!all.length) return { facts: { count: 0, read: r.read }, sensitive: [], text: [r.notes.length ? say(ctx, '읽을 수 있는 자료에서는 챙길 충돌이나 기한을 찾지 못했어요.', '읽을 수 있는 자료에선 챙길 걸 못 찾았어.') : say(ctx, '지금 따로 챙길 충돌이나 기한은 없어요.', '지금 따로 챙길 건 없어.'), ...r.notes].join('\n'), sources: [CHIP] };
    const lines = r.top.map((d, i) => `${i + 1}. ${d.title}${d.uncertainty ? ' (확정 아님)' : ''} — ${d.finding}`);
    return {
      facts: { count: all.length, top: r.top.map((d) => ({ id: d.id, rule: d.ruleId, title: d.title, impact: d.impact, deadline: d.deadline, uncertain: !!d.uncertainty })) },
      sensitive: r.top.map((d) => d.title),
      text: [say(ctx, `지금 챙길 것 ${all.length}개 중 상위 ${r.top.length}개예요.`, `챙길 것 ${all.length}개, 위에서 ${r.top.length}개.`), ...lines, ...(r.more.length ? [say(ctx, `나머지 ${r.more.length}개는 오늘 화면에 있어요.`, `나머지 ${r.more.length}개는 오늘 화면에.`)] : []), say(ctx, '“왜 이 제안이 나왔어?”라고 물으면 근거를 보여 드려요.', '“왜?”라고 물으면 근거 보여 줄게.'), ...r.notes].join('\n'),
      sources: [CHIP],
    };
  },
};

const whyArgs = z.object({ index: z.number().int().min(1).max(20).optional(), id: z.string().max(40).optional() });
export const insightWhy: ToolDef<z.infer<typeof whyArgs>> = {
  name: 'insight_why',
  label: '제안 근거',
  description: '상황 판단 제안이 왜 나왔는지: 규칙·사실·근거(버전·기준 시각)·판단·순서·확정 아님·해제 조건',
  risk: 'A0',
  external: false,
  input: whyArgs,
  parameters: { type: 'object', properties: { index: { type: 'integer' }, id: { type: 'string' } } },
  async run(ctx, a): Promise<ToolOutput> {
    if (!(await featureOn(ctx.env.DB, 'insight'))) return OFF(ctx);
    const l = await listInsights(ctx.env, ctx.deps.now());
    const all = [...l.top, ...l.more];
    const d = a.id ? await getInsight(ctx.env, a.id) : all[(a.index ?? 1) - 1];
    if (!d) return { facts: { found: false }, sensitive: [], text: say(ctx, '설명할 제안이 없어요. 먼저 “오늘 뭐 챙겨야 해?”라고 물어봐 주세요.', '설명할 제안이 없어.'), sources: [CHIP] };
    return { facts: { id: d.id, rule: d.ruleId }, sensitive: [d.title], text: `${d.title}\n${explainInsight(d)}`, sources: [CHIP] };
  },
};

export const INSIGHT_TOOLS = [situationCheck, insightWhy];
