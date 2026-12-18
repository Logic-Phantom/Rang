// R45-02 대화 도구: "작년에 산 전자제품 중 아직 보증 남은 거 찾아줘" 같은 내 기록 찾기.
// 기록 화면의 통합 검색(searchAll)을 그대로 쓰고, 해석한 범위와 못 찾아본 곳을 답에 함께 적는다.
// 제목에는 금액·사람 이름이 섞일 수 있어 sensitive 로 표시한다(LLM 경로에서는 자리표시자).
import { z } from 'zod';
import { SEARCH_TYPE_LABEL } from '../../../../shared/timeline';
import { searchAll } from '../../search/search';
import type { Json } from '../vault';
import { say, type ToolDef, type ToolOutput } from './types';

const HISTORY_CHIP = { label: '기록', href: '/history' };
const SHOW = 5;

const day = (at: string | null) => {
  if (!at) return '';
  if (at.endsWith('T00:00:00+09:00')) return at.slice(2, 10).replace(/-/g, '.');
  return new Date(new Date(at).getTime() + 9 * 3_600_000).toISOString().slice(2, 10).replace(/-/g, '.');
};

const args = z.object({ query: z.string().min(1).max(200) });
export const historySearch: ToolDef<z.infer<typeof args>> = {
  name: 'history_search',
  label: '기록 찾기',
  description: '내 기록(기억·대화 요약·생활 장부·Inbox·작업·실행·일정·활동·사람)에서 찾는다. 기간(작년·지난달·최근 N일)·종류(산 것·작업·일정)·조건(보증 남은·실패·복구 안 된)을 말에서 해석한다. 웹 검색이 아니다',
  risk: 'A0',
  external: false,
  input: args,
  parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  async run(ctx, a): Promise<ToolOutput> {
    try {
      const r = await searchAll(ctx.env, ctx.deps, a.query);
      const sc = r.scope;
      const scope = [sc.range?.label, sc.types.length ? sc.types.map((t) => SEARCH_TYPE_LABEL[t]).join('·') : null, ...sc.conditions, sc.terms.length ? `“${sc.terms.join(' ')}”` : null].filter(Boolean).join(' · ');
      const scopeLine = scope ? say(ctx, `찾은 범위: ${scope}`, `찾은 범위: ${scope}`) : '';
      const excluded = sc.excluded.map((e) => `(못 찾아본 곳) ${e}`);
      const facts: Record<string, Json> = { count: r.hits.length, scope: { range: sc.range?.label ?? null, types: sc.types, conditions: sc.conditions, excluded: sc.excluded } };
      if (!r.hits.length) {
        return { facts, sensitive: [], text: [say(ctx, '기록에서 맞는 걸 찾지 못했어요.', '기록에서 맞는 걸 못 찾았어.'), scopeLine, ...excluded].filter(Boolean).join('\n'), sources: [HISTORY_CHIP] };
      }
      const top = r.hits.slice(0, SHOW);
      facts.hits = top.map((h) => ({ type: h.type, title: h.title, at: h.at, reason: h.reason }));
      const lines = top.map((h) => `— ${h.title} · ${SEARCH_TYPE_LABEL[h.type]}${h.at ? ` · ${day(h.at)}` : ''}${h.reason ? ` · ${h.reason}` : ''}`);
      const more = r.hits.length > SHOW ? say(ctx, `나머지 ${r.hits.length - SHOW}건은 기록 화면에서 볼 수 있어요.`, `나머지 ${r.hits.length - SHOW}건은 기록 화면에서 봐.`) : '';
      const head = say(ctx, `기록에서 ${r.hits.length}건 찾았어요.`, `기록에서 ${r.hits.length}건 찾았어.`);
      return { facts, sensitive: ['hits[].title'], text: [head, ...lines, more, scopeLine, ...excluded].filter(Boolean).join('\n'), sources: [HISTORY_CHIP] };
    } catch {
      return { facts: { available: false }, sensitive: [], text: say(ctx, '기록을 찾지 못했어요. 잠시 뒤 다시 해 주세요.', '기록을 못 찾았어. 잠시 뒤 다시 해 줘.'), sources: [], alert: true };
    }
  },
};

export const HISTORY_TOOLS = [historySearch];
