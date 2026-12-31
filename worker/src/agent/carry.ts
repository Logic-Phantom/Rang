// 이어 묻기(D-86): "내일은?", 되물은 뒤의 "7시"처럼 앞말이 있어야 뜻이 통하는 짧은 말을 한 문장으로 채운다.
// 여기서는 문장만 만든다. 만들어진 문장은 보통 규칙·승인 절차를 그대로 거친다.
import { all } from '../lib/db';
import { fmtKst } from '../lib/time';
import { HOUR, parseFollowUp } from '../dialog/followup';
import { CONTEXT_MS, isQuestion, isSmallTalk, type Turn } from './ask';
import { normalizeUtterance, parseIntent } from './parser';
import { movedWhen, resolveWhen } from './tools/calendar';
import { cancelTaskRow, reminderLine, reminderText, type ReminderRow } from './tools/reminders';
import { say, type ToolContext } from './tools/types';

const DAY = '(?:오늘|내일|모레|글피|어제|그제|그저께|(?:(?:이번|다음)\\s*주\\s*)?주말|(?:이번|다음|다다음|지난)\\s*[주달](?:\\s*[일월화수목금토]요일)?|[일월화수목금토]요일|(?:\\d{1,2}\\s*월\\s*)?\\d{1,2}\\s*일)';
const PART = '(?:새벽|아침|오전|낮|오후|저녁|밤)';
const TIME = `(?:${PART}\\s*)?(?:\\d{1,2}|${Object.keys(HOUR).join('|')})\\s*시(?:\\s*(?:반|\\d{1,2}\\s*분))?`;
const LEAD = '^(?:(?:그럼|그러면|그리고|또)\\s*)?';
const ONLY_DAY = new RegExp(`${LEAD}(${DAY})(?:에는|에|은|는|엔|도)?(?:\\s*(?:어때|어떤데|요))?[\\s?.!~]*$`);
const ONLY_WHEN = new RegExp(`${LEAD}((?:${DAY}(?:에)?\\s*)?${TIME}|${DAY})\\s*(?:에|로|으로|쯤|정도)?\\s*(?:이요|요|이야|야|이에요|예요)?(?:\\s*(?:알려|깨워|해|잡아|넣어|추가해)\\s*줘)?[\\s.!~]*$`);
/** 언제인지 정할 수 없던 말. 답에서 날을 말하면 바꿔 끼운다 */
const LOOSE = /(?:(?:이번|다음)\s*주\s*)?주말(?:에)?|나중에|이따가?|조만간|다음\s*[주달]에?|월말에?|연말에?/;

/** 앞에서 물은 자료를 다른 날로 */
const SAME_TOPIC: Record<string, (day: string) => string> = {
  weather: (d) => `${d} 날씨 알려줘`,
  calendar_list: (d) => `${d} 일정 알려줘`,
  calendar_free: (d) => `${d} 언제 비어`,
};

/** 짧은 말을 앞말로 채운 문장. 채울 것이 없으면 null. turns 는 지금 말이 들어가기 전의 대화 */
export function carryOver(raw: string, turns: Turn[], now: Date): string | null {
  if (raw.length > 40) return null;
  const text = normalizeUtterance(raw);
  const i = turns.map((t) => t.role).lastIndexOf('user');
  const asked = turns[i];
  const answer = turns.slice(i + 1).at(-1);
  if (!asked || !answer?.intent) return null;

  const day = ONLY_DAY.exec(text)?.[1];
  if (day && SAME_TOPIC[answer.intent]) return SAME_TOPIC[answer.intent]!(day);
  // "면접 일정은 없어요. 새로 넣으려면 “추가해줘”라고 …" → "추가해줘"
  if (answer.intent === 'calendar_list' && /“추가해줘”라고/.test(answer.text) && /^(?:(?:응|네|어)[\s,]*)?(?:그럼\s*)?(?:추가|등록|넣어)\s*(?:해)?\s*(?:줘|주세요)?[\s.!~]*$/.test(text)) return `${normalizeUtterance(asked.text).replace(/(?:이|가)?\s*있[가-힣]*[\s.!?~]*$/, '')} 일정 추가해줘`;
  if (!/^(clarify|calendar_create|calendar_update|calendar_delete)$/.test(answer.intent)) return null;

  const prev = carryOver(asked.text, turns.slice(0, i), now) ?? normalizeUtterance(asked.text);
  const p = parseIntent(prev, now);
  // "어떤 일정인지 하나로 정해 주세요" → "팀 회의"
  if (/하나로\s*정해/.test(answer.text)) {
    const name = text.replace(/(?:이요|요|이야|야)?[\s.!~]*$/, '').trim();
    if (!name || name.length > 20 || parseIntent(name, now).kind !== 'none') return null;
    const full = prev.replace(/(?:[가-힣A-Za-z0-9]+\s+)?(?:일정|약속|회의|미팅)(?=\s|을|를|은|는)/, name);
    return full === prev ? null : full;
  }
  const waiting = (p.kind === 'clarify' && (p.intent === 'reminder' || p.intent === 'add_when')) || (p.kind === 'tool' && p.tool === 'calendar_create' && !resolveWhen(String(p.args.when ?? ''), now));
  const when = ONLY_WHEN.exec(text)?.[1]?.replace(/에(?=\s)/, '');
  // "일정 시각을 못 알아들었어요" 뒤에 날·시각·이름을 다시 다 말한 것(D-89). 다른 부탁이나 물음이면 건드리지 않는다
  // "어떤 일정을 언제 넣을까요?" 뒤의 "뮤지컬"
  if (waiting && !when && p.kind === 'tool' && p.args.title === '일정' && text.length <= 20 && !isQuestion(text) && !isSmallTalk(text) && parseIntent(text, now).kind === 'none') return `${text.replace(/(?:이요|요|이야|야)?[\s.!~]*$/, '')} 일정 추가해줘`;
  if (waiting && !when && p.kind === 'tool' && /시(?!간)/.test(text) && !isQuestion(text) && parseIntent(text, now).kind === 'none') {
    const again = `${text.replace(/[\s.!~]*$/, '')} 일정 추가해줘`;
    const r = parseIntent(again, now);
    return r.kind === 'tool' && r.tool === 'calendar_create' && resolveWhen(String(r.args.when), now) ? again : null;
  }
  if (!waiting || !when) return null;

  const saysHour = /시/.test(when);
  let base = prev;
  if (new RegExp(DAY).test(when)) base = LOOSE.test(base) ? base.replace(LOOSE, ' ') : base.replace(new RegExp(`(?:${DAY})(?:에)?(?=\\s)`), ' ');
  const part = new RegExp(`(${PART})(?:에)?(?=\\s)`);
  const full =
    saysHour && !/시(?!간)/.test(base) && part.test(base)
      ? base.replace(part, (_m, was: string) => (new RegExp(PART).test(when) ? `${when}에` : `${was} ${when}에`))
      : `${when}${saysHour || !/\d\s*시/.test(base) ? '에' : ''} ${base}`;
  const clean = full.replace(/\s+/g, ' ').trim();
  const q = parseIntent(clean, now);
  return q.kind === 'tool' || (q.kind === 'clarify' && q.intent === 'reminder' && clean !== prev) ? clean : null;
}

/** 방금 만든 일정 카드 뒤의 "7시 30분". "로"를 붙이지 않아도 그 카드의 시각을 말한 것이다 */
export function bareTime(raw: string, turns: Turn[]): string | null {
  const last = turns.at(-1);
  if (last?.role !== 'rang' || !/^(?:calendar_create|dialog)$/.test(last.intent ?? '') || !/승인하면/.test(last.text)) return null;
  const t = new RegExp(`^(?:시간은\\s*|시각은\\s*)?(${TIME})(?:에|이야|야|이에요|예요|이요|요)?[\\s.!~]*$`).exec(normalizeUtterance(raw))?.[1];
  return t ? `${t}로` : null;
}

// ---------------- 방금 맞춘 알림·루틴 고치기 ----------------
const DROP = /^(?:아니\s*)?(?:(?:방금|아까|그|이)\s*(?:거|것|알림|알람|루틴)?\s*(?:을|를)?\s*)?(?:알림|알람|루틴)?\s*(?:취소|삭제|지워|없애|하지\s*마|됐어)\s*(?:해)?\s*(?:줘|주세요)?(?:요)?[\s.!~]*$/;

export type LastFix = { kind: 'done'; text: string; intent: string } | { kind: 'again'; tool: 'reminder' | 'routine_create'; args: Record<string, unknown>; lead: string };

/** 바로 앞 답이 알림 예약·승인 카드였을 때만: "취소해줘" / "아니 4시에" / "30분 늦춰줘" */
export async function fixLast(ctx: ToolContext, raw: string, turns: Turn[]): Promise<LastFix | null> {
  const last = turns.at(-1)?.role === 'rang' ? turns.at(-1)!.intent : null;
  if (last !== 'reminder' && last !== 'routine_create' && last !== 'workflow_rerun') return null;
  const now = ctx.deps.now();
  const text = normalizeUtterance(raw);
  const drop = DROP.test(text);
  const f = drop ? null : parseFollowUp(text);
  if (!drop && !(f && (f.timeText || f.dayText || f.shiftMin !== null))) return null;
  const [row] = await all<ReminderRow>(
    ctx.env.DB,
    `SELECT id, title, due_at, plan_json FROM tasks WHERE tool = ? AND status = ? AND created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    last,
    last === 'reminder' ? 'planned' : 'awaiting_approval',
    new Date(now.getTime() - CONTEXT_MS).toISOString(),
  );
  if (!row) return null;
  if (drop) {
    await cancelTaskRow(ctx, row.id);
    const text = last === 'reminder' ? say(ctx, `${reminderLine(row)} 알림을 취소했어요.`, `${reminderLine(row)} 알림 취소했어.`) : say(ctx, `“${row.title}” 카드를 취소했어요. 실행한 것은 없어요.`, `“${row.title}” 카드 취소했어. 실행한 건 없어.`);
    return { kind: 'done', text, intent: 'reminder_cancel' };
  }
  if (last === 'reminder' && row.due_at) {
    const old = { start: row.due_at, end: row.due_at, allDay: false };
    const at = f!.shiftMin !== null ? new Date(new Date(row.due_at).getTime() + f!.shiftMin * 60_000).toISOString() : (movedWhen((f!.dayText ?? f!.timeText)!, old, now)?.start ?? null);
    if (!at) return null;
    if (new Date(at) <= now) return { kind: 'done', text: say(ctx, `${fmtKst(new Date(at))} 는 이미 지난 시각이라 그대로 뒀어요: ${reminderLine(row)}`, `${fmtKst(new Date(at))} 는 이미 지난 시각이라 그대로 뒀어: ${reminderLine(row)}`), intent: 'reminder' };
    await cancelTaskRow(ctx, row.id);
    return { kind: 'again', tool: 'reminder', args: { when: fmtKst(new Date(at)), message: reminderText(row), at }, lead: say(ctx, '앞에 맞춘 알림은 취소하고 다시 맞췄어요. ', '앞에 맞춘 알림은 취소하고 다시 맞췄어. ') };
  }
  // 아직 승인하지 않은 루틴: 시각만 바꿔 카드를 다시 만든다
  const asked = turns.filter((t) => t.role === 'user').at(-1)?.text;
  if (last !== 'routine_create' || !f!.timeText || !asked) return null;
  const clock = new RegExp(TIME);
  const before = normalizeUtterance(asked);
  if (!clock.test(before)) return null;
  const had = new RegExp(PART).exec(clock.exec(before)![0])?.[0];
  await cancelTaskRow(ctx, row.id);
  return { kind: 'again', tool: 'routine_create', args: { text: before.replace(clock, `${had && !new RegExp(PART).test(f!.timeText) ? `${had} ` : ''}${f!.timeText}`) }, lead: say(ctx, '앞 카드는 취소했어요. ', '앞 카드는 취소했어. ') };
}
