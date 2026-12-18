// R45-01 Inbox 다중 등록: 원본 한 건 → 장부·기념일·알림·캘린더·가격 감시·기억 중 여러 개.
// - link_key(원본:목적지:변형) UNIQUE 로 같은 등록을 두 번 만들지 않는다(같은 영수증을 다시 눌러도)
// - 각 목적지는 기존 convertInbox 를 그대로 쓴다(캘린더는 A3 승인 카드, 기억은 화면 확인)
// - 하나가 실패해도 나머지는 진행하고, 다시 누르면 실패·미완료만 이어서 한다
// - 반품 처리: 그 원본에서 만든 알림만 정리하고(수동 알림은 그대로), 보증·가격 감시는 유지 여부를 묻는다
import { todayKst } from './dates';
import type { ExtractedField, LifeKind, RelationshipType } from '../../../shared/life';
import type { SettingsDto } from '../../../shared/types';
import type { AppDeps, Env } from '../env';
import { all, first, run } from '../lib/db';
import { convertInbox, reminderDateOf, type ConvertTarget } from './convert';
import { getInboxPayload, getLife, LifeError, updateInbox, updateLife } from './store';
import { isValidDate } from './dates';

export interface Selection {
  target: ConvertTarget;
  lifeKind?: LifeKind;
  fields?: ExtractedField[];
  relationship?: RelationshipType;
  personId?: string | null;
}
export type LinkStatus = 'pending' | 'done' | 'awaiting_approval' | 'failed' | 'rejected' | 'removed';
export interface LinkDto {
  target: ConvertTarget;
  linkKey: string;
  status: LinkStatus;
  resultId: string | null;
  cardId: string | null;
  error: string | null;
  updatedAt: string;
}
export interface PlanItem {
  target: ConvertTarget;
  linkKey: string;
  existing: LinkStatus | null;
  /** 이번에 실행할지(이미 끝났거나 승인 대기면 건너뜀) */
  willRun: boolean;
  needsApproval: boolean;
  problem: string | null;
  effect: string;
}

const EFFECT: Record<ConvertTarget, string> = {
  life: '생활 장부에 저장',
  memory: '기억으로 저장(확인한 내용만)',
  reminder: '예약 알림 1건',
  price: '가격 감시 등록(하루 1회 이하 확인, 구매 안 함)',
  date: '중요한 날짜로 저장(매년 미리 알림)',
  calendar: '캘린더 일정 — 승인 카드만 만들고, 승인해야 등록',
};

export const linkKeyOf = (inboxId: string, s: Selection) => `${inboxId}:${s.target}${s.target === 'life' && s.lifeKind ? `:${s.lifeKind}` : ''}`;

interface LinkRow {
  target: ConvertTarget;
  link_key: string;
  status: LinkStatus;
  result_id: string | null;
  card_id: string | null;
  error: string | null;
  updated_at: string;
}

/** 승인 카드 결과를 링크 상태에 반영(승인됨 → done, 거절·취소 → rejected) */
async function syncCards(env: Env, now: Date, inboxId: string): Promise<void> {
  const waiting = await all<{ id: string; card_id: string }>(env.DB, `SELECT id, card_id FROM inbox_links WHERE inbox_id = ? AND status = 'awaiting_approval' AND card_id IS NOT NULL`, inboxId);
  for (const w of waiting) {
    const t = await first<{ status: string }>(env.DB, `SELECT status FROM tasks WHERE id = ?`, w.card_id);
    const next = !t ? 'rejected' : t.status === 'done' ? 'done' : ['cancelled', 'rejected', 'failed'].includes(t.status) ? 'rejected' : null;
    if (next) await run(env.DB, `UPDATE inbox_links SET status = ?, updated_at = ? WHERE id = ?`, next, now.toISOString(), w.id);
  }
}

export async function listLinks(env: Env, now: Date, inboxId: string): Promise<LinkDto[]> {
  await syncCards(env, now, inboxId);
  const rows = await all<LinkRow>(env.DB, `SELECT target, link_key, status, result_id, card_id, error, updated_at FROM inbox_links WHERE inbox_id = ? ORDER BY created_at`, inboxId);
  return rows.map((r) => ({ target: r.target, linkKey: r.link_key, status: r.status, resultId: r.result_id, cardId: r.card_id, error: r.error, updatedAt: r.updated_at }));
}

function problemOf(s: Selection, fields: ExtractedField[], sourceRef: string | null, now: Date): string | null {
  const v = (k: string) => fields.find((f) => f.key === k)?.value ?? null;
  const date = (v('dueDate') ?? v('date')) as string | null;
  if (s.target === 'reminder' && !reminderDateOf(fields, now)) return '다가오는 날짜가 없어요. 알림 날짜를 넣어야 해요.';
  if ((s.target === 'calendar' || s.target === 'date') && !(date && isValidDate(String(date)))) return '날짜가 없어요. 날짜를 넣어야 해요.';
  if (s.target === 'calendar' && String(date) < new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10)) return '지난 날짜라 일정으로 만들지 않아요. 날짜를 고쳐 주세요.';
  if (s.target === 'price' && !(v('url') || sourceRef?.startsWith('http'))) return '상품 주소(URL)가 있어야 해요.';
  if (s.target === 'life' && !s.lifeKind) return '장부 종류를 골라 주세요.';
  return null;
}

/** 저장 전 미리보기: 선택별 결과·필요한 승인·문제 */
export async function planMulti(env: Env, now: Date, inboxId: string, selections: Selection[]): Promise<PlanItem[]> {
  const cur = await getInboxPayload(env, inboxId);
  if (!cur) throw new LifeError('not_found', 'Inbox 항목을 찾지 못했어요.');
  const links = new Map((await listLinks(env, now, inboxId)).map((l) => [l.linkKey, l.status]));
  return selections.map((s) => {
    const key = linkKeyOf(inboxId, s);
    const existing = links.get(key) ?? null;
    const problem = problemOf(s, s.fields ?? cur.payload.fields, cur.row.source_reference, now);
    return { target: s.target, linkKey: key, existing, willRun: !problem && !(existing === 'done' || existing === 'awaiting_approval'), needsApproval: s.target === 'calendar', problem, effect: EFFECT[s.target] };
  });
}

export interface MultiResult {
  items: (PlanItem & { status: LinkStatus | 'skipped'; message: string })[];
  complete: boolean;
}

/** 실행. 이미 끝난 것은 건너뛰고, 실패·미완료만 다시 한다 */
export async function runMulti(env: Env, deps: AppDeps, settings: SettingsDto, inboxId: string, selections: Selection[]): Promise<MultiResult> {
  const now = deps.now();
  const plan = await planMulti(env, now, inboxId, selections);
  const items: MultiResult['items'] = [];
  for (const [i, p] of plan.entries()) {
    const s = selections[i]!;
    if (!p.willRun) {
      items.push({ ...p, status: p.problem ? 'skipped' : (p.existing as LinkStatus), message: p.problem ?? '이미 등록했어요.' });
      continue;
    }
    const at = now.toISOString();
    // 자리를 먼저 차지한다(동시에 두 번 눌러도 하나만 실행)
    const claimed = await run(
      env.DB,
      `INSERT INTO inbox_links (id, inbox_id, target, link_key, status, created_at, updated_at) VALUES (?,?,?,?, 'pending', ?, ?)
       ON CONFLICT(link_key) DO UPDATE SET status = 'pending', error = NULL, updated_at = excluded.updated_at WHERE inbox_links.status IN ('failed','rejected','removed')`,
      crypto.randomUUID(),
      inboxId,
      s.target,
      p.linkKey,
      at,
      at,
    );
    if (claimed.meta.changes === 0) {
      items.push({ ...p, status: 'skipped', message: '다른 곳에서 처리 중이에요.' });
      continue;
    }
    try {
      const r = await convertInbox(env, deps, settings, inboxId, s.target, { lifeKind: s.lifeKind, fields: s.fields, relationship: s.relationship, personId: s.personId, multi: true });
      const status: LinkStatus = r.approvalTaskId ? 'awaiting_approval' : 'done';
      await run(env.DB, `UPDATE inbox_links SET status = ?, result_id = ?, card_id = ?, updated_at = ? WHERE link_key = ?`, status, r.id, r.approvalTaskId ?? null, now.toISOString(), p.linkKey);
      items.push({ ...p, status, message: r.message });
    } catch (err) {
      const msg = err instanceof LifeError ? err.message : '저장하지 못했어요.';
      await run(env.DB, `UPDATE inbox_links SET status = 'failed', error = ?, updated_at = ? WHERE link_key = ?`, msg.slice(0, 200), now.toISOString(), p.linkKey);
      items.push({ ...p, status: 'failed', message: msg });
    }
  }
  const complete = items.every((x) => x.status === 'done' || x.status === 'awaiting_approval');
  const first0 = items.find((x) => x.status === 'done' || x.status === 'awaiting_approval');
  if (first0) {
    const link = await first<{ result_id: string }>(env.DB, `SELECT result_id FROM inbox_links WHERE link_key = ?`, first0.linkKey);
    // 실패한 것이 있으면 목록에 남겨 그것만 다시 할 수 있게 한다(끝난 것은 건너뛴다)
    const failed = items.some((x) => x.status === 'failed');
    await updateInbox(env, now, inboxId, { ...(failed ? {} : { status: 'linked' as const }), linked: { type: first0.target, id: link?.result_id ?? '' }, ...(selections[0]?.fields ? { fields: selections[0].fields } : {}) });
  }
  return { items, complete };
}

// ---------------- 반품 처리 ----------------
// 생활 알림은 기록의 날짜(returnDeadline 등)에서 계산된다 → 반품 기한 날짜를 지우면 반품 알림만 멈춘다.
// 이 원본에서 다중 등록으로 만든 예약 알림만 취소한다(사용자가 따로 만든 알림은 원본 링크가 없어 대상이 아니다).
export interface ReturnPlan {
  recordId: string;
  name: string;
  reminders: { id: string; title: string; dueAt: string | null }[];
  hasReturnDate: boolean;
  /** 유지 여부를 물을 것 */
  ask: { warranty: boolean; priceWatchId: string | null };
}

export async function planReturn(env: Env, recordId: string): Promise<ReturnPlan> {
  const rec = await getLife(env, recordId);
  if (!rec) throw new LifeError('not_found', '기록을 찾지 못했어요.');
  const inboxId = (await first<{ inbox_id: string | null }>(env.DB, `SELECT inbox_id FROM life_records WHERE id = ?`, recordId))?.inbox_id ?? null;
  const reminderIds = inboxId ? (await all<{ result_id: string }>(env.DB, `SELECT result_id FROM inbox_links WHERE inbox_id = ? AND target = 'reminder' AND status = 'done' AND result_id IS NOT NULL`, inboxId)).map((r) => r.result_id) : [];
  const reminders = reminderIds.length
    ? await all<{ id: string; title: string; due_at: string | null }>(env.DB, `SELECT id, title, due_at FROM tasks WHERE id IN (${reminderIds.map(() => '?').join(',')}) AND tool = 'reminder' AND status = 'planned'`, ...reminderIds)
    : [];
  // 이 기록에서 시작한 일정에 딸린 알림("30분 전에 알려줘")도 이 반품의 알림이다
  const linked = await all<{ id: string; title: string; due_at: string | null }>(env.DB, `SELECT id, title, due_at FROM tasks WHERE tool = 'reminder' AND status = 'planned' AND json_extract(plan_json, '$.lifeId') = ?`, recordId);
  for (const l of linked) if (!reminders.some((r) => r.id === l.id)) reminders.push(l);
  const price = inboxId ? await first<{ result_id: string }>(env.DB, `SELECT result_id FROM inbox_links WHERE inbox_id = ? AND target = 'price' AND status = 'done'`, inboxId) : null;
  return {
    recordId,
    name: rec.name,
    reminders: reminders.map((r) => ({ id: r.id, title: r.title, dueAt: r.due_at })),
    hasReturnDate: !!rec.dates.returnDeadline,
    ask: { warranty: !!rec.dates.warrantyEndDate, priceWatchId: price?.result_id ?? null },
  };
}

export async function applyReturn(env: Env, now: Date, recordId: string, keep: { warranty: boolean; priceWatch: boolean }): Promise<{ remindersCancelled: number; returnDateCleared: boolean; recordEnded: boolean; priceWatchPaused: boolean }> {
  const p = await planReturn(env, recordId);
  const at = now.toISOString();
  let cancelled = 0;
  for (const r of p.reminders) cancelled += (await run(env.DB, `UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'planned'`, at, r.id)).meta.changes;
  const rec = (await getLife(env, recordId))!;
  const { returnDeadline: _drop, ...dates } = rec.dates;
  // 타임라인에 한 번만 남도록 처음 표시한 날만 적는다
  if (rec.recordState === 'normal') dates.returnedDate = todayKst(now);
  const ended = !(keep.warranty && p.ask.warranty);
  await updateLife(env, now, recordId, { dates, recordState: rec.recordState === 'normal' ? 'returned' : rec.recordState, ...(ended ? { status: 'ended' as const } : {}) });
  let paused = false;
  if (p.ask.priceWatchId && !keep.priceWatch) paused = (await run(env.DB, `UPDATE price_watch_items SET status = 'paused', updated_at = ? WHERE id = ?`, at, p.ask.priceWatchId)).meta.changes > 0;
  return { remindersCancelled: cancelled, returnDateCleared: p.hasReturnDate, recordEnded: ended, priceWatchPaused: paused };
}
