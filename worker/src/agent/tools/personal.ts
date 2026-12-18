// R50-04 대화 도구: "두 시간만 집중할게" → 집중 모드(끝 시각 저장), "회의 끝" → 끄고 남은 유효 알림 요약, "지금 무슨 모드야?"
import { z } from 'zod';
import { MODE_DESC, MODE_LABEL, MODES, type ModeSummaryDto } from '../../../../shared/personal';
import { featureOn } from '../../lib/features';
import { hmKst } from '../../lib/time';
import { endMode, modeState, ModeError, startMode } from '../../personal/modes';
import { say, type ToolContext, type ToolDef, type ToolOutput } from './types';

const CHIP = { label: '설정·모드', href: '/settings#modes' };
const args = z.object({ op: z.enum(['start', 'end', 'status']), mode: z.enum(MODES).exclude(['general']).nullable().optional(), until: z.string().datetime().nullable().optional() }).strict();
const summaries = (xs: ModeSummaryDto[]) => xs.map((s) => s.text).join('\n');

export const modeSet: ToolDef<z.infer<typeof args>> = {
  name: 'mode_set',
  label: '모드',
  description: '집중·업무·외출·수면·회의·절약·프라이버시 모드를 켜고 끄거나 지금 모드를 알려 준다(승인을 대신하지 않음)',
  risk: 'A1',
  external: false,
  input: args,
  parameters: { type: 'object', properties: { op: { type: 'string', enum: ['start', 'end', 'status'] }, mode: { type: 'string' }, until: { type: 'string' } }, required: ['op'] },
  async run(ctx: ToolContext, a): Promise<ToolOutput> {
    if (!(await featureOn(ctx.env.DB, 'personal'))) return { facts: { off: true }, sensitive: [], text: say(ctx, '모드 기능이 꺼져 있어요(마이그레이션 0011 또는 설정의 롤백 플래그).', '모드 기능이 꺼져 있어.'), sources: [] };
    const now = ctx.deps.now();
    if (a.op === 'status') {
      const st = await modeState(ctx.env, now);
      const text = st.active.length ? st.active.map((m) => `${MODE_LABEL[m.mode]} 모드${m.until ? `(${hmKst(new Date(m.until))}까지)` : ''} — ${MODE_DESC[m.mode]}`).join('\n') : say(ctx, '지금은 일반 모드예요.', '지금은 일반 모드야.');
      return { facts: { modes: st.active.map((m) => m.mode) }, sensitive: [], text, sources: [CHIP] };
    }
    if (a.op === 'end') {
      const r = await endMode(ctx.env, ctx.deps, a.mode ?? null);
      if (!r.ended.length) return { facts: { ended: 0 }, sensitive: [], text: say(ctx, a.mode ? `${MODE_LABEL[a.mode]} 모드는 켜져 있지 않아요.` : '켜진 모드가 없어요.', '켜진 모드가 없어.'), sources: [CHIP] };
      return { facts: { ended: r.ended.length }, sensitive: [], text: summaries(r.ended), sources: [CHIP] };
    }
    if (!a.mode) return { facts: { ok: false }, sensitive: [], text: '어떤 모드를 켤지 알려 주세요.', sources: [CHIP] };
    try {
      const r = await startMode(ctx.env, ctx.deps, a.mode, a.until ? new Date(a.until) : null);
      const m = r.state.active.find((x) => x.mode === a.mode)!;
      const head = say(ctx, `${MODE_LABEL[a.mode]} 모드를 켰어요${m.until ? `. ${hmKst(new Date(m.until))}에 끝나요` : '. 끌 때까지 유지돼요'}.`, `${MODE_LABEL[a.mode]} 모드 켰어${m.until ? `, ${hmKst(new Date(m.until))}에 끝나` : ''}.`);
      const body = `${MODE_DESC[a.mode]}. 승인이 필요한 일은 모드와 상관없이 그대로 카드로 물어봐요.`;
      return { facts: { mode: a.mode, until: m.until }, sensitive: [], text: [r.ended.length ? summaries(r.ended) : null, head, body].filter(Boolean).join('\n'), sources: [CHIP] };
    } catch (e) {
      if (e instanceof ModeError) return { facts: { ok: false }, sensitive: [], text: e.message, sources: [CHIP] };
      throw e;
    }
  },
};

export const PERSONAL_TOOLS = [modeSet];
