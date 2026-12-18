// 랭 6.0 목표 장면: “이번 주 반품할 거 찾아서 갈 수 있는 시간 잡아줘” → 근거가 있는 기한 + 빈 시간 후보(읽기만).
// 후보를 고르거나 시각을 바꾸는 말은 이어 말하기(dialog/engine.ts)가 받아 캘린더 승인 카드(A3)를 만든다.
// “반품 끝났어” → 이 물건에 딸린 알림만 정리한다. 실제 접수·환불은 확인하지 않았다고 말한다.
import { z } from 'zod';
import type { DialogItem } from '../../../../shared/dialog';
import type { LifeRecordDto } from '../../../../shared/life';
import { CalendarNotConnected, listEvents, notConnectedText } from '../../connectors/gcal';
import { loadDialog } from '../../dialog/store';
import { diffDays, todayKst } from '../../life/dates';
import { applyReturn } from '../../life/multi';
import { listLife } from '../../life/store';
import { fmtKst, hmKst, kstDay } from '../../lib/time';
import { freeSlots, type Busy } from '../../plan/slots';
import { getBuffers } from '../../replan/engine';
import { rangeOf } from './calendar';
import { say, type ToolDef, type ToolOutput } from './types';

const LIFE_CHIP = { label: '생활 정보', href: '/life' };
const CAL_CHIP = { label: 'Google 캘린더', href: 'https://calendar.google.com/' };
const VISIT_MIN = 60;
const MIN = 60_000;
const endOfDay = (d: string) => new Date(`${d}T21:00:00+09:00`);
const md = (d: string) => d.slice(5).replace('-', '/');
const returnable = async (env: Parameters<typeof listLife>[0]) => (await listLife(env, {})).filter((r) => r.status === 'active' && r.recordState === 'normal' && (r.kind === 'purchase' || r.kind === 'delivery') && r.dates.returnDeadline);

const timeArgs = z.object({ text: z.string().max(200).optional() });
export const returnTime: ToolDef<z.infer<typeof timeArgs>> = {
  name: 'return_time',
  label: '반품 시간 찾기',
  description: '반품 기한이 다가온 물건과, 캘린더에서 반품하러 갈 수 있는 빈 시간 후보를 찾는다(제안만, 등록하지 않음)',
  risk: 'A0',
  external: false,
  input: timeArgs,
  parameters: { type: 'object', properties: { text: { type: 'string', description: '예: 이번 주' } } },
  async run(ctx, a): Promise<ToolOutput> {
    const now = ctx.deps.now();
    const today = todayKst(now);
    const t = a.text ?? ctx.userText;
    const range = /(오늘|내일|모레|이번\s*주|다음\s*주)/.test(t) ? rangeOf(t, now) : { from: now, to: new Date(now.getTime() + 14 * 86_400_000), label: '2주 안' };
    const all = (await returnable(ctx.env)).filter((r) => diffDays(today, r.dates.returnDeadline!) >= 0).sort((x, y) => x.dates.returnDeadline!.localeCompare(y.dates.returnDeadline!));
    if (!all.length) return { facts: { count: 0 }, sensitive: [], text: say(ctx, '반품 기한이 남은 물건을 찾지 못했어요. 영수증을 생활 화면 Inbox 에 넣고 기한을 확인해 주세요.', '반품 기한 남은 물건을 못 찾았어. 영수증을 생활 화면 Inbox 에 넣고 기한을 확인해 줘.'), sources: [LIFE_CHIP] };
    // 그 기간에 마감인 것 먼저. 없으면 가장 가까운 것을, 다르다고 밝히고
    const last = kstDay(new Date(range.to.getTime() - 1));
    const due = all.filter((r) => r.dates.returnDeadline! <= last);
    const recs = (due.length ? due : all).slice(0, 3);
    const evidence = (r: LifeRecordDto) => `기한 ${md(r.dates.returnDeadline!)}(D-${diffDays(today, r.dates.returnDeadline!)}) · 근거: 생활 장부, ${r.sourceLabel}`;
    const head = due.length ? say(ctx, `${range.label} 안에 반품 기한이 끝나는 물건 ${due.length}개예요.`, `${range.label} 안에 반품 기한 끝나는 물건 ${due.length}개야.`) : say(ctx, `${range.label} 안에 끝나는 반품은 없어요. 가장 가까운 것이에요.`, `${range.label} 안에 끝나는 반품은 없어. 가장 가까운 거야.`);
    const things = recs.map((r) => `— ${r.name} · ${evidence(r)}`);

    let evs: Busy[];
    try {
      const b = await getBuffers(ctx.env);
      evs = (await listEvents(ctx.env, ctx.deps, new Date(now.getTime() - 86_400_000), new Date(range.to.getTime() + 86_400_000), { fresh: true })).map((e) => ({ start: e.start, end: e.end, allDay: e.allDay, beforeMin: b.beforeMin, afterMin: b.afterMin }));
    } catch (err) {
      return { facts: { count: recs.length, calendar: false }, sensitive: [], text: [head, ...things, err instanceof CalendarNotConnected ? notConnectedText(err.reason) : say(ctx, '캘린더를 읽지 못해 갈 시간은 찾지 못했어요.', '캘린더를 못 읽어서 갈 시간은 못 찾았어.')].join('\n'), sources: [LIFE_CHIP, { label: '설정·캘린더', href: '/settings' }], alert: true };
    }
    // 30분 뒤부터, 정각·30분 단위, 기한 날 저녁 9시 전에 끝나게. 물건이 여럿이면 하나씩, 하나면 다른 날 우선으로 3개
    const list: DialogItem[] = [];
    const taken: Busy[] = [];
    const add = (r: LifeRecordDto, n: number) => {
      const to = new Date(Math.min(range.to.getTime(), endOfDay(r.dates.returnDeadline!).getTime()));
      for (let i = 0; i < n; i++) {
        const seen = new Set(list.filter((x) => x.id === r.id).map((x) => kstDay(new Date(x.start))));
        const starts = freeSlots([...evs, ...taken], new Date(now.getTime() + 30 * MIN), to)
          .map((s) => ({ s: new Date(Math.ceil(s.start.getTime() / (30 * MIN)) * 30 * MIN), e: s.end }))
          .filter((s) => s.s.getTime() + VISIT_MIN * MIN <= s.e.getTime());
        const hit = starts.find((s) => !seen.has(kstDay(s.s))) ?? starts[0];
        if (!hit) return;
        const start = hit.s.toISOString();
        const end = new Date(hit.s.getTime() + VISIT_MIN * MIN).toISOString();
        taken.push({ start, end });
        list.push({ ref: `slot:${r.id}:${start}`, kind: 'slot', id: r.id, title: `${r.name} 반품`, start, end, allDay: false, etag: null, until: endOfDay(r.dates.returnDeadline!).toISOString() });
      }
    };
    for (const r of recs) add(r, recs.length === 1 ? 3 : 1);
    const without = recs.filter((r) => !list.some((x) => x.id === r.id)).map((r) => say(ctx, `${r.name}: 기한 전에 ${VISIT_MIN}분 비는 시간이 없어요.`, `${r.name}: 기한 전에 ${VISIT_MIN}분 비는 시간이 없어.`));
    return {
      facts: { count: recs.length, items: recs.map((r) => ({ name: r.name, deadline: r.dates.returnDeadline! })), slots: list.map((x) => ({ title: x.title, start: x.start, end: x.end })) },
      sensitive: ['items[].name', 'slots[].title'],
      text: [head, ...things, ...(list.length ? [say(ctx, `갈 수 있는 시간(${VISIT_MIN}분 기준, 이동 시간은 설정한 완충만 반영):`, `갈 수 있는 시간(${VISIT_MIN}분 기준, 이동 시간은 설정한 완충만):`), ...list.map((x, i) => `${i + 1}. ${x.title} ${fmtKst(new Date(x.start))}~${hmKst(new Date(x.end))}`)] : []), ...without, list.length ? say(ctx, '번호로 고르거나 “두 번째 거, 한 시간 뒤로”처럼 말해 주세요. 아직 등록하지 않았어요.', '번호로 고르거나 “두 번째 거, 한 시간 뒤로”처럼 말해 줘. 아직 등록 안 했어.') : ''].filter(Boolean).join('\n'),
      sources: [LIFE_CHIP, CAL_CHIP],
      list,
    };
  },
};

const doneArgs = z.object({ text: z.string().max(200).optional() });
export const returnDone: ToolDef<z.infer<typeof doneArgs>> = {
  name: 'return_done',
  label: '반품 정리',
  description: '사용자가 반품을 끝냈다고 하면 그 물건에 딸린 마감 알림만 정리하고 장부에 반품으로 표시한다(환불 여부는 확인하지 않음)',
  risk: 'A1',
  external: false,
  input: doneArgs,
  parameters: { type: 'object', properties: { text: { type: 'string' } } },
  async run(ctx, a): Promise<ToolOutput> {
    const now = ctx.deps.now();
    const squash = (s: string) => s.toLowerCase().replace(/\s+/g, '');
    const t = squash(`${ctx.userText} ${a.text ?? ''}`);
    const open = await returnable(ctx.env);
    const named = (rs: LifeRecordDto[]) => rs.filter((r) => t.includes(squash(r.name)) || r.name.split(/\s+/).some((w) => w.length >= 2 && t.includes(w.toLowerCase())));
    let hits = named(open);
    // 이름이 없으면 방금 이야기한 물건, 그것도 없으면 하나뿐일 때만
    if (!hits.length) {
      const d = ctx.session ? await loadDialog(ctx.env.DB, ctx.session, now) : null;
      const item = d && !d.expired ? d.state.list.find((x) => x.ref === d.state.selectedRef) : null;
      hits = open.filter((r) => r.id === (item?.lifeId ?? (item?.kind === 'slot' ? item.id : null)));
      if (!hits.length && open.length === 1) hits = open;
    }
    if (hits.length !== 1) {
      const doneBefore = !hits.length && (await listLife(ctx.env, { includeEnded: true })).some((r) => r.recordState === 'returned');
      const list = (hits.length ? hits : open).slice(0, 5);
      const text = list.length
        ? say(ctx, `어떤 물건인지 이름으로 말해 주세요.\n${list.map((r) => `— ${r.name} · 기한 ${md(r.dates.returnDeadline!)}`).join('\n')}`, `어떤 물건인지 이름으로 말해 줘.\n${list.map((r) => `— ${r.name} · 기한 ${md(r.dates.returnDeadline!)}`).join('\n')}`)
        : doneBefore
          ? say(ctx, '이미 반품으로 정리했어요. 남은 반품은 없어요.', '이미 반품으로 정리했어. 남은 반품은 없어.')
          : say(ctx, '정리할 반품 기록을 찾지 못했어요.', '정리할 반품 기록을 못 찾았어.');
      return { facts: { ok: false, matches: hits.length }, sensitive: [], text, sources: [LIFE_CHIP] };
    }
    const r = hits[0]!;
    // 보증·가격 감시는 묻지 않고 끄지 않는다(화면에서 고를 수 있음)
    const done = await applyReturn(ctx.env, now, r.id, { warranty: true, priceWatch: true });
    return {
      facts: { ok: true, remindersCancelled: done.remindersCancelled },
      sensitive: [],
      text: say(ctx, `“${r.name}” 반품 마감 알림을 정리했어요${done.remindersCancelled ? `(예약 알림 ${done.remindersCancelled}개 취소)` : ''}. 보증과 가격 감시, 따로 만든 알림은 그대로예요. 실제 접수와 환불은 제가 확인하지 않았어요.`, `“${r.name}” 반품 마감 알림 정리했어${done.remindersCancelled ? `(예약 알림 ${done.remindersCancelled}개 취소)` : ''}. 보증이랑 가격 감시, 따로 만든 알림은 그대로야. 실제 접수랑 환불은 내가 확인 안 했어.`),
      sources: [LIFE_CHIP],
    };
  },
};
export const RETURN_TOOLS = [returnTime, returnDone];
