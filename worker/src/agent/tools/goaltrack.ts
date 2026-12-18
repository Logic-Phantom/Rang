// R60-02 대화 도구(둘 다 읽기). 계획 수락·선호 변경은 작업함 화면에서 사용자가 고른다.
import { z } from 'zod';
import { getPatterns, patternsText } from '../../goaltrack/patterns';
import { reviewGoals, reviewText } from '../../goaltrack/track';
import { featureState } from '../../lib/features';
import { say, type ToolDef, type ToolOutput } from './types';

const none = z.object({}).strict();
const CHIP = { label: '작업함 › 목표 추적', href: '/tasks#goaltrack' };

export const goalReview: ToolDef<z.infer<typeof none>> = {
  name: 'goal_review',
  label: '목표 점검',
  description: '진행 중인 목표가 밀린 이유(근거 포함), 남은 소요와 빈 시간 비교, 다음 주 계획 제안. 쓰지 않는다',
  risk: 'A0',
  external: false,
  input: none,
  parameters: { type: 'object', properties: {} },
  async run(ctx): Promise<ToolOutput> {
    const st = await featureState(ctx.env.DB, 'goaltrack');
    if (!st.on) return { facts: { off: true }, sensitive: [], text: st.reason!, sources: [] };
    const r = await reviewGoals(ctx.env, ctx.deps);
    const text = reviewText(r) + (r.plan?.blocks.length ? say(ctx, '\n작업함에서 덩어리를 수락하면 일정마다 승인 카드를 만들어요. 아직 아무것도 바꾸지 않았어요.', '\n작업함에서 수락하면 승인 카드를 만들게. 아직 바꾼 건 없어.') : '');
    return { facts: { goals: r.goals.length, blocks: r.plan?.blocks.length ?? 0, lines: text.split('\n') }, sensitive: ['lines[]'], text, sources: [CHIP] };
  },
};

export const patternReview: ToolDef<z.infer<typeof none>> = {
  name: 'pattern_review',
  label: '반복 문제',
  description: '최근 90일 반복 실패(서비스·작업·단계별 횟수, 복구 시간, 미해결), 직접 미루거나 무시한 것, 선호와 다른 최근 행동',
  risk: 'A0',
  external: false,
  input: none,
  parameters: { type: 'object', properties: {} },
  async run(ctx): Promise<ToolOutput> {
    const st = await featureState(ctx.env.DB, 'goaltrack');
    if (!st.on) return { facts: { off: true }, sensitive: [], text: st.reason!, sources: [] };
    const p = await getPatterns(ctx.env, ctx.deps);
    const text = patternsText(p);
    return { facts: { failures: p.failures.length, unresolved: p.failures.filter((f) => f.unresolved).length, lines: text.split('\n') }, sensitive: ['lines[]'], text, sources: [{ label: '작업함 › 반복 문제', href: '/tasks#patterns' }] };
  },
};
export const GOALTRACK_TOOLS = [goalReview, patternReview];
