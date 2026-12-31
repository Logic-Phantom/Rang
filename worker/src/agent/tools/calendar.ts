// 구글 캘린더 도구. 조회(A0)는 바로, 만들기·바꾸기·지우기(A3)는 항상 승인 카드.
// 승인 카드에 적은 시각·대상 일정이 그대로 실행되도록 plan 에서 resolvedArgs 로 확정한다.
import { z } from 'zod';
import { topicJosa } from '../../../../shared/life';
import type { SourceChip } from '../../../../shared/types';
import { pokeAgenda } from '../../agenda/Agenda';
import { CalendarNotConnected, calendarStatus, createEvent, deleteEvent, findByRangKey, getEvent, listEvents, notConnectedText, overlaps, updateEvent, type CalEvent } from '../../connectors/gcal';
import { first, run } from '../../lib/db';
import { fmtKst, fromKst, kstParts } from '../../lib/time';
import { similarity } from '../../memory/memory2';
import { createTask } from '../repo';
import { slotsAtLeast, freeSlots } from '../../plan/slots';
import { durationOf, eveningHour, namesDay, normalizeWhen, parseSpan, parseWhen, saysDay } from '../timeparse';
import { say, type ToolContext, type ToolDef, type ToolOutput } from './types';
import { withEffect } from '../../verify/effects';
import { linkEventReminder } from './eventReminder';

const CAL_CHIP: SourceChip = { label: 'Google 캘린더', href: 'https://calendar.google.com/' };
const hm = (iso: string) => {
  const p = kstParts(new Date(iso));
  return `${String(p.h).padStart(2, '0')}:${String(p.min).padStart(2, '0')}`;
};
export const dayLabel = (iso: string) => {
  const p = kstParts(new Date(iso));
  return `${p.m}/${p.d}(${'일월화수목금토'[p.dow]})`;
};
export const eventLine = (e: CalEvent) => `${dayLabel(e.start)} ${e.allDay ? '종일' : `${hm(e.start)}~${hm(e.end)}`} ${e.title}${e.recurring ? ' (반복)' : ''}`;

const asItem = (e: CalEvent) => ({ ref: `cal:${e.id}`, kind: 'event' as const, id: e.id, title: e.title, start: e.start, end: e.end, allDay: e.allDay, etag: e.etag ?? null });

async function notReady(ctx: ToolContext): Promise<string | null> {
  const s = await calendarStatus(ctx.env);
  if (s.connected) return null;
  return notConnectedText(s.needsReauth ? 'reauth' : s.configured ? 'not_connected' : 'not_configured');
}
function failText(ctx: ToolContext, err: unknown): ToolOutput {
  const text = err instanceof CalendarNotConnected ? notConnectedText(err.reason) : say(ctx, '캘린더를 읽지 못했어요. 잠시 후 다시 해 볼게요.', '캘린더를 못 읽었어. 잠시 후 다시 해 볼게.');
  return { facts: { ok: false }, sensitive: [], text, sources: [{ label: '설정·캘린더', href: '/settings' }], alert: true };
}

const saysTime = (when: string) => /(\d+|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|열한|열두)\s*시(?!간)|(분|시간)(\s*반)?\s*(뒤|후)|자정|정오/.test(normalizeWhen(when));
/** 사용자가 말한 시각 표현 → 시작·끝. 시각이 없으면 종일 */
export function resolveWhen(said: string, now: Date, durationMin = 60): { start: string; end: string; allDay: boolean } | null {
  const when = eveningHour(said);
  const span = parseSpan(when, now);
  if (span !== undefined) return span && { start: span.start.toISOString(), end: span.end.toISOString(), allDay: span.allDay };
  // 지난 날은 다가오는 날로 바꿔 등록하지 않는다
  if (/(?<![가-힣])(어제|그제|그저께|엊그제)|(지난|저번)\s*[주달]/.test(when) && !/(?<![가-힣])(오늘|내일|모레|글피)/.test(when)) return null;
  // 날짜만 말했으면 하루가 시작된 때를 기준으로 본다: 낮에 말한 "오늘"도 오늘 종일이다
  const today = kstParts(now);
  const p = parseWhen(when, saysTime(when) ? now : fromKst(today.y, today.m, today.d));
  if (!p) return null;
  if (!saysTime(when)) {
    const k = kstParts(p.at);
    return { start: fromKst(k.y, k.m, k.d).toISOString(), end: fromKst(k.y, k.m, k.d + 1).toISOString(), allDay: true };
  }
  return { start: p.at.toISOString(), end: new Date(p.at.getTime() + durationMin * 60_000).toISOString(), allDay: false };
}

/** 시각을 못 정한 까닭: 알아들었지만 이미 지난 시각이면 그렇게 말한다(못 알아들었다고 하지 않는다) */
function whyNoTime(ctx: ToolContext, when: string, title: string): string {
  // "일정 추가해줘", "뮤지컬 일정 추가해줘": 못 알아들은 것이 아니라 아직 말하지 않았다
  if (!saysDay(when) && !saysTime(when)) {
    return title === '일정'
      ? say(ctx, '어떤 일정을 언제 넣을까요? (예: “오늘 저녁 7시 반 뮤지컬”)', '어떤 일정을 언제 넣을까? (예: “오늘 저녁 7시 반 뮤지컬”)')
      : say(ctx, `“${title}” 일정을 언제 넣을까요? (예: “오늘 저녁 7시 반”)`, `“${title}” 일정을 언제 넣을까? (예: “오늘 저녁 7시 반”)`);
  }
  const k = kstParts(ctx.deps.now());
  const past = saysTime(when) ? resolveWhen(when, fromKst(k.y, k.m, k.d)) : null;
  if (past && new Date(past.start) <= ctx.deps.now()) {
    const at = fmtKst(new Date(past.start));
    return say(ctx, `${at}${topicJosa(at)} 이미 지난 시각이에요. 언제로 넣을지 다시 말해 주세요.`, `${at}${topicJosa(at)} 이미 지난 시각이야. 언제로 넣을지 다시 말해 줘.`);
  }
  return say(ctx, '일정 시각을 이해하지 못했어요. 예: 토요일 6시 저녁 약속 잡아줘', '일정 시각을 못 알아들었어. 예: 토요일 6시 저녁 약속 잡아줘');
}

/** 옮길 시각. 말하지 않은 쪽은 원래 일정을 따른다: "4시로"는 그 일정의 날 4시, "금요일로"는 금요일의 같은 시각 */
export function movedWhen(when: string, hit: Pick<CalEvent, 'start' | 'end' | 'allDay'>, now: Date): ReturnType<typeof resolveWhen> {
  const min = Math.round((new Date(hit.end).getTime() - new Date(hit.start).getTime()) / 60_000) || 60;
  const was = kstParts(new Date(hit.start));
  const span = (at: Date) => ({ start: at.toISOString(), end: new Date(at.getTime() + min * 60_000).toISOString(), allDay: false });
  if (hit.allDay || parseSpan(when, now) !== undefined || /(분|시간)(\s*반)?\s*(뒤|후)/.test(when)) return resolveWhen(when, now, hit.allDay ? 60 : min);
  if (!saysTime(when)) {
    const w = resolveWhen(when, now, min);
    const d = w && kstParts(new Date(w.start));
    return d && span(fromKst(d.y, d.m, d.d, was.h, was.min));
  }
  const today = kstParts(now);
  const sameDay = was.y === today.y && was.m === today.m && was.d === today.d;
  const w = resolveWhen(saysDay(when) || sameDay ? when : `${was.y}년 ${was.m}월 ${was.d}일 ${when}`, now, min);
  if (!w) return null;
  // 저녁 7시 일정을 "8시로"는 오전 8시가 아니라 저녁 8시다
  const at = new Date(w.start);
  const pm = was.h >= 12 && kstParts(at).h < 12 && !/(새벽|아침|오전|자정)/.test(when);
  return span(pm ? new Date(at.getTime() + 12 * 3600_000) : at);
}

export interface Range {
  from: Date;
  to: Date;
  label: string;
  /** 날짜를 말했는데 없는 날이거나 알아듣지 못함(2월 30일) → 오늘로 바꿔 답하지 말고 되묻는다 */
  unclear?: boolean;
}
/** "오늘/내일/이번 주/다음 주/지난주 금요일/주말/25일" → 범위 */
export function rangeOf(raw: string, now: Date): Range {
  const text = normalizeWhen(raw);
  const p = kstParts(now);
  const days = (from: number, to: number, label: string): Range => ({ from: fromKst(p.y, p.m, p.d + from), to: fromKst(p.y, p.m, p.d + to), label });
  const day = (add: number): Range => {
    const k = kstParts(fromKst(p.y, p.m, p.d + add));
    return days(add, add + 1, `${k.m}/${k.d}`);
  };
  const mon = -((p.dow + 6) % 7); // 이번 주 월요일까지의 날수
  // 지난 날(D-85). "지난주 금요일"을 다가오는 금요일로 듣지 않는다
  const past = /지난\s*(주\s*)?([일월화수목금토])요일/.exec(text);
  if (past) {
    const inWeek = ('일월화수목금토'.indexOf(past[2]!) + 6) % 7;
    return day(past[1] ? mon - 7 + inWeek : mon + inWeek < 0 ? mon + inWeek : mon + inWeek - 7);
  }
  if (/지난\s*주/.test(text)) return days(mon - 7, mon, '지난주');
  if (/그저께|그제/.test(text)) return days(-2, -1, '그저께');
  if (/어제/.test(text)) return days(-1, 0, '어제');
  if (namesDay(text)) {
    // 하루가 시작된 때를 기준으로 본다: 금요일 낮에 말한 "금요일"도 오늘이다
    const at = parseWhen(text, fromKst(p.y, p.m, p.d, 0, 0));
    if (!at) return { ...days(0, 1, '오늘'), unclear: true };
    const k = kstParts(at.at);
    return { from: fromKst(k.y, k.m, k.d), to: fromKst(k.y, k.m, k.d + 1), label: `${k.m}/${k.d}` };
  }
  // 날을 정해 말하지 않은 때는 어디까지로 봤는지 적는다
  if (/연말/.test(text)) return { from: fromKst(p.y, 12, 21), to: fromKst(p.y + 1, 1, 1), label: '연말(12/21~12/31)' };
  if (/월말/.test(text)) {
    const m = p.m + (/다음\s*달/.test(text) ? 1 : 0);
    const last = kstParts(fromKst(p.y, m + 1, 0));
    return { from: fromKst(p.y, m, 25), to: fromKst(p.y, m + 1, 1), label: `월말(${last.m}/25~${last.m}/${last.d})` };
  }
  if (/주말/.test(text)) {
    const next = /다음\s*주/.test(text) ? 7 : 0;
    return days(Math.max(mon + 5 + next, 0), mon + 7 + next, next ? '다음 주말' : '주말');
  }
  if (/다다음\s*주/.test(text)) return days(mon + 14, mon + 21, '다다음 주');
  if (/다음\s*주/.test(text)) return days(mon + 7, mon + 14, '다음 주');
  if (/다음\s*달/.test(text)) return { from: fromKst(p.y, p.m + 1, 1), to: fromKst(p.y, p.m + 2, 1), label: '다음 달' };
  if (/이번\s*달/.test(text)) return { from: now, to: fromKst(p.y, p.m + 1, 1), label: '이번 달' };
  if (/이번\s*주|주간|일주일/.test(text)) return { from: now, to: fromKst(p.y, p.m, p.d + (7 - ((p.dow + 6) % 7))), label: '이번 주' };
  if (/모레/.test(text)) return { from: fromKst(p.y, p.m, p.d + 2), to: fromKst(p.y, p.m, p.d + 3), label: '모레' };
  if (/내일|낼/.test(text)) return { from: fromKst(p.y, p.m, p.d + 1), to: fromKst(p.y, p.m, p.d + 2), label: '내일' };
  return { from: fromKst(p.y, p.m, p.d), to: fromKst(p.y, p.m, p.d + 1), label: '오늘' };
}

/** "오늘 저녁에 뭐 있어": 하루 가운데 그때만 */
const DAY_PARTS: [RegExp, string, number, number][] = [
  [/(?:아침|오전)/, '오전', 0, 12],
  [/점심/, '점심', 11, 14],
  [/오후/, '오후', 12, 24],
  [/(?:저녁|밤)/, '저녁', 17, 24],
];
function partOfDay(text: string, r: Range): Range {
  const p = DAY_PARTS.find(([re]) => new RegExp(`${re.source}(?:에|에는|엔)?\\s*(?:나\\s*)?(?:뭐|무슨|일정|약속|스케줄)`).test(text));
  if (!p || r.unclear || r.to.getTime() - r.from.getTime() !== 86_400_000) return r;
  return { from: new Date(r.from.getTime() + p[2] * 3_600_000), to: new Date(r.from.getTime() + p[3] * 3_600_000), label: `${r.label} ${p[1]}` };
}

/** "치과 언제야", "다음 회의 몇 시야": 날을 말하지 않고 언제인지 물었다. title 은 그 제목만 찾을 때(회의·약속처럼 넓은 말은 거르지 않는다) */
export function askedEvent(text: string): { title: string | null; upcoming: boolean } {
  const named = /(면접|치과|병원|진료|검진|회식|결혼식|세미나|워크숍|수업|발표|출장)/.exec(text)?.[1] ?? /(?:^|\s)([가-힣A-Za-z0-9]{2,12})\s*(?:일정|약속)(?:이|은|는)?\s*(?:언제|몇\s*시)/.exec(text)?.[1] ?? null;
  const title = named && !/^(다음|이번|오늘|내일|모레|글피|주말|지난|남은|가까운|제일|내|나|.{0,3}요일|\d+일)$/.test(named) ? named : null;
  const day = saysDay(text) || /(어제|그제|그저께|지난|주말|(이번|다음|다다음)\s*[주달]|주간|일주일)/.test(normalizeWhen(text));
  return { title, upcoming: !day && (title !== null || /언제|몇\s*시|(?:다음|가까운)\s*(?:일정|약속|회의|미팅|스케줄)/.test(text)) };
}

const minText = (min: number) => (min >= 60 && min % 60 === 0 ? `${min / 60}시간` : `${min}분`);

/** 제목으로 다가오는(30일) 일정 찾기. 하나일 때만 대상이 된다 */
async function findEvent(ctx: ToolContext, query: string): Promise<{ hit: CalEvent | null; many: CalEvent[] }> {
  const now = ctx.deps.now();
  const p = kstParts(now);
  const events = await listEvents(ctx.env, ctx.deps, fromKst(p.y, p.m, p.d), new Date(now.getTime() + 30 * 86400_000));
  // \b 는 한글 뒤에서 맞지 않는다 → 공백·끝 앞에서만 떼고, 날짜·시각 표현도 이름 비교에서 뺀다
  const q =
    query
      .replace(/(오늘|내일|모레|이번\s*주|다음\s*주|\d{1,2}\s*월\s*\d{1,2}\s*일|[일월화수목금토]요일|오전|오후|저녁|아침|\d{1,2}\s*시(\s*\d{1,2}\s*분|\s*반)?)(으로|로|에)?/g, ' ')
      .replace(/\s*(취소|삭제|지워|옮겨|바꿔|변경|미뤄|당겨|빼)[가-힣\s]*$/, ' ')
      .replace(/(일정|약속|회의|미팅|좀)(을|를|은|는|으로|로)?(?=\s|$)/g, ' ')
      .replace(/(을|를|은|는|으로|로)(?=\s|$)/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const day = /(오늘|내일|모레|\d{1,2}\s*월\s*\d{1,2}\s*일|[일월화수목금토]요일)/.test(query) ? rangeOf(query, now) : null;
  const pool = day ? events.filter((e) => new Date(e.start) < day.to && new Date(e.end) > day.from) : events;
  // "오늘 회의 취소", "오늘 일정 취소해줘": 이름이라고 할 말이 없다. 회의·미팅이 든 일정, 없으면 그날 일정에서 고른다
  if (!q) {
    const noun = /(회의|미팅|약속)/.exec(query)?.[1];
    const named = noun ? pool.filter((e) => e.title.includes(noun)) : [];
    if (named.length === 1) return { hit: named[0]!, many: [] };
    if (named.length || !day) return { hit: null, many: named.slice(0, 4) };
    return !noun && pool.length === 1 ? { hit: pool[0]!, many: [] } : { hit: null, many: pool.slice(0, 4) };
  }
  const scored = pool.map((e) => ({ e, s: e.title.includes(q) || (q && q.includes(e.title)) ? 1 : similarity(e.title, q) })).filter((x) => x.s >= 0.4);
  scored.sort((a, b) => b.s - a.s);
  if (scored.length === 0) return { hit: null, many: [] };
  if (scored.length === 1 || scored[0]!.s - scored[1]!.s >= 0.3) return { hit: scored[0]!.e, many: [] };
  return { hit: null, many: scored.slice(0, 4).map((x) => x.e) };
}

// ---------------- A0: 일정 보기 ----------------
const listArgs = z.object({ range: z.string().max(40).optional() });
export const calendarList: ToolDef<z.infer<typeof listArgs>> = {
  name: 'calendar_list',
  label: '일정 보기',
  description: '구글 캘린더 일정 조회(오늘·내일·이번 주·다음 주·특정 날짜)',
  risk: 'A0',
  external: false,
  input: listArgs,
  parameters: { type: 'object', properties: { range: { type: 'string', description: '예: 오늘, 내일, 이번 주, 다음 주, 12월 20일' } } },
  async run(ctx, args): Promise<ToolOutput> {
    const nr = await notReady(ctx);
    if (nr) return { facts: { connected: false }, sensitive: [], text: nr, sources: [{ label: '설정·캘린더', href: '/settings' }] };
    const now = ctx.deps.now();
    const asked = askedEvent(args.range ?? ctx.userText);
    const r: Range = asked.upcoming ? { from: now, to: new Date(now.getTime() + 30 * 86400_000), label: '앞으로 30일' } : partOfDay(args.range ?? ctx.userText, rangeOf(args.range ?? ctx.userText, now));
    if (r.unclear) return { facts: { ok: false }, sensitive: [], text: say(ctx, '그 날짜를 이해하지 못했어요. 예: 12월 25일 일정', '그 날짜를 못 알아들었어. 예: 12월 25일 일정'), sources: [] };
    try {
      const found = await listEvents(ctx.env, ctx.deps, r.from, r.to);
      // 언제인지 물으면 지난 것은 빼고 가까운 것부터 몇 개만
      // "회의 언제야": 넓은 말이라도 그 말이 든 일정이 있으면 그것만
      const broad = asked.upcoming && !asked.title ? /(회의|미팅|모임)/.exec(args.range ?? ctx.userText)?.[1] : undefined;
      const near = broad ? found.filter((e) => e.title.includes(broad)) : [];
      const evs = (asked.title ? found.filter((e) => e.title.includes(asked.title!)) : near.length ? near : found).filter((e) => !asked.upcoming || new Date(e.end) > now).slice(0, asked.upcoming ? 3 : undefined);
      const what = asked.title ? `“${asked.title}” ` : '';
      if (!evs.length) return { facts: { count: 0, range: r.label, title: asked.title }, sensitive: [], text: `${say(ctx, `${r.label} ${what}일정은 없어요.`, `${r.label} ${what}일정은 없어.`)}${asked.title && saysTime(args.range ?? ctx.userText) && !/[?？]/.test(ctx.userText) ? say(ctx, ' 새로 넣으려면 “추가해줘”라고 말해 주세요.', ' 새로 넣으려면 “추가해줘”라고 말해 줘.') : ''}`, sources: [CAL_CHIP] };
      const clashes = evs.filter((e, i) => !e.allDay && evs.some((o, j) => j !== i && !o.allDay && new Date(o.start) < new Date(e.end) && new Date(o.end) > new Date(e.start)));
      return {
        facts: { count: evs.length, range: r.label, events: evs.map((e) => ({ title: e.title, start: e.start, end: e.end, allDay: e.allDay })) },
        // R45-03: 보여 준 순서 그대로(“두 번째 거”), 원본 id 로
        list: evs.slice(0, 10).map(asItem),
        sensitive: ['events[].title'],
        text: [asked.upcoming ? say(ctx, `다가오는 ${what}일정이에요.`, `다가오는 ${what}일정이야.`) : say(ctx, `${r.label} ${what}일정 ${evs.length}개예요.`, `${r.label} ${what}일정 ${evs.length}개야.`), ...evs.slice(0, 10).map((e) => `— ${eventLine(e)}`), evs.length > 10 ? `— 외 ${evs.length - 10}개` : '', clashes.length ? say(ctx, `겹치는 일정이 있어요: ${clashes.map((e) => e.title).join(', ')}`, `겹치는 일정 있어: ${clashes.map((e) => e.title).join(', ')}`) : ''].filter(Boolean).join('\n'),
        sources: [CAL_CHIP],
      };
    } catch (err) {
      return failText(ctx, err);
    }
  },
};

// ---------------- A0: 그 시간 비어 있어? ----------------
const PARTS = [
  { name: '오전', re: /(아침|오전)/, from: 9, to: 12 },
  { name: '오후', re: /(낮|오후)/, from: 12, to: 18 },
  { name: '저녁', re: /(저녁|밤)/, from: 18, to: 21 },
];
/** 날짜나 주만 말했을 때: 09~21시 사이 빈 구간(D-85). 지난 시간은 빼고, 최대 7일 */
async function freeTimes(ctx: ToolContext, when: string, minMin: number): Promise<ToolOutput> {
  const now = ctx.deps.now();
  const r = rangeOf(when, now);
  const from = r.from > now ? r.from : now;
  const to = new Date(Math.min(r.to.getTime(), from.getTime() + 7 * 86_400_000));
  if (r.unclear || to <= from) return { facts: { ok: false }, sensitive: [], text: say(ctx, '언제인지 정확히 말해 주세요. 예: 내일 3시', '언제인지 정확히 말해 줘. 예: 내일 3시'), sources: [] };
  try {
    const evs = await listEvents(ctx.env, ctx.deps, from, to);
    const byDay = new Map<string, string[]>();
    const part = PARTS.find((x) => x.re.test(when));
    const clip = (s: { start: Date; end: Date }) => {
      if (!part) return s;
      const k = kstParts(s.start);
      return { start: new Date(Math.max(s.start.getTime(), fromKst(k.y, k.m, k.d, part.from).getTime())), end: new Date(Math.min(s.end.getTime(), fromKst(k.y, k.m, k.d, part.to).getTime())) };
    };
    const slots = slotsAtLeast(freeSlots(evs, from, to).map(clip).filter((s) => s.end > s.start), minMin);
    const span = part ? `${part.from}시~${part.to}시` : '9시~21시';
    const label = part ? `${r.label} ${part.name}` : r.label;
    for (const s of slots) {
      const d = dayLabel(s.start.toISOString());
      byDay.set(d, [...(byDay.get(d) ?? []), `${hm(s.start.toISOString())}~${hm(s.end.toISOString())}`]);
    }
    const allDay = evs.filter((e) => e.allDay);
    const lines = [...byDay].map(([d, xs]) => `— ${d} ${xs.join(', ')}`);
    return {
      facts: { free: overlaps(evs, from.toISOString(), to.toISOString()).length === 0, when: label, window: span, slots: slots.map((s) => ({ start: s.start.toISOString(), end: s.end.toISOString() })), allDay: allDay.map((e) => ({ title: e.title, start: e.start })) },
      sensitive: ['allDay[].title'],
      text: [
        lines.length ? say(ctx, `${label} 비어 있는 시간이에요(${span}).`, `${label} 비는 시간이야(${span}).`) : say(ctx, `${label} ${span}에는 ${minMin}분 이상 비는 시간이 없어요.`, `${label} ${span}엔 ${minMin}분 이상 비는 시간 없어.`),
        ...lines,
        allDay.length ? say(ctx, `종일 일정은 빼고 계산했어요: ${allDay.map((e) => e.title).join(', ')}`, `종일 일정은 빼고 계산했어: ${allDay.map((e) => e.title).join(', ')}`) : '',
      ].filter(Boolean).join('\n'),
      sources: [CAL_CHIP],
    };
  } catch (err) {
    return failText(ctx, err);
  }
}

const freeArgs = z.object({ when: z.string().min(1).max(60), durationMin: z.number().int().min(10).max(600).optional() });
export const calendarFree: ToolDef<z.infer<typeof freeArgs>> = {
  name: 'calendar_free',
  label: '빈 시간 확인',
  description: '말한 시각에 일정이 겹치는지 확인. 날짜나 주만 말하면 그동안 비어 있는 시간을 보여 준다',
  risk: 'A0',
  external: false,
  input: freeArgs,
  parameters: { type: 'object', properties: { when: { type: 'string' }, durationMin: { type: 'number' } }, required: ['when'] },
  async run(ctx, args): Promise<ToolOutput> {
    const nr = await notReady(ctx);
    if (nr) return { facts: { connected: false }, sensitive: [], text: nr, sources: [{ label: '설정·캘린더', href: '/settings' }] };
    if (!saysTime(args.when)) return freeTimes(ctx, args.when, args.durationMin ?? 30);
    const w = resolveWhen(args.when, ctx.deps.now(), args.durationMin ?? 60);
    if (!w) return { facts: { ok: false }, sensitive: [], text: say(ctx, '언제인지 정확히 말해 주세요. 예: 내일 3시', '언제인지 정확히 말해 줘. 예: 내일 3시'), sources: [] };
    try {
      const evs = await listEvents(ctx.env, ctx.deps, new Date(new Date(w.start).getTime() - 86400_000), new Date(new Date(w.end).getTime() + 86400_000));
      const hit = overlaps(evs.filter((e) => !e.allDay || w.allDay), w.start, w.end);
      const when = w.allDay ? `${dayLabel(w.start)} 종일` : `${fmtKst(new Date(w.start))}`;
      return {
        facts: { free: hit.length === 0, when, conflicts: hit.map((e) => ({ title: e.title, start: e.start, end: e.end })) },
        sensitive: ['conflicts[].title'],
        text: hit.length ? say(ctx, `${when}에는 일정이 있어요.\n${hit.map((e) => `— ${eventLine(e)}`).join('\n')}`, `${when}에는 일정 있어.\n${hit.map((e) => `— ${eventLine(e)}`).join('\n')}`) : say(ctx, `${when}에는 비어 있어요.`, `${when}에는 비어 있어.`),
        sources: [CAL_CHIP],
      };
    } catch (err) {
      return failText(ctx, err);
    }
  },
};

// ---------------- A3: 일정 등록 ----------------
const createArgs = z.object({
  title: z.string().min(1).max(80),
  when: z.string().min(1).max(120),
  durationMin: z.number().int().min(10).max(1440).optional(),
  /** 일정 N분 전 나에게 알림(선택) */
  remindBeforeMin: z.number().int().min(0).max(1440).optional(),
  /** 생활 장부에서 시작한 일정이면 그 기록 id(반품을 끝내면 딸린 알림도 정리) */
  lifeId: z.string().max(80).optional(),
  // plan 이 확정한 값(승인 카드와 같은 값으로 실행)
  start: z.string().datetime().optional(),
  end: z.string().datetime().optional(),
  allDay: z.boolean().optional(),
});
export const calendarCreate: ToolDef<z.infer<typeof createArgs>> = {
  name: 'calendar_create',
  label: '일정 등록',
  description: '구글 캘린더에 일정을 만든다(항상 승인 필요). when 은 사용자가 말한 시각 표현 그대로',
  risk: 'A3',
  external: true,
  input: createArgs,
  parameters: { type: 'object', properties: { title: { type: 'string' }, when: { type: 'string' }, durationMin: { type: 'number' }, remindBeforeMin: { type: 'number' } }, required: ['title', 'when'] },
  async plan(ctx, args) {
    const nr = await notReady(ctx);
    if (nr) return { title: '일정 등록', what: '', where: '', reversible: '', refuse: nr };
    const w = args.start && args.end ? { start: args.start, end: args.end, allDay: !!args.allDay } : resolveWhen(args.when, ctx.deps.now(), args.durationMin ?? durationOf(args.when) ?? 60);
    if (!w) return { title: '일정 등록', what: '', where: '', reversible: '', refuse: whyNoTime(ctx, args.when, args.title) };
    let clash = '';
    let also = '';
    try {
      const evs = await listEvents(ctx.env, ctx.deps, new Date(new Date(w.start).getTime() - 86400_000), new Date(new Date(w.end).getTime() + 86400_000));
      const hit = overlaps(evs.filter((e) => !e.allDay || w.allDay), w.start, w.end);
      if (hit.length) clash = ` · 겹침: ${hit.map((e) => e.title).join(', ')}`;
      if (hit.length && !w.allDay) also = say(ctx, ` 그 시간에 “${hit[0]!.title}” 일정이 있어요.`, ` 그 시간에 “${hit[0]!.title}” 일정이 있어.`);
    } catch {
      clash = ' · 겹침 확인 못 함';
    }
    const last = dayLabel(new Date(new Date(w.end).getTime() - 60_000).toISOString());
    const when = w.allDay ? `${dayLabel(w.start)}${last === dayLabel(w.start) ? '' : `~${last}`} 종일` : `${fmtKst(new Date(w.start))}~${hm(w.end)}`;
    return {
      title: '일정 등록',
      what: `“${args.title}” ${when}${args.remindBeforeMin !== undefined ? ` · ${args.remindBeforeMin}분 전 알림` : ''}${clash}`,
      ask: w.allDay
        ? say(ctx, `“${args.title}” ${when} 일정이에요. 시각이 있으면 말해 주세요. 승인하면 캘린더에 넣을게요.`, `“${args.title}” ${when} 일정이야. 시각이 있으면 말해 줘. 승인하면 캘린더에 넣을게.`)
        : say(ctx, `“${args.title}” ${fmtKst(new Date(w.start))}.${also} 승인하면 캘린더에 넣을게요.`, `“${args.title}” ${fmtKst(new Date(w.start))}.${also} 승인하면 캘린더에 넣을게.`),
      where: 'Google 캘린더(기본 캘린더) · Asia/Seoul',
      reversible: '캘린더에서 지우거나 “그 일정 취소해 줘”로 되돌릴 수 있음',
      dueAt: w.start,
      resolvedArgs: { ...args, start: w.start, end: w.end, allDay: w.allDay },
    };
  },
  async run(ctx, args): Promise<ToolOutput> {
    const w = args.start && args.end ? { start: args.start, end: args.end, allDay: !!args.allDay } : resolveWhen(args.when, ctx.deps.now(), args.durationMin ?? durationOf(args.when) ?? 60);
    if (!w) return { facts: { ok: false }, sensitive: [], text: say(ctx, '일정 시각을 이해하지 못해 만들지 않았어요.', '시각을 못 알아들어서 안 만들었어.'), sources: [] };
    try {
      // 승인 카드 id 를 멱등 키로: 응답이 끊겨 다시 승인·재시도해도 일정은 하나만(R41-01)
      const rangKey = ctx.taskId ? `rk_${ctx.taskId}` : undefined;
      let e: Awaited<ReturnType<typeof createEvent>>;
      if (rangKey) {
        const r = await withEffect(ctx.env, ctx.deps.now, { key: `gcal:create:${rangKey}`, tool: 'calendar_create', cardId: ctx.taskId, targetRef: 'gcal:new' }, () => createEvent(ctx.env, ctx.deps, { title: args.title, start: w.start, end: w.end, allDay: w.allDay, rangKey }), () => findByRangKey(ctx.env, ctx.deps, rangKey));
        if (r.kind === 'unknown') return { facts: { ok: false, unknown: true }, sensitive: [], text: r.detail, sources: [CAL_CHIP], alert: true };
        if (r.kind === 'already') {
          const got = await getEvent(ctx.env, ctx.deps, r.externalId);
          if (!got) return { facts: { ok: false, unknown: true }, sensitive: [], text: say(ctx, '앞선 요청으로 만든 일정을 다시 확인하지 못했어요. 캘린더에서 직접 확인해 주세요.', '앞서 만든 일정을 다시 확인 못 했어. 캘린더에서 봐 줘.'), sources: [CAL_CHIP], alert: true };
          e = got;
        } else e = r.value;
      } else e = await createEvent(ctx.env, ctx.deps, { title: args.title, start: w.start, end: w.end, allDay: w.allDay });
      let reminder = '';
      if (args.remindBeforeMin !== undefined && !w.allDay) {
        const at = new Date(new Date(w.start).getTime() - args.remindBeforeMin * 60_000);
        const dupReminder = await first<{ id: string }>(ctx.env.DB, `SELECT id FROM tasks WHERE tool = 'reminder' AND status = 'planned' AND plan_json LIKE ?`, `%"eventId":${JSON.stringify(e.id)}%`);
        if (at > ctx.deps.now() && !dupReminder) {
          await createTask(ctx.env.DB, ctx.deps.now(), { title: `알림: ${args.title}`, status: 'planned', risk: 'A1', tool: 'reminder', args: { message: `${args.title} ${args.remindBeforeMin}분 전`, eventId: e.id, ...(args.lifeId ? { lifeId: args.lifeId } : {}) }, what: `${fmtKst(at)}에 알림`, where: '나에게(웹 푸시·카톡)', reversible: '작업함에서 취소 가능', dueAt: at.toISOString() });
          await pokeAgenda(ctx.env).catch(() => undefined);
          reminder = ` ${args.remindBeforeMin}분 전에 알려 드릴게요.`;
        }
      }
      return { facts: { ok: true, eventId: e.id, start: e.start }, sensitive: [], text: say(ctx, `캘린더에 “${e.title}” 넣었어요.${reminder}`, `캘린더에 “${e.title}” 넣었어.${reminder}`), sources: e.href ? [{ label: 'Google 캘린더·일정', href: e.href }] : [CAL_CHIP] };
    } catch (err) {
      if (err instanceof CalendarNotConnected) return failText(ctx, err);
      throw err;
    }
  },
};

// ---------------- A3: 일정 바꾸기 ----------------
const updateArgs = z.object({
  query: z.string().min(1).max(80),
  when: z.string().max(60).optional(),
  title: z.string().min(1).max(80).optional(),
  eventId: z.string().max(200).optional(),
  etag: z.string().max(200).nullable().optional(),
  start: z.string().datetime().optional(),
  end: z.string().datetime().optional(),
  allDay: z.boolean().optional(),
  /** 원래 시각에서 얼마나 옮기나(분, 늦추면 +). 0 은 얼마나인지 말하지 않은 것 */
  shiftMin: z.number().int().min(-1440).max(1440).optional(),
  /** R45-03: 바꾼 시각 기준 N분 전 알림 */
  remindBeforeMin: z.number().int().min(0).max(10080).optional(),
});
export const calendarUpdate: ToolDef<z.infer<typeof updateArgs>> = {
  name: 'calendar_update',
  label: '일정 변경',
  description: '구글 캘린더 일정의 시각·제목을 바꾼다(항상 승인 필요). query 는 대상 일정을 가리키는 말',
  risk: 'A3',
  external: true,
  input: updateArgs,
  parameters: { type: 'object', properties: { query: { type: 'string' }, when: { type: 'string', description: '새 시각' }, title: { type: 'string', description: '새 제목' } }, required: ['query'] },
  async plan(ctx, args) {
    const nr = await notReady(ctx);
    if (nr) return { title: '일정 변경', what: '', where: '', reversible: '', refuse: nr };
    try {
      // R45-03: 이어 말하기 초안은 대상(id)과 시각을 정해서 넘긴다 → 이름으로 다시 찾지 않는다
      const { hit, many } = args.eventId ? { hit: await getEvent(ctx.env, ctx.deps, args.eventId), many: [] as CalEvent[] } : await findEvent(ctx, args.query);
      if (!hit) return { title: '일정 변경', what: '', where: '', reversible: '', ...(many.length ? { refuseList: many.map(asItem) } : {}), refuse: many.length ? say(ctx, `어떤 일정인지 하나로 정해 주세요.\n${many.map((e) => `— ${eventLine(e)}`).join('\n')}`, `어떤 일정인지 하나로 정해 줘.\n${many.map((e) => `— ${eventLine(e)}`).join('\n')}`) : say(ctx, '바꿀 일정을 찾지 못했어요(앞으로 30일).', '바꿀 일정을 못 찾았어(앞으로 30일).') };
      if (hit.recurring) return { title: '일정 변경', what: '', where: '', reversible: '', refuse: say(ctx, '반복 일정은 랭이 바꾸지 않아요. 캘린더에서 직접 바꿔 주세요.', '반복 일정은 내가 안 바꿔. 캘린더에서 직접 바꿔 줘.') };
      const shifted = args.shiftMin && !hit.allDay ? [hit.start, hit.end].map((x) => new Date(new Date(x).getTime() + args.shiftMin! * 60_000).toISOString()) : null;
      // "팀 회의 30분 전에 알려줘": 일정은 그대로 두고 알림만 건다
      const alarmOnly = args.remindBeforeMin !== undefined && !shifted && !args.when && !args.start && !args.title;
      if (alarmOnly && hit.allDay) return { title: '일정 변경', what: '', where: '', reversible: '', refuse: say(ctx, `“${hit.title}”은 종일 일정이라 몇 시에 알려 드릴지 말해 주세요. (예: “아침 9시에 알려줘”)`, `“${hit.title}”은 종일 일정이라 몇 시에 알려 줄지 말해 줘. (예: “아침 9시에 알려줘”)`) };
      if (alarmOnly) {
        const at = new Date(new Date(hit.start).getTime() - args.remindBeforeMin! * 60_000);
        const lead = `${minText(args.remindBeforeMin!)} 전`;
        if (at <= ctx.deps.now()) return { title: '일정 알림', what: '', where: '', reversible: '', refuse: say(ctx, `“${hit.title}” ${lead}(${fmtKst(at)})은 이미 지났어요.`, `“${hit.title}” ${lead}(${fmtKst(at)})은 이미 지났어.`) };
        return {
          title: '일정 알림',
          ask: say(ctx, `“${hit.title}” ${lead}인 ${fmtKst(at)}에 알려 드릴까요? 승인하면 맞출게요.`, `“${hit.title}” ${lead}인 ${fmtKst(at)}에 알려 줄까? 승인하면 맞출게.`),
          what: `“${hit.title}” ${eventLine(hit).replace(` ${hit.title}`, '')} · ${lead} 알림`,
          where: '랭(이 앱). 캘린더 일정은 바꾸지 않음',
          reversible: '작업함에서 알림을 취소할 수 있음',
          dueAt: at.toISOString(),
          resolvedArgs: { query: args.query, eventId: hit.id, etag: hit.etag, remindBeforeMin: args.remindBeforeMin },
        };
      }
      const w = shifted ? { start: shifted[0]!, end: shifted[1]!, allDay: false } : args.when ? movedWhen(args.when, hit, ctx.deps.now()) : args.start && args.end ? { start: args.start, end: args.end, allDay: !!args.allDay } : null;
      if (args.shiftMin !== undefined && !w) {
        const ask = hit.allDay ? say(ctx, `“${hit.title}”은 종일 일정이에요. 어느 날로 옮길지 말해 주세요.`, `“${hit.title}”은 종일 일정이야. 어느 날로 옮길지 말해 줘.`) : say(ctx, `“${hit.title}” 일정을 얼마나 옮길까요? “30분 뒤로”, “한 시간 앞으로”처럼 말해 주세요.`, `“${hit.title}” 일정 얼마나 옮길까? “30분 뒤로”, “한 시간 앞으로”처럼 말해 줘.`);
        return { title: '일정 변경', what: '', where: '', reversible: '', refuseList: [asItem(hit)], refuse: `${ask}\n— ${eventLine(hit)}` };
      }
      if (w && !w.allDay && new Date(w.start) <= ctx.deps.now()) return { title: '일정 변경', what: '', where: '', reversible: '', refuse: say(ctx, `${fmtKst(new Date(w.start))}${topicJosa(fmtKst(new Date(w.start)))} 이미 지난 시각이라 바꾸지 않을게요.`, `${fmtKst(new Date(w.start))}${topicJosa(fmtKst(new Date(w.start)))} 이미 지난 시각이라 안 바꿀게.`) };
      if (args.when && !w) return { title: '일정 변경', what: '', where: '', reversible: '', refuse: say(ctx, '새 시각을 이해하지 못했어요.', '새 시각을 못 알아들었어.') };
      if (!w && !args.title && args.remindBeforeMin === undefined) return { title: '일정 변경', what: '', where: '', reversible: '', refuse: say(ctx, '무엇으로 바꿀지(시각이나 제목) 알려 주세요.', '뭘로 바꿀지(시각이나 제목) 말해 줘.') };
      const after = w ? (w.allDay ? `${dayLabel(w.start)} 종일` : `${fmtKst(new Date(w.start))}~${hm(w.end)}`) : null;
      return {
        title: '일정 변경',
        ...(w ? { ask: say(ctx, `“${hit.title}” 일정을 ${w.allDay ? `${dayLabel(w.start)} 종일` : fmtKst(new Date(w.start))}로 바꿀까요? 승인하면 바꿀게요.`, `“${hit.title}” 일정을 ${w.allDay ? `${dayLabel(w.start)} 종일` : fmtKst(new Date(w.start))}로 바꿀까? 승인하면 바꿀게.`) } : {}),
        what: `“${hit.title}” ${eventLine(hit).replace(` ${hit.title}`, '')} → ${[after, args.title ? `제목 “${args.title}”` : null, args.remindBeforeMin !== undefined ? `${args.remindBeforeMin >= 60 && args.remindBeforeMin % 60 === 0 ? `${args.remindBeforeMin / 60}시간` : `${args.remindBeforeMin}분`} 전 알림` : null].filter(Boolean).join(', ')}`,
        where: 'Google 캘린더',
        reversible: '다시 바꿔 달라고 하면 되돌릴 수 있음(승인 사이에 일정이 바뀌면 덮어쓰지 않음)',
        dueAt: w?.start ?? hit.start,
        resolvedArgs: { query: args.query, title: args.title, eventId: hit.id, etag: hit.etag, ...(w ? { start: w.start, end: w.end, allDay: w.allDay } : {}), ...(args.remindBeforeMin !== undefined ? { remindBeforeMin: args.remindBeforeMin } : {}) },
      };
    } catch (err) {
      return { title: '일정 변경', what: '', where: '', reversible: '', refuse: err instanceof CalendarNotConnected ? notConnectedText(err.reason) : say(ctx, '캘린더를 읽지 못했어요.', '캘린더를 못 읽었어.') };
    }
  },
  async run(ctx, args): Promise<ToolOutput> {
    if (!args.eventId) return { facts: { ok: false }, sensitive: [], text: say(ctx, '대상 일정이 확정되지 않아 바꾸지 않았어요.', '대상 일정이 안 정해져서 안 바꿨어.'), sources: [] };
    try {
      // 알림만 건다: 일정에는 손대지 않고, 승인하는 사이 옮겨졌으면 옮겨진 시각에 맞춘다
      if (args.remindBeforeMin !== undefined && !args.start && !args.title) {
        const e = await getEvent(ctx.env, ctx.deps, args.eventId);
        if (!e || e.allDay) return { facts: { ok: false }, sensitive: [], text: say(ctx, '그 일정이 없거나 종일 일정으로 바뀌어서 알림을 걸지 않았어요.', '그 일정이 없거나 종일 일정으로 바뀌어서 알림 안 걸었어.'), sources: [CAL_CHIP] };
        const at = await linkEventReminder(ctx, e, args.remindBeforeMin);
        return { facts: { ok: !!at, eventId: e.id }, sensitive: [], text: at ? say(ctx, `${fmtKst(at)}에 “${e.title}” 알려 드릴게요.`, `${fmtKst(at)}에 “${e.title}” 알려 줄게.`) : say(ctx, '알림 시각이 이미 지나 걸지 않았어요.', '알림 시각이 지나서 안 걸었어.'), sources: [CAL_CHIP] };
      }
      const r = await updateEvent(ctx.env, ctx.deps, args.eventId, args.etag ?? null, { ...(args.title ? { title: args.title } : {}), ...(args.start && args.end ? { start: args.start, end: args.end, allDay: !!args.allDay } : {}) });
      if (r === 'conflict') return { facts: { ok: false, conflict: true }, sensitive: [], text: say(ctx, '승인하는 사이에 일정이 바뀌어서 덮어쓰지 않았어요. 다시 요청해 주세요.', '그사이 일정이 바뀌어서 안 덮어썼어. 다시 말해 줘.'), sources: [CAL_CHIP], alert: true };
      if (!r) return { facts: { ok: false }, sensitive: [], text: say(ctx, '그 일정이 이미 없어요.', '그 일정 이미 없어.'), sources: [CAL_CHIP] };
      // R45-03: 후속 알림은 승인된 최종 시각에 맞춰 건다
      let rem = '';
      if (args.remindBeforeMin !== undefined && !r.allDay) {
        const at = await linkEventReminder(ctx, r, args.remindBeforeMin);
        rem = at ? say(ctx, ` ${fmtKst(at)}에 알려 드릴게요.`, ` ${fmtKst(at)}에 알려 줄게.`) : say(ctx, ' 알림 시각이 이미 지나 알림은 걸지 않았어요.', ' 알림 시각이 지나서 알림은 안 걸었어.');
      }
      return { facts: { ok: true, eventId: r.id, start: r.start }, sensitive: [], text: say(ctx, `“${r.title}” 일정을 바꿨어요: ${eventLine(r)}${rem}`, `“${r.title}” 바꿨어: ${eventLine(r)}${rem}`), sources: r.href ? [{ label: 'Google 캘린더·일정', href: r.href }] : [CAL_CHIP] };
    } catch (err) {
      if (err instanceof CalendarNotConnected) return failText(ctx, err);
      throw err;
    }
  },
};

// ---------------- A3: 일정 지우기 ----------------
const deleteArgs = z.object({ query: z.string().min(1).max(80), eventId: z.string().max(200).optional(), etag: z.string().max(200).nullable().optional(), title: z.string().max(80).optional() });
export const calendarDelete: ToolDef<z.infer<typeof deleteArgs>> = {
  name: 'calendar_delete',
  label: '일정 삭제',
  description: '구글 캘린더 일정을 지운다(항상 승인 필요). query 는 대상 일정을 가리키는 말',
  risk: 'A3',
  external: true,
  input: deleteArgs,
  parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  async plan(ctx, args) {
    const nr = await notReady(ctx);
    if (nr) return { title: '일정 삭제', what: '', where: '', reversible: '', refuse: nr };
    try {
      const { hit, many } = args.eventId ? { hit: await getEvent(ctx.env, ctx.deps, args.eventId), many: [] as CalEvent[] } : await findEvent(ctx, args.query);
      if (!hit) return { title: '일정 삭제', what: '', where: '', reversible: '', ...(many.length ? { refuseList: many.map(asItem) } : {}), refuse: many.length ? say(ctx, `어떤 일정인지 하나로 정해 주세요.\n${many.map((e) => `— ${eventLine(e)}`).join('\n')}`, `어떤 일정인지 하나로 정해 줘.\n${many.map((e) => `— ${eventLine(e)}`).join('\n')}`) : say(ctx, '지울 일정을 찾지 못했어요(앞으로 30일).', '지울 일정을 못 찾았어(앞으로 30일).') };
      if (hit.recurring) return { title: '일정 삭제', what: '', where: '', reversible: '', refuse: say(ctx, '반복 일정은 랭이 지우지 않아요. 캘린더에서 직접 지워 주세요.', '반복 일정은 내가 안 지워. 캘린더에서 직접 지워 줘.') };
      return { title: '일정 삭제', ask: say(ctx, `“${hit.title}” ${eventLine(hit).replace(` ${hit.title}`, '')} 일정을 지울까요? 승인하면 지울게요.`, `“${hit.title}” ${eventLine(hit).replace(` ${hit.title}`, '')} 일정을 지울까? 승인하면 지울게.`), what: `“${hit.title}” ${eventLine(hit).replace(` ${hit.title}`, '')}`, where: 'Google 캘린더', reversible: '지우면 캘린더 휴지통에서 30일 안에 복원 가능', dueAt: hit.start, resolvedArgs: { query: args.query, eventId: hit.id, etag: hit.etag, title: hit.title } };
    } catch (err) {
      return { title: '일정 삭제', what: '', where: '', reversible: '', refuse: err instanceof CalendarNotConnected ? notConnectedText(err.reason) : say(ctx, '캘린더를 읽지 못했어요.', '캘린더를 못 읽었어.') };
    }
  },
  async run(ctx, args): Promise<ToolOutput> {
    if (!args.eventId) return { facts: { ok: false }, sensitive: [], text: say(ctx, '대상 일정이 확정되지 않아 지우지 않았어요.', '대상 일정이 안 정해져서 안 지웠어.'), sources: [] };
    try {
      const r = await deleteEvent(ctx.env, ctx.deps, args.eventId, args.etag ?? null);
      if (r === 'conflict') return { facts: { ok: false, conflict: true }, sensitive: [], text: say(ctx, '승인하는 사이에 일정이 바뀌어서 지우지 않았어요.', '그사이 일정이 바뀌어서 안 지웠어.'), sources: [CAL_CHIP], alert: true };
      if (r === 'forbidden') return { facts: { ok: false, forbidden: true }, sensitive: [], text: say(ctx, '이 일정을 지울 권한이 없어 지우지 않았어요(공유받은 일정이나 읽기 전용 캘린더). 일정은 그대로 있어요.', '지울 권한이 없어서 안 지웠어. 일정은 그대로야.'), sources: [CAL_CHIP], alert: true };
      // 연결된 예약 알림도 정리
      await run(ctx.env.DB, `UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE tool = 'reminder' AND status = 'planned' AND plan_json LIKE ?`, ctx.deps.now().toISOString(), `%"eventId":${JSON.stringify(args.eventId)}%`);
      return { facts: { ok: true, deleted: r === 'deleted' }, sensitive: [], text: r === 'deleted' ? say(ctx, `“${args.title ?? '일정'}”을 지웠어요.`, `“${args.title ?? '일정'}” 지웠어.`) : say(ctx, '그 일정은 이미 없어요.', '그 일정 이미 없어.'), sources: [CAL_CHIP] };
    } catch (err) {
      if (err instanceof CalendarNotConnected) return failText(ctx, err);
      throw err;
    }
  },
};

