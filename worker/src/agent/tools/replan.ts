// R50-02 대화 도구.
// schedule_block(A0): "내일 13~18시에 3시간 잡아줘" → 후보 최대 3개 또는 이유와 선택지(범위 연장·분할·다른 날). 쓰지 않는다.
// schedule_apply(A3): 고른 후보로 일정을 만든다. 승인 카드에 전후 차이·충돌·영향받는 알림. 승인 직전·실행 직전에 캐시 없이 다시 읽고,
//   근거 일정이 바뀌었으면 쓰지 않고 이 제안만 다시 계산해 보여 준다. 여러 개 중 일부만 만들어지면 실제 반영 내역과
//   되돌리기 선택지(별도 승인 카드)를 준다.
import { z } from 'zod';
import { calendarStatus, createEvent, findByRangKey, notConnectedText } from '../../connectors/gcal';
import { all } from '../../lib/db';
import { fmtKst, hmKst } from '../../lib/time';
import { withEffect } from '../../verify/effects';
import { describeProposal, getBuffers, getProposal, lastProposal, parseReplan, pickCandidate, propose, recheck } from '../../replan/engine';
import type { ReplanCandidate } from '../../../../shared/replan';
import { say, type ToolContext, type ToolDef, type ToolOutput } from './types';

const CHIP = { label: 'Google 캘린더', href: 'https://calendar.google.com/' };
const partsText = (c: ReplanCandidate) => c.parts.map((x) => `${fmtKst(new Date(x.start))}~${hmKst(new Date(x.end))}`).join(' + ');
async function notReady(ctx: ToolContext): Promise<string | null> {
  const s = await calendarStatus(ctx.env);
  return s.connected ? null : notConnectedText(s.needsReauth ? 'reauth' : s.configured ? 'not_connected' : 'not_configured');
}

const blockArgs = z.object({ text: z.string().min(1).max(300) });
export const scheduleBlock: ToolDef<z.infer<typeof blockArgs>> = {
  name: 'schedule_block',
  label: '시간 찾기',
  description: '말한 범위(예: 내일 13~18시)에서 필요한 시간(예: 3시간)을 고정 일정·준비·휴식 완충을 빼고 찾아 후보 최대 3개를 보여 준다. 쓰지 않는다',
  risk: 'A0',
  external: false,
  input: blockArgs,
  parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  async run(ctx, a): Promise<ToolOutput> {
    const nr = await notReady(ctx);
    if (nr) return { facts: { connected: false }, sensitive: [], text: nr, sources: [{ label: '설정·캘린더', href: '/settings' }] };
    const r = parseReplan(a.text, ctx.deps.now(), await getBuffers(ctx.env));
    if (!r) return { facts: { ok: false }, sensitive: [], text: say(ctx, '어느 범위에서 몇 시간이 필요한지 말해 주세요. 예: 내일 13~18시에 3시간 잡아줘', '범위랑 시간을 말해 줘. 예: 내일 13~18시에 3시간'), sources: [] };
    if ('missing' in r) return { facts: { ok: false, missing: r.missing }, sensitive: [], text: say(ctx, `${r.missing}를 알려 주세요.`, `${r.missing} 알려 줘.`), sources: [] };
    try {
      const p = await propose(ctx.env, ctx.deps, r);
      return { facts: { proposalId: p.id, candidates: p.candidates.length, shortfall: !!p.shortfall }, sensitive: [], text: describeProposal(p), sources: [CHIP] };
    } catch (e) {
      return { facts: { ok: false }, sensitive: [], text: say(ctx, `캘린더를 읽지 못해 후보를 만들지 못했어요(${(e as Error).message.slice(0, 60)}).`, '캘린더를 못 읽어서 후보를 못 만들었어.'), sources: [CHIP], alert: true };
    }
  },
};

const applyArgs = z.object({
  proposalId: z.string().max(40).optional(),
  no: z.number().int().min(1).max(3).optional(),
  option: z.enum(['extend', 'split', 'otherDay']).optional(),
  // plan 이 확정한 값
  parts: z.array(z.object({ start: z.string().datetime(), end: z.string().datetime() })).max(6).optional(),
  title: z.string().max(80).optional(),
});
export const scheduleApply: ToolDef<z.infer<typeof applyArgs>> = {
  name: 'schedule_apply',
  label: '시간 잡기',
  description: '시간 찾기에서 고른 후보(번호) 또는 선택지(범위 연장·나눠서·다른 날)로 캘린더 일정을 만든다(항상 승인 필요)',
  risk: 'A3',
  external: true,
  input: applyArgs,
  parameters: { type: 'object', properties: { no: { type: 'integer' }, option: { type: 'string', enum: ['extend', 'split', 'otherDay'] } } },
  async plan(ctx, a) {
    const refuse = (t: string) => ({ title: '시간 잡기', what: '', where: '', reversible: '', refuse: t });
    const nr = await notReady(ctx);
    if (nr) return refuse(nr);
    const now = ctx.deps.now();
    const p = a.proposalId ? await getProposal(ctx.env, a.proposalId) : await lastProposal(ctx.env, now);
    if (!p || p.expiresAt <= now.toISOString()) return refuse(say(ctx, '고를 후보가 없어요(30분 지나면 사라져요). 먼저 “내일 13~18시에 3시간 잡아줘”처럼 말해 주세요.', '고를 후보가 없어. 먼저 범위랑 시간을 말해 줘.'));
    // 승인 카드를 만들기 전에 캐시 없이 다시 읽는다
    const rc = await recheck(ctx.env, ctx.deps, p);
    if (rc.changed) return refuse([say(ctx, '그사이 일정이 바뀌어 후보를 다시 계산했어요.', '일정이 바뀌어서 다시 계산했어.'), ...rc.diff.map((d) => `— ${d}`), describeProposal(rc.next)].join('\n'));
    const c = pickCandidate(p, a.no ?? 1, a.option);
    if (!c) return refuse(say(ctx, a.option ? '그 선택지는 이번 제안에 없어요.' : `${a.no ?? 1}번 후보가 없어요.`, '그 후보는 없어.') + '\n' + describeProposal(p));
    if (c.outsideWindow && a.option !== 'extend') return refuse(say(ctx, '요청한 범위 밖이라 “범위 늘려서 잡아줘”라고 동의해 주셔야 해요.', '범위 밖이야. “범위 늘려서 잡아줘”라고 해 줘.'));
    // 영향받는 알림: 새 일정 시간 안에 울릴 예약 알림
    const reminders = (await all<{ title: string; due_at: string }>(ctx.env.DB, `SELECT title, due_at FROM tasks WHERE tool = 'reminder' AND status = 'planned' AND due_at IS NOT NULL`)).filter((t) => c.parts.some((x) => t.due_at >= x.start && t.due_at < x.end));
    const r = p.request;
    return {
      title: c.parts.length > 1 ? `시간 잡기(${c.parts.length}개)` : '시간 잡기',
      what: [
        `“${r.title}” ${partsText(c)}`,
        `전: ${fmtKst(new Date(r.windowStart))}~${hmKst(new Date(r.windowEnd))} 범위에 고정 일정 ${p.evidence.length}개 → 후: 새 일정 ${c.parts.length}개 추가(기존 일정은 그대로)`,
        c.outsideWindow ? '요청 범위 밖까지 늘림(동의함)' : null,
        '충돌: 없음(승인 직전 다시 확인)',
        reminders.length ? `이 시간에 울릴 알림: ${reminders.map((t) => `${t.title} ${fmtKst(new Date(t.due_at))}`).join(', ')}` : '영향받는 알림: 없음',
      ]
        .filter(Boolean)
        .join('\n'),
      where: 'Google 캘린더(기본 캘린더) · Asia/Seoul',
      reversible: '만든 일정은 캘린더에서 지우거나 “그 일정 취소해 줘”로 되돌릴 수 있음',
      dueAt: c.parts[0]!.start,
      resolvedArgs: { proposalId: p.id, no: c.no, option: a.option, parts: c.parts, title: r.title },
    };
  },
  async run(ctx, a): Promise<ToolOutput> {
    const p = a.proposalId ? await getProposal(ctx.env, a.proposalId) : null;
    if (!p || !a.parts?.length) return { facts: { ok: false }, sensitive: [], text: say(ctx, '승인한 후보 정보를 찾지 못해 만들지 않았어요.', '후보 정보를 못 찾아서 안 만들었어.'), sources: [] };
    // 실행 직전에도 캐시 없이 다시 읽는다. 바뀌었으면 쓰지 않고 이 제안만 다시 계산
    const rc = await recheck(ctx.env, ctx.deps, p);
    if (rc.changed) return { facts: { ok: false, changed: true, diff: rc.diff }, sensitive: [], text: [say(ctx, '승인 사이에 일정이 바뀌어 만들지 않았어요. 다시 계산한 후보예요.', '그사이 일정이 바뀌어서 안 만들었어. 다시 계산했어.'), ...rc.diff.map((d) => `— ${d}`), describeProposal(rc.next)].join('\n'), sources: [CHIP], alert: true };
    const made: { id: string; etag: string | null; start: string; end: string }[] = [];
    let failure: string | null = null;
    for (const [i, part] of a.parts.entries()) {
      const rangKey = `rk_${ctx.taskId ?? p.id}_${i}`;
      try {
        const r = await withEffect(ctx.env, ctx.deps.now, { key: `gcal:create:${rangKey}`, tool: 'schedule_apply', cardId: ctx.taskId, targetRef: 'gcal:new' }, () => createEvent(ctx.env, ctx.deps, { title: a.title ?? p.request.title, start: part.start, end: part.end, allDay: false, rangKey }), () => findByRangKey(ctx.env, ctx.deps, rangKey));
        if (r.kind === 'unknown') {
          failure = r.detail;
          break;
        }
        const e = r.kind === 'already' ? await findByRangKey(ctx.env, ctx.deps, rangKey) : r.value;
        if (e) made.push({ id: e.id, etag: e.etag, start: e.start, end: e.end });
      } catch (e) {
        failure = (e as Error).message.slice(0, 120);
        break;
      }
    }
    if (!failure) return { facts: { ok: true, created: made.length, eventIds: made.map((m) => m.id) }, sensitive: [], text: say(ctx, `캘린더에 “${a.title ?? p.request.title}” ${made.length}개를 넣었어요: ${made.map((m) => fmtKst(new Date(m.start))).join(', ')}`, `“${a.title}” ${made.length}개 넣었어.`), sources: [CHIP] };
    // 일부만 반영: 실제 반영 내역 + 되돌리기(별도 승인 카드)
    const lines = [say(ctx, `${a.parts.length}개 중 ${made.length}개만 만들었어요(실패: ${failure}).`, `${a.parts.length}개 중 ${made.length}개만 만들었어.`), ...made.map((m) => `— 반영됨: ${fmtKst(new Date(m.start))}~${hmKst(new Date(m.end))}`), ...a.parts.slice(made.length).map((x) => `— 반영 안 됨: ${fmtKst(new Date(x.start))}`)];
    const cards: string[] = [];
    if (made.length) {
      const { proposeApproval } = await import('../loop');
      for (const m of made) {
        const id = await proposeApproval(ctx.env, ctx.deps, ctx.settings, 'calendar_delete', { query: a.title ?? p.request.title, eventId: m.id, etag: m.etag, title: a.title ?? p.request.title }).catch(() => null);
        if (id) cards.push(id);
      }
      lines.push(cards.length ? say(ctx, `되돌리려면 작업함의 “일정 삭제” 카드 ${cards.length}장을 승인하세요(따로 승인해야 지워요). 남은 부분은 “${p.request.title} 나머지 다시 잡아줘”처럼 다시 요청할 수 있어요.`, `되돌리려면 삭제 카드 ${cards.length}장 승인해.`) : say(ctx, '되돌리기 카드를 만들지 못했어요. 캘린더에서 직접 지워 주세요.', '되돌리기 카드를 못 만들었어.'));
    }
    return { facts: { ok: false, partial: true, created: made.length, total: a.parts.length, compensationCards: cards }, sensitive: [], text: lines.join('\n'), sources: [CHIP], alert: true };
  },
};

export const REPLAN_TOOLS = [scheduleBlock, scheduleApply];
