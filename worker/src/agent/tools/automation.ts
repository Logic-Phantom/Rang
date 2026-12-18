// R50-03 대화 도구: "비 오면 외출 1시간 전에 알려줘" → 미리보기+모의 실행(저장 안 함), "그 자동화 저장해줘" → 저장·켜기.
import { z } from 'zod';
import { createAutomation, dryRun, listAutomations, AutomationError } from '../../automation/engine';
import { parseAutomationKo } from '../../automation/spec';
import type { AutomationDraftDto } from '../../../../shared/automation';
import { featureOn } from '../../lib/features';
import { getSetting, putSetting } from '../../lib/kv';
import { workflowList } from '../../workflows/tracker';
import { say, type ToolContext, type ToolDef, type ToolOutput } from './types';

const CHIP = { label: '설정·자동화', href: '/settings#automations' };
const DRAFT_KEY = 'automation.draft';
const DRAFT_TTL = 30 * 60_000;
const OFF = (ctx: ToolContext): ToolOutput => ({ facts: { off: true }, sensitive: [], text: say(ctx, '조건부 자동화가 꺼져 있어요(마이그레이션 0011 또는 설정의 롤백 플래그).', '조건부 자동화가 꺼져 있어.'), sources: [] });
const EXAMPLES = '예: “비 오면 외출 1시간 전에 알려줘”, “칩플리 2번 연속 실패하면 알려줘”, “고정비가 지난달보다 10만 원 이상 늘면 알려줘”, “재고 있고 배송비 포함 10만 원 이하면 알려줘”';

const proposeArgs = z.object({ text: z.string().min(1).max(300) });
export const automationPropose: ToolDef<z.infer<typeof proposeArgs>> = {
  name: 'automation_propose',
  label: '자동화 미리보기',
  description: '조건부 자동화 문장을 허용된 조건·동작으로 바꿔 미리보기와 모의 실행 결과를 보여 준다(저장하지 않음)',
  risk: 'A0',
  external: false,
  input: proposeArgs,
  parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  async run(ctx, a): Promise<ToolOutput> {
    if (!(await featureOn(ctx.env.DB, 'automation'))) return OFF(ctx);
    const d = parseAutomationKo(a.text, workflowList(ctx.env));
    if (!d) return { facts: { ok: false }, sensitive: [], text: say(ctx, `지원하는 조건으로 바꾸지 못했어요. ${EXAMPLES}`, `지원하는 조건으로 못 바꿨어. ${EXAMPLES}`), sources: [CHIP] };
    if ('refuse' in d) return { facts: { ok: false }, sensitive: [], text: d.refuse, sources: [CHIP] };
    const now = ctx.deps.now();
    await putSetting(ctx.env.DB, DRAFT_KEY, { draft: d, expiresAt: new Date(now.getTime() + DRAFT_TTL).toISOString() }, now);
    const dry = await dryRun(ctx.env, ctx.deps, d);
    return {
      facts: { ok: true, template: d.template, met: dry.met },
      sensitive: [],
      text: [`“${d.name}” 미리보기`, d.preview, ...d.notes.map((n) => `참고: ${n}`), `지금 값으로 모의 실행: ${dry.facts.join(' / ')} → ${dry.result}`, say(ctx, '“그 자동화 저장해 줘”라고 하면 저장하고 켜요.', '“저장해 줘”라고 하면 켤게.')].join('\n'),
      sources: [CHIP],
    };
  },
};

const saveArgs = z.object({});
export const automationSave: ToolDef<z.infer<typeof saveArgs>> = {
  name: 'automation_save',
  label: '자동화 저장',
  description: '방금 미리보기한 조건부 자동화를 저장하고 켠다',
  risk: 'A1',
  external: false,
  input: saveArgs,
  parameters: { type: 'object', properties: {} },
  async run(ctx): Promise<ToolOutput> {
    if (!(await featureOn(ctx.env.DB, 'automation'))) return OFF(ctx);
    const now = ctx.deps.now();
    const s = await getSetting<{ draft: AutomationDraftDto; expiresAt: string } | null>(ctx.env.DB, DRAFT_KEY, null);
    if (!s || s.expiresAt <= now.toISOString()) return { facts: { ok: false }, sensitive: [], text: say(ctx, `저장할 미리보기가 없어요(30분 지나면 사라져요). ${EXAMPLES}`, '저장할 미리보기가 없어.'), sources: [CHIP] };
    try {
      const a = await createAutomation(ctx.env, now, s.draft);
      await putSetting(ctx.env.DB, DRAFT_KEY, null, now);
      return { facts: { ok: true, id: a.id }, sensitive: [], text: say(ctx, `“${a.name}”을 저장하고 켰어요. 설정의 자동화에서 끄기·편집·삭제·실행 기록을 볼 수 있어요.`, `“${a.name}” 저장하고 켰어.`), sources: [CHIP] };
    } catch (e) {
      if (e instanceof AutomationError) return { facts: { ok: false }, sensitive: [], text: e.message, sources: [CHIP] };
      throw e;
    }
  },
};

export const automationList: ToolDef<z.infer<typeof saveArgs>> = {
  name: 'automation_list',
  label: '자동화 목록',
  description: '저장한 조건부 자동화와 상태',
  risk: 'A0',
  external: false,
  input: saveArgs,
  parameters: { type: 'object', properties: {} },
  async run(ctx): Promise<ToolOutput> {
    if (!(await featureOn(ctx.env.DB, 'automation'))) return OFF(ctx);
    const xs = await listAutomations(ctx.env);
    if (!xs.length) return { facts: { count: 0 }, sensitive: [], text: say(ctx, `저장한 자동화가 없어요. ${EXAMPLES}`, '저장한 자동화가 없어.'), sources: [CHIP] };
    return { facts: { count: xs.length }, sensitive: [], text: xs.map((a, i) => `${i + 1}. ${a.name} — ${a.enabled ? '켜짐' : '꺼짐'} · ${a.runCount}회 실행`).join('\n'), sources: [CHIP] };
  },
};

export const AUTOMATION_TOOLS = [automationPropose, automationSave, automationList];
