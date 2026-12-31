// R45-03 연속 대화 엔진: 이어 말하기(followup.ts)를 세션 상태(store.ts)에 적용한다.
// - 목록은 원본 id(ref)로 기억 → 다시 불러 순서가 바뀌어도 고른 대상은 그대로
// - 초안이 바뀔 때마다 이전 승인 카드(미실행)는 취소하고 새 카드 하나만 남긴다(A3 승인은 그대로)
// - 모호함·지워진 일정·만료·다른 세션은 지어내지 않고 되묻는다
// - "하지 마": 미실행 초안은 취소, 이미 실행된 변경은 결과부터 알려 준다
import { topicJosa } from '../../../shared/life';
import { DIALOG_TTL_MS, type DialogDraft, type DialogItem, type DialogStateDto } from '../../../shared/dialog';
import type { ChatEvent, SourceChip } from '../../../shared/types';
import { getEvent, listEvents, overlaps } from '../connectors/gcal';
import { featureOn } from '../lib/features';
import { fmtKst, fromKst, kstParts } from '../lib/time';
import { getTaskRow, setTaskStatus } from '../agent/repo';
import { eveningHour, parseWhen } from '../agent/timeparse';
import { linkEventReminder } from '../agent/tools/eventReminder';
import { say, type ToolContext } from '../agent/tools/types';
import { HOUR, parseFollowUp, vagueShift, type FollowUp } from './followup';
import { clearDialog, DialogConflict, loadDialog, saveDialog } from './store';

export interface DialogReply {
  text: string;
  events: ChatEvent[];
  sources: SourceChip[];
  alert?: boolean;
  /** 대화창에 보여 줄 현재 상태(없으면 지움) */
  state: DialogStateDto | null;
}

/** 승인 카드 만들기(loop.ts 의 step 을 넘겨받는다 — 정책·승인은 일반 경로와 같다) */
export type MakeCard = (args: Record<string, unknown>, tool: 'calendar_update' | 'calendar_create' | 'calendar_delete') => Promise<{ taskId: string | null; text: string; events: ChatEvent[] }>;

const CAL: SourceChip = { label: 'Google 캘린더·일정', href: null };
/** 말로 만든 등록 카드에서 온 후보(생활 장부 기록이 아님) */
const NEW = 'new:';
const mins = (m: number) => (m >= 60 && m % 60 === 0 ? `${m / 60}시간` : `${m}분`);
const when = (iso: string) => fmtKst(new Date(iso));
const dayOnly = (d: Date) => {
  const k = kstParts(d);
  return `${k.m}월 ${k.d}일(${'일월화수목금토'[k.dow]})`;
};
const numbered = (list: DialogItem[]) => list.map((e, i) => `${i + 1}. ${e.title} ${e.allDay ? `${e.start.slice(5, 10).replace('-', '/')} 종일` : when(e.start)}`);

function pickItem(state: DialogStateDto, f: FollowUp): { item: DialogItem | null; error: string | null } {
  const L = state.list;
  if (typeof f.pick === 'number') {
    if (f.pick < 1 || f.pick > L.length) return { item: null, error: `목록에는 ${L.length}개뿐이에요.` };
    return { item: L[f.pick - 1]!, error: null };
  }
  if (f.pick === 'last') return { item: L.at(-1) ?? null, error: null };
  const sel = state.selectedRef ? L.find((x) => x.ref === state.selectedRef) : null;
  if (sel) return { item: sel, error: null };
  if (L.length === 1) return { item: L[0]!, error: null };
  return { item: null, error: null };
}

/** 날짜 표현을 적용: 시각을 말했으면 그 시각, 아니면 앞서 정한 시각(base)의 시·분 유지 */
function applyDay(dayText: string, hasTime: boolean, base: Date, now: Date): Date | null {
  if (hasTime) return parseWhen(dayText, now)?.at ?? null;
  const p = parseWhen(dayText, now)?.at ?? (/오늘/.test(dayText) ? now : null);
  if (!p) return null;
  const d = kstParts(p);
  const b = kstParts(base);
  return fromKst(d.y, d.m, d.d, b.h, b.min);
}

/** 시각만 바꾸기: 날짜는 그대로. 오전·오후를 말하지 않았으면 지금 시각에 가까운 쪽(카드에 적힌 시각을 보고 승인한다) */
function applyTime(text: string, base: Date): Date | null {
  const m = /^(새벽|아침|오전|오후|낮|저녁|밤)?\s*(\d{1,2}|[가-힣]+?)\s*시(?:\s*(반|\d{1,2}))?/.exec(text);
  const h = m ? (HOUR[m[2]!] ?? Number(m[2])) : NaN;
  const min = m?.[3] === '반' ? 30 : Number(m?.[3] ?? 0);
  if (!m || !(h >= 0 && h <= 24) || min > 59) return null;
  const b = kstParts(base);
  if (m[1]) {
    const p = parseWhen(`오늘 ${text}`, fromKst(b.y, b.m, b.d, 0, 0));
    return p?.at ?? null;
  }
  const at = (hour: number) => fromKst(b.y, b.m, b.d, hour, min);
  if (h === 0 || h >= 12) return at(h);
  return Math.abs(at(h).getTime() - base.getTime()) <= Math.abs(at(h + 12).getTime() - base.getTime()) ? at(h) : at(h + 12);
}

/**
 * 이어 말하기면 처리하고 답을 돌려준다. 이어 말하기가 아니면 null(보통 경로로).
 */
export async function handleFollowUp(ctx: ToolContext, text: string, makeCard: MakeCard): Promise<DialogReply | null> {
  const key = ctx.session;
  if (!key) return null;
  const f = parseFollowUp(text);
  const db = ctx.env.DB;
  const vague = f ? null : vagueShift(text);
  if (vague && (await featureOn(db, 'dialog'))) {
    const d = await loadDialog(db, key, ctx.deps.now());
    const target = d && !d.expired ? d.state.list.find((x) => x.ref === (d.state.draft?.ref ?? d.state.selectedRef)) : null;
    if (d && target) {
      const dir = vague === 'later' ? '뒤로' : '앞으로';
      return { text: say(ctx, `“${target.title}” 일정을 얼마나 ${dir} 옮길까요? “30분 더 ${dir}”처럼 말해 주세요.`, `“${target.title}” 일정 얼마나 ${dir} 옮길까? “30분 더 ${dir}”처럼 말해 줘.`), events: [], sources: [CAL], state: d.state };
    }
  }
  if (!f) return null;
  if (!(await featureOn(db, 'dialog'))) return null;
  const now = ctx.deps.now();
  const loaded = await loadDialog(db, key, now);
  const strong = f.pick !== null || f.shiftMin !== null || f.dayText !== null || f.correction;

  // 앞 대화가 없으면 보통 경로가 "어떤 일정인지" 되묻는다
  if (f.remove && (!loaded || loaded.expired)) return null;
  if (!loaded || loaded.expired) {
    if (loaded?.expired) await clearDialog(db, key);
    if (!strong) return null; // "한 시간 전에 알려줘"·"취소해"는 보통 경로가 다룬다
    const why = loaded?.expired ? say(ctx, `앞 대화가 ${DIALOG_TTL_MS / 60_000}분 넘게 지나 만료됐어요.`, `앞 대화가 ${DIALOG_TTL_MS / 60_000}분 넘게 지나서 만료됐어.`) : say(ctx, '어떤 목록을 말씀하시는지 모르겠어요.', '어떤 목록 말하는지 모르겠어.');
    return { text: `${why} ${say(ctx, '먼저 “이번 주 일정 보여줘”처럼 일정을 불러 주세요.', '먼저 “이번 주 일정 보여줘”처럼 일정을 불러 줘.')}`, events: [], sources: [], state: null };
  }
  let state = loaded.state;
  const v0 = state.version;
  const save = async (next: Omit<DialogStateDto, 'version' | 'expiresAt'>) => (state = await saveDialog(db, key, now, next, v0));

  try {
    // ---------- 하지 마 ----------
    if (f.cancel) {
      const d = state.draft;
      if (!d) {
        if (!f.correction) return null;
        return { text: say(ctx, '취소할 초안이 없어요.', '취소할 초안이 없어.'), events: [], sources: [], state };
      }
      const t = d.taskId ? await getTaskRow(db, d.taskId) : null;
      if (t && (t.status === 'done' || t.status === 'running')) {
        const result = t.status === 'done' ? (JSON.parse(t.result_json ?? '{}') as { text?: string }).text ?? t.what : null;
        const msg = t.status === 'done' ? say(ctx, `이미 실행된 변경이에요: ${result}\n되돌리려면 원래 시각을 말해 주세요(다시 승인 필요).`, `이미 실행된 변경이야: ${result}\n되돌리려면 원래 시각을 말해 줘(다시 승인 필요).`) : say(ctx, '이미 실행 중이에요. 결과를 확인한 뒤 작업함에 남길게요.', '이미 실행 중이야. 결과 확인하고 작업함에 남길게.');
        return { text: msg, events: [], sources: [{ label: '작업함', href: '/tasks' }], state };
      }
      if (t && t.status === 'awaiting_approval') await setTaskStatus(db, now, t.id, 'cancelled');
      await save({ list: state.list, selectedRef: state.selectedRef, draft: null, pending: null });
      return { text: say(ctx, '알겠어요. 초안을 취소했고 일정은 바뀌지 않았어요.', '알겠어. 초안 취소했고 일정은 안 바뀌었어.'), events: [], sources: [], state };
    }

    // ---------- 대상 ----------
    const picked = pickItem(state, f);
    let item = picked.item;
    const error = picked.error;
    if (!item) {
      const q = error ?? say(ctx, '어느 일정인지 번호로 말해 주세요.', '어느 일정인지 번호로 말해 줘.');
      await save({ ...state, pending: { question: q, options: state.list.map((x) => x.ref) } });
      return { text: [q, ...numbered(state.list)].join('\n'), events: [], sources: [], state };
    }
    // 대상을 바꾸면 이전 대상의 미실행 카드는 취소
    let prevCancelled = false;
    const cancelDraftCard = async (d: DialogDraft | null) => {
      if (!d?.taskId) return;
      const t = await getTaskRow(db, d.taskId);
      if (t?.status === 'awaiting_approval') {
        await setTaskStatus(db, now, t.id, 'cancelled');
        prevCancelled = true;
      }
    };
    // 후보(slot)를 승인해 일정이 됐으면 이제부터는 그 일정이 대상이다
    if (item.kind === 'slot' && state.draft?.ref === item.ref && state.draft.taskId) {
      const t = await getTaskRow(db, state.draft.taskId);
      const eventId = t?.status === 'done' ? /"eventId":"([^"]+)"/.exec(t.result_json ?? '')?.[1] : undefined;
      if (eventId) {
        const made: DialogItem = { ...item, kind: 'event', ref: `cal:${eventId}`, id: eventId, start: state.draft.start ?? item.start, end: state.draft.end ?? item.end, ...(item.id.startsWith(NEW) ? {} : { lifeId: item.id }) };
        // 저장은 이 말을 다 처리한 뒤 한 번만(버전 확인)
        state = { ...state, list: state.list.map((x) => (x.ref === item!.ref ? made : x)), selectedRef: made.ref, draft: null };
        item = made;
      }
    }
    // 종일 카드: 날짜·끝나는 날만 바꾼다. 시각을 말하면 그날 한 시간짜리 일정이 된다
    const allDaySlot = async (slot: DialogItem, d: DialogDraft | null): Promise<DialogReply> => {
      const DAY_MS = 86_400_000;
      const from = new Date(d?.start ?? slot.start);
      const to = new Date(d?.end ?? slot.end);
      const day = f.dayText ? applyDay(f.dayText, false, from, now) : null;
      const last = f.untilText ? applyDay(/월|요일|오늘|내일|모레/.test(f.untilText) ? f.untilText : `${kstParts(from).m}월 ${f.untilText}`, false, from, now) : null;
      const start = day ?? from;
      const end = last ? new Date(last.getTime() + DAY_MS) : new Date(start.getTime() + (to.getTime() - from.getTime()));
      const clock = f.dayHasTime ? parseWhen(f.dayText!, now)?.at : f.timeText ? parseWhen(eveningHour(`${slot.title} ${f.timeText}`), start > now ? start : now)?.at : null;
      const bad = f.shiftMin !== null || f.remindBeforeMin !== null || (f.untilText !== null && !last) || (f.dayText !== null && !day) || end <= start || (!!clock && to.getTime() - from.getTime() > DAY_MS);
      if (bad) return { text: say(ctx, '종일 일정이라 날짜만 바꿀 수 있어요(예: “아니 1월 6일로”, “아니 8일까지로”).', '종일 일정이라 날짜만 바꿀 수 있어(예: “아니 1월 6일로”, “아니 8일까지로”).'), events: [], sources: [], state };
      await cancelDraftCard(d);
      const span = clock ? { start: clock, end: new Date(clock.getTime() + 3_600_000), allDay: false } : { start, end, allDay: true };
      const card = await makeCard({ title: slot.title.slice(0, 80), when: fmtKst(span.start), start: span.start.toISOString(), end: span.end.toISOString(), allDay: span.allDay }, 'calendar_create');
      const next: DialogItem = { ...slot, start: span.start.toISOString(), end: span.end.toISOString(), allDay: span.allDay };
      await save({ list: state.list.map((x) => (x.ref === slot.ref ? next : x)), selectedRef: slot.ref, draft: card.taskId ? { ref: slot.ref, tool: 'calendar_create', start: next.start, end: next.end, remindBeforeMin: null, taskId: card.taskId } : null, pending: null });
      const label = clock ? fmtKst(clock) : `${dayOnly(start)}${end.getTime() - start.getTime() > DAY_MS ? `~${dayOnly(new Date(end.getTime() - 1))}` : ''} 종일`;
      return { text: card.taskId ? [say(ctx, `“${slot.title}” ${label}. 승인하면 등록할게요.`, `“${slot.title}” ${label}. 승인하면 등록할게.`), prevCancelled ? say(ctx, '앞 카드는 취소했어요.', '앞 카드는 취소했어.') : ''].filter(Boolean).join('\n') : card.text, events: card.events, sources: [CAL], state };
    };
    let draft = state.draft && state.draft.ref === item.ref ? state.draft : null;
    if (state.draft && state.draft.ref !== item.ref && (item.kind === 'slot' || f.remove || f.shiftMin !== null || f.dayText !== null || f.timeText !== null || f.untilText !== null || f.remindBeforeMin !== null)) await cancelDraftCard(state.draft);
    // 실행이 끝난(또는 거절·만료된) 카드의 초안은 더 이어 붙이지 않는다 — 다음 변경은 지금 원본에서 시작
    if (draft?.taskId) {
      const t = await getTaskRow(db, draft.taskId);
      if (t && t.status !== 'awaiting_approval') draft = null;
    }

    // ---------- 아직 등록하지 않은 후보를 취소: 카드만 버린다 ----------
    if (f.remove && item.kind === 'slot') {
      await cancelDraftCard(draft);
      await save({ list: state.list, selectedRef: null, draft: null, pending: null });
      return { text: say(ctx, '아직 등록하지 않은 시간이에요. 캘린더에서 지울 것은 없어요.', '아직 등록 안 한 시간이야. 캘린더에서 지울 건 없어.') + (prevCancelled ? say(ctx, ' 승인 카드는 취소했어요.', ' 승인 카드는 취소했어.') : ''), events: [], sources: [], state };
    }

    // ---------- 빈 시간 후보(아직 일정이 아님): 고르거나 옮기면 등록 카드 ----------
    if (item.kind === 'slot') {
      const slot = item;
      if (slot.allDay) return await allDaySlot(slot, draft);
      const dur = new Date(slot.end).getTime() - new Date(slot.start).getTime();
      let start = new Date(draft?.start ?? slot.start);
      if (f.dayText) {
        const d = applyDay(f.dayText, f.dayHasTime, start, now);
        if (!d) return { text: say(ctx, `“${f.dayText}”을(를) 날짜로 이해하지 못했어요.`, `“${f.dayText}” 날짜를 못 알아들었어.`), events: [], sources: [], state };
        start = d;
      }
      if (f.timeText) start = applyTime(f.timeText, start) ?? start;
      if (f.shiftMin !== null) start = new Date(start.getTime() + f.shiftMin * 60_000);
      const until = f.untilText ? applyTime(f.untilText, start) : null;
      const end = until && until > start ? until : new Date(start.getTime() + (draft?.start && draft.end ? new Date(draft.end).getTime() - new Date(draft.start).getTime() : dur));
      const remind = f.remindBeforeMin ?? draft?.remindBeforeMin ?? null;
      const stop = async (polite: string, casual: string) => {
        await save({ list: state.list, selectedRef: slot.ref, draft, pending: null });
        return { text: say(ctx, polite, casual), events: [], sources: [CAL], state };
      };
      if (start <= now) return await stop(`${fmtKst(start)}${topicJosa(fmtKst(start))} 이미 지난 시각이에요. 다른 시각을 말해 주세요.`, `${fmtKst(start)}${topicJosa(fmtKst(start))} 이미 지난 시각이야. 다른 시각을 말해 줘.`);
      if (slot.until && end > new Date(slot.until)) return await stop(`${fmtKst(start)}${topicJosa(fmtKst(start))} 기한(${fmtKst(new Date(slot.until))})을 넘겨요. 더 이른 시각을 말해 주세요.`, `${fmtKst(start)}${topicJosa(fmtKst(start))} 기한(${fmtKst(new Date(slot.until))})을 넘겨. 더 이른 시각을 말해 줘.`);
      // 바꾼 시각으로 충돌을 다시 확인(캐시 없이)
      const day = 86_400_000;
      const hit = overlaps((await listEvents(ctx.env, ctx.deps, new Date(start.getTime() - day), new Date(end.getTime() + day), { fresh: true })).filter((e) => !e.allDay), start.toISOString(), end.toISOString());
      if (hit.length) return await stop(`${fmtKst(start)}에는 “${hit[0]!.title}” 일정과 겹쳐서 카드를 만들지 않았어요. 다른 시각을 말해 주세요.`, `${fmtKst(start)}에는 “${hit[0]!.title}” 일정이랑 겹쳐서 카드 안 만들었어. 다른 시각을 말해 줘.`);
      await cancelDraftCard(draft);
      const card = await makeCard({ title: slot.title.slice(0, 80), when: fmtKst(start), start: start.toISOString(), end: end.toISOString(), allDay: false, ...(slot.id.startsWith(NEW) ? {} : { lifeId: slot.id }), ...(remind !== null ? { remindBeforeMin: Math.min(remind, 1440) } : {}) }, 'calendar_create');
      await save({ list: state.list, selectedRef: slot.ref, draft: card.taskId ? { ref: slot.ref, tool: 'calendar_create', start: start.toISOString(), end: end.toISOString(), remindBeforeMin: remind, taskId: card.taskId } : null, pending: null });
      const text = card.taskId ? say(ctx, `“${slot.title}” ${fmtKst(start)}${until ? `~${fmtKst(end).replace(/^.*\) /, '')}` : ''}${remind !== null ? `, ${mins(remind)} 전 알림` : ''}. 겹치는 일정은 없어요. 승인하면 이 시각 그대로 등록할게요.`, `“${slot.title}” ${fmtKst(start)}${until ? `~${fmtKst(end).replace(/^.*\) /, '')}` : ''}${remind !== null ? `, ${mins(remind)} 전 알림` : ''}. 겹치는 일정 없어. 승인하면 이 시각 그대로 등록할게.`) : card.text;
      return { text: [text, prevCancelled ? say(ctx, '앞 카드는 취소했어요.', '앞 카드는 취소했어.') : ''].filter(Boolean).join('\n'), events: card.events, sources: [CAL], state };
    }

    // ---------- 원본 다시 확인 ----------
    const fresh = await getEvent(ctx.env, ctx.deps, item.id);
    if (!fresh) {
      await cancelDraftCard(draft);
      const list = state.list.filter((x) => x.ref !== item!.ref);
      await save({ list, selectedRef: null, draft: null, pending: null });
      return { text: say(ctx, `“${item.title}” 일정이 캘린더에서 지워졌어요. 다른 일정을 골라 주세요.`, `“${item.title}” 일정이 캘린더에서 지워졌어. 다른 거 골라 줘.`) + (list.length ? `\n${numbered(list).join('\n')}` : ''), events: [], sources: [], alert: true, state };
    }
    const moved = fresh.start !== item.start || fresh.title !== item.title;
    const note = moved ? say(ctx, `목록을 보여 드린 뒤 원본이 바뀌었어요: ${item.title} ${when(item.start)} → ${fresh.title} ${when(fresh.start)}.`, `목록 보여 준 뒤 원본이 바뀌었어: ${item.title} ${when(item.start)} → ${fresh.title} ${when(fresh.start)}.`) : '';
    const cur: DialogItem = { ...item, title: fresh.title, start: fresh.start, end: fresh.end, allDay: fresh.allDay, etag: fresh.etag ?? null };
    const list = state.list.map((x) => (x.ref === item!.ref ? cur : x));

    // 지우기: 고른 그 일정만, 항상 승인 카드로(A3)
    if (f.remove) {
      await cancelDraftCard(draft);
      const card = await makeCard({ query: cur.title.slice(0, 80) || '일정', eventId: cur.id }, 'calendar_delete');
      await save({ list, selectedRef: cur.ref, draft: card.taskId ? { ref: cur.ref, tool: 'calendar_delete', start: null, end: null, remindBeforeMin: null, taskId: card.taskId } : null, pending: null });
      const text = card.taskId ? say(ctx, `“${cur.title}” ${when(cur.start)} 일정을 캘린더에서 지울까요? 승인하면 지울게요.`, `“${cur.title}” ${when(cur.start)} 일정을 캘린더에서 지울까? 승인하면 지울게.`) : card.text;
      return { text: [note, text, prevCancelled ? say(ctx, '앞 카드는 취소했어요.', '앞 카드는 취소했어.') : ''].filter(Boolean).join('\n'), events: card.events, sources: [CAL], state };
    }

    // 고르기만("두 번째 거")
    if (f.shiftMin === null && f.dayText === null && f.timeText === null && f.untilText === null && f.remindBeforeMin === null) {
      await save({ list, selectedRef: cur.ref, draft, pending: null });
      return { text: [note, say(ctx, `“${cur.title}” ${when(cur.start)}을(를) 골랐어요. 어떻게 바꿀까요?`, `“${cur.title}” ${when(cur.start)} 골랐어. 어떻게 바꿀까?`)].filter(Boolean).join('\n'), events: [], sources: [], state };
    }
    if (f.untilText !== null) return { text: say(ctx, '이미 있는 일정의 끝 시각만 바꾸는 것은 아직 못 해요. 캘린더에서 바꿔 주세요.', '이미 있는 일정의 끝 시각만 바꾸는 건 아직 못 해. 캘린더에서 바꿔 줘.'), events: [], sources: [CAL], state };
    if (cur.allDay && (f.shiftMin !== null || f.dayHasTime || f.timeText !== null || f.remindBeforeMin !== null)) {
      return { text: say(ctx, '종일 일정은 날짜만 옮길 수 있어요(예: “목요일로”).', '종일 일정은 날짜만 옮길 수 있어(예: “목요일로”).'), events: [], sources: [], state };
    }

    // ---------- 초안 계산 ----------
    const dur = new Date(cur.end).getTime() - new Date(cur.start).getTime();
    let start = new Date(draft?.start ?? cur.start);
    if (f.dayText) {
      const d = applyDay(f.dayText, f.dayHasTime, start, now);
      if (!d) return { text: say(ctx, `“${f.dayText}”을(를) 날짜로 이해하지 못했어요.`, `“${f.dayText}” 날짜를 못 알아들었어.`), events: [], sources: [], state };
      start = d;
    }
    if (f.timeText) start = applyTime(f.timeText, start) ?? start;
    if (f.shiftMin !== null) start = new Date(start.getTime() + f.shiftMin * 60_000);
    const remind = f.remindBeforeMin ?? draft?.remindBeforeMin ?? null;
    const timeChanged = start.toISOString() !== new Date(cur.start).toISOString();

    // 시각은 그대로, 알림만: 일정은 안 바꾸므로 승인 카드 없이 알림만 건다(A1, 작업함에서 취소 가능)
    if (!timeChanged && !draft?.start && remind !== null) {
      const at = await linkEventReminder(ctx, cur, remind);
      await save({ list, selectedRef: cur.ref, draft: null, pending: null });
      const msg = at ? say(ctx, `“${cur.title}” ${mins(remind)} 전, ${fmtKst(at)}에 알려 드릴게요.`, `“${cur.title}” ${mins(remind)} 전, ${fmtKst(at)}에 알려 줄게.`) : say(ctx, '알림 시각이 이미 지났어요.', '알림 시각이 이미 지났어.');
      return { text: [note, msg].filter(Boolean).join('\n'), events: [], sources: [{ label: '작업함', href: '/tasks' }], state };
    }
    if (start <= now) return { text: say(ctx, `${fmtKst(start)}${topicJosa(fmtKst(start))} 이미 지난 시각이라 바꾸지 않을게요.`, `${fmtKst(start)}${topicJosa(fmtKst(start))} 이미 지난 시각이라 안 바꿀게.`), events: [], sources: [], state };

    await cancelDraftCard(draft);
    const end = new Date(start.getTime() + dur);
    const card = await makeCard({ query: cur.title, eventId: cur.id, start: start.toISOString(), end: end.toISOString(), allDay: cur.allDay, ...(remind !== null ? { remindBeforeMin: remind } : {}) }, 'calendar_update');
    const nextDraft: DialogDraft | null = card.taskId ? { ref: cur.ref, tool: 'calendar_update', start: start.toISOString(), end: end.toISOString(), remindBeforeMin: remind, taskId: card.taskId } : null;
    await save({ list, selectedRef: cur.ref, draft: nextDraft, pending: null });
    const summary = card.taskId
      ? say(ctx, `“${cur.title}” ${when(cur.start)} → ${fmtKst(start)}${remind !== null ? `, ${mins(remind)} 전 알림` : ''}. 승인하면 바꿀게요.`, `“${cur.title}” ${when(cur.start)} → ${fmtKst(start)}${remind !== null ? `, ${mins(remind)} 전 알림` : ''}. 승인하면 바꿀게.`)
      : card.text;
    const prev = prevCancelled ? say(ctx, '앞 카드는 취소했어요.', '앞 카드는 취소했어.') : '';
    return { text: [note, summary, prev].filter(Boolean).join('\n'), events: card.events, sources: [CAL], state };
  } catch (e) {
    if (e instanceof DialogConflict) return { text: say(ctx, '다른 화면에서 대화가 먼저 바뀌었어요. 다시 말해 주세요.', '다른 화면에서 대화가 먼저 바뀌었어. 다시 말해 줘.'), events: [], sources: [], alert: true, state: null };
    throw e;
  }
}

/** 목록을 보여 준 직후: 새 목록을 기억한다. 고른 대상·초안은 새 목록에 같은 ref 가 있으면 유지 */
export async function rememberList(ctx: ToolContext, list: DialogItem[]): Promise<DialogStateDto | null> {
  if (!ctx.session || !list.length || !(await featureOn(ctx.env.DB, 'dialog'))) return null;
  const now = ctx.deps.now();
  const cur = await loadDialog(ctx.env.DB, ctx.session, now);
  const live = cur && !cur.expired ? cur.state : null;
  const keep = (ref: string | null | undefined) => (ref && list.some((x) => x.ref === ref) ? ref : null);
  const selectedRef = keep(live?.selectedRef);
  const draft = live?.draft && keep(live.draft.ref) ? live.draft : null;
  try {
    return await saveDialog(ctx.env.DB, ctx.session, now, { list, selectedRef, draft, pending: null }, live ? live.version : null);
  } catch (e) {
    if (e instanceof DialogConflict) return null;
    throw e;
  }
}

/**
 * 목록 없이 말로 만든 일정 카드도 이어서 고칠 수 있게 기억한다(D-85): "치과 4시로 옮겨줘" → "아니 5시로".
 * 같은 일정의 앞 카드가 아직 기다리면 취소한다(한 일정에 서로 다른 카드 두 장이 남지 않게).
 */
export async function rememberCard(ctx: ToolContext, taskId: string): Promise<{ state: DialogStateDto; replaced: boolean } | null> {
  const db = ctx.env.DB;
  if (!ctx.session || !(await featureOn(db, 'dialog'))) return null;
  const t = await getTaskRow(db, taskId);
  if (!t || (t.tool !== 'calendar_create' && t.tool !== 'calendar_update' && t.tool !== 'calendar_delete')) return null;
  const a = JSON.parse(t.plan_json ?? '{}') as { title?: string; eventId?: string; start?: string; end?: string; allDay?: boolean; remindBeforeMin?: number };
  let item: DialogItem | null = null;
  if (t.tool === 'calendar_create') {
    if (a.start && a.end) item = { ref: `slot:${NEW}${t.id}`, kind: 'slot', id: `${NEW}${t.id}`, title: a.title ?? '일정', start: a.start, end: a.end, allDay: !!a.allDay, etag: null };
  } else if (a.eventId) {
    const e = await getEvent(ctx.env, ctx.deps, a.eventId).catch(() => null);
    if (e) item = { ref: `cal:${e.id}`, kind: 'event', id: e.id, title: e.title, start: e.start, end: e.end, allDay: e.allDay, etag: e.etag ?? null };
  }
  if (!item) return null;
  const now = ctx.deps.now();
  const cur = await loadDialog(db, ctx.session, now);
  const live = cur && !cur.expired ? cur.state : null;
  let replaced = false;
  if (live?.draft?.ref === item.ref && live.draft.taskId && live.draft.taskId !== taskId) {
    const old = await getTaskRow(db, live.draft.taskId);
    if (old?.status === 'awaiting_approval') {
      await setTaskStatus(db, now, old.id, 'cancelled');
      replaced = true;
    }
  }
  const known = live?.list.some((x) => x.ref === item.ref);
  const list = known ? live!.list.map((x) => (x.ref === item.ref ? item : x)) : [...(live?.list ?? []), item];
  try {
    const state = await saveDialog(db, ctx.session, now, { list, selectedRef: item.ref, draft: { ref: item.ref, tool: t.tool, start: a.start ?? null, end: a.end ?? null, remindBeforeMin: a.remindBeforeMin ?? null, taskId }, pending: null }, live ? live.version : null);
    return { state, replaced };
  } catch (e) {
    if (e instanceof DialogConflict) return null;
    throw e;
  }
}
