// 예약한 알림을 말로 보고 취소하기(D-86). 작업함의 "취소"와 같은 처리다.
import { all } from '../../lib/db';
import { audit } from '../../lib/kv';
import { pokeAgenda } from '../../agenda/Agenda';
import { fmtKst, kstParts } from '../../lib/time';
import { similarity } from '../../memory/memory2';
import { addTaskEvent, setTaskStatus } from '../repo';
import { normalizeWhen, saysDay } from '../timeparse';
import { rangeOf } from './calendar';
import { say, type ToolContext, type ToolOutput } from './types';

export interface ReminderRow {
  id: string;
  title: string;
  due_at: string | null;
  plan_json: string;
}
const CHIP = { label: '작업함·예약 알림', href: '/tasks' };

export const reminderText = (r: Pick<ReminderRow, 'plan_json' | 'title'>) => (JSON.parse(r.plan_json || '{}') as { message?: string }).message ?? r.title.replace(/^알림:\s*/, '');
export const reminderLine = (r: ReminderRow) => `${r.due_at ? `${fmtKst(new Date(r.due_at))} ` : ''}“${reminderText(r)}”`;

export async function cancelTaskRow(ctx: ToolContext, id: string): Promise<void> {
  const now = ctx.deps.now();
  await setTaskStatus(ctx.env.DB, now, id, 'cancelled');
  await addTaskEvent(ctx.env.DB, now, id, 'cancelled', '말로 취소함');
  await audit(ctx.env.DB, now, 'task.cancel', id, 'reminder');
  await pokeAgenda(ctx.env).catch(() => undefined);
}

/** 앞으로 울릴 알림. 말에 날이나 시각이 있으면 그것만 */
async function planned(ctx: ToolContext, query: string): Promise<{ rows: ReminderRow[]; label: string }> {
  const now = ctx.deps.now();
  const rows = await all<ReminderRow>(ctx.env.DB, `SELECT id, title, due_at, plan_json FROM tasks WHERE status = 'planned' AND tool = 'reminder' AND due_at >= ? ORDER BY due_at`, now.toISOString());
  const day = saysDay(query) || /(주말|(이번|다음)\s*[주달])/.test(normalizeWhen(query)) ? rangeOf(query, now) : null;
  const hour = /(\d{1,2})\s*시(?!간)/.exec(normalizeWhen(query))?.[1];
  return {
    label: day ? `${day.label} ` : '',
    rows: rows.filter((r) => {
      const at = new Date(r.due_at!);
      if (day && (at < day.from || at >= day.to)) return false;
      return !hour || kstParts(at).h % 12 === Number(hour) % 12;
    }),
  };
}

export async function reminderList(ctx: ToolContext, query: string): Promise<ToolOutput> {
  const { rows, label } = await planned(ctx, query);
  if (!rows.length) return { facts: { count: 0 }, sensitive: [], text: say(ctx, `${label}예약한 알림이 없어요.`, `${label}예약한 알림이 없어.`), sources: [CHIP] };
  return {
    facts: { count: rows.length, reminders: rows.map((r) => ({ at: r.due_at, message: reminderText(r) })) },
    sensitive: ['reminders[].message'],
    text: [say(ctx, `${label}예약한 알림 ${rows.length}개예요.`, `${label}예약한 알림 ${rows.length}개야.`), ...rows.slice(0, 10).map((r) => `— ${reminderLine(r)}`), rows.length > 10 ? `— 외 ${rows.length - 10}개` : ''].filter(Boolean).join('\n'),
    sources: [CHIP],
  };
}

/** "약 먹기 알림 취소해줘". 하나로 정해질 때만 취소한다 */
export async function reminderCancel(ctx: ToolContext, query: string): Promise<ToolOutput> {
  const { rows } = await planned(ctx, query);
  const name = normalizeWhen(query)
    .replace(/(알림|알람|리마인더)[\s\S]*$/, ' ')
    .replace(/(?:(?:\d{1,2}\s*월\s*)?\d{1,2}\s*일|오늘|내일|모레|[일월화수목금토]요일|새벽|아침|오전|낮|오후|저녁|밤|\d{1,2}\s*시(?:\s*(?:반|\d{1,2}\s*분))?|예약한|맞춘|방금|그|내)(?:에|의)?(?=\s|$)/g, ' ')
    .replace(/(?:하라는|라는|으라는|는|은|을|를)(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const flat = (s: string) => s.replace(/\s/g, '');
  const hits = name ? rows.filter((r) => flat(reminderText(r)).includes(flat(name)) || similarity(reminderText(r), name) >= 0.4) : rows;
  if (hits.length !== 1) {
    const why = hits.length
      ? say(ctx, '어떤 알림인지 시각이나 이름으로 하나만 말해 주세요.', '어떤 알림인지 시각이나 이름으로 하나만 말해 줘.')
      : rows.length ? say(ctx, `“${name}” 알림을 찾지 못했어요. 지금 예약한 알림이에요.`, `“${name}” 알림을 못 찾았어. 지금 예약한 알림이야.`) : say(ctx, '취소할 알림이 없어요.', '취소할 알림이 없어.');
    return { facts: { ok: false, count: hits.length }, sensitive: [], text: [why, ...(hits.length ? hits : rows).slice(0, 5).map((r) => `— ${reminderLine(r)}`)].join('\n'), sources: [CHIP] };
  }
  await cancelTaskRow(ctx, hits[0]!.id);
  return { facts: { ok: true }, sensitive: [], text: say(ctx, `${reminderLine(hits[0]!)} 알림을 취소했어요.`, `${reminderLine(hits[0]!)} 알림 취소했어.`), sources: [CHIP] };
}
