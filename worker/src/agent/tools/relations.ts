// R60-03 대화 도구: "○○랑 연결된 거 보여줘"(읽기). 끊기·잇기는 화면에서 한다.
import { z } from 'zod';
import { all } from '../../lib/db';
import { featureState } from '../../lib/features';
import { findProjectByText } from '../../projects/engine';
import { graphText, relationGraph, RelationError } from '../../relations/graph';
import { say, type ToolDef, type ToolOutput } from './types';

const args = z.object({ text: z.string().max(200).optional() }).strict();
export const relationView: ToolDef<z.infer<typeof args>> = {
  name: 'relation_view',
  label: '관계 보기',
  description: '프로젝트나 목표에 명시적으로 연결된 작업·기록·자동화를 근거와 함께 보여 준다',
  risk: 'A0',
  external: false,
  input: args,
  parameters: { type: 'object', properties: { text: { type: 'string', description: '프로젝트나 목표 이름' } } },
  async run(ctx, a): Promise<ToolOutput> {
    const st = await featureState(ctx.env.DB, 'relations');
    if (!st.on) return { facts: { off: true }, sensitive: [], text: st.reason!, sources: [] };
    const squash = (s: string) => s.toLowerCase().replace(/\s+/g, '');
    const t = squash(`${ctx.userText} ${a.text ?? ''}`);
    const goals = (await all<{ id: string; title: string }>(ctx.env.DB, `SELECT id, title FROM goals ORDER BY updated_at DESC LIMIT 50`)).filter((g) => t.includes(squash(g.title)));
    const p = (await findProjectByText(ctx.env, ctx.userText).catch(() => null)) ?? null;
    if (!p && goals.length !== 1) return { facts: { ok: false, matches: goals.length }, sensitive: [], text: goals.length ? say(ctx, '이름이 같은 목표가 여러 개예요. 작업함에서 골라 주세요(이름만으로 합치지 않아요).', '같은 이름 목표가 여러 개야. 작업함에서 골라 줘.') : say(ctx, '어떤 프로젝트나 목표인지 이름을 말해 주세요. 생활 장부·사람은 화면에서 볼 수 있어요.', '어떤 프로젝트나 목표인지 이름을 말해 줘.'), sources: [{ label: '작업함', href: '/tasks#projects' }] };
    try {
      const g = await relationGraph(ctx.env, ctx.deps, p ? { type: 'project', id: p.id } : { type: 'goal', id: goals[0]!.id });
      return { facts: { nodes: g.nodes.length, lines: graphText(g).split('\n') }, sensitive: ['lines[]'], text: graphText(g), sources: [{ label: p ? '작업함·프로젝트' : '작업함·목표', href: p ? '/tasks#projects' : '/tasks#goaltrack' }] };
    } catch (e) {
      if (e instanceof RelationError) return { facts: { ok: false }, sensitive: [], text: e.message, sources: [] };
      throw e;
    }
  },
};
export const RELATION_TOOLS = [relationView];
