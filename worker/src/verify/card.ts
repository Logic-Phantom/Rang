// R41-01 승인 카드 묶음: 카드에 보인 인자 해시·대상 id·대상 버전·만료를 저장하고, 승인 직전에 다시 확인한다.
// 대상이 바뀌었으면(예: 승인 직전에 일정이 수정됨) 기존 카드를 폐기하고 새 카드를 만들어 변경 전후를 다시 보여 준다.
import type { AppDeps, Env } from '../env';
import { first, run, type Db } from '../lib/db';
import { argsHash } from '../lib/hash';
import { featureOn } from '../lib/features';
import { CalendarNotConnected, getEvent, notConnectedText } from '../connectors/gcal';

/** A2·A3 카드의 기본 유효 시간(기존 작업 단계 카드 24시간과 같다) */
export const CARD_TTL_MS = 24 * 3600_000;

export function targetOf(tool: string, args: Record<string, unknown>): { ref: string | null; version: string | null } {
  if ((tool === 'calendar_update' || tool === 'calendar_delete') && typeof args.eventId === 'string') return { ref: `gcal:${args.eventId}`, version: typeof args.etag === 'string' ? args.etag : null };
  if (tool === 'calendar_create') return { ref: 'gcal:new', version: null };
  if (tool === 'workflow_rerun' && typeof args.key === 'string') return { ref: `wf:${args.key}`, version: null };
  return { ref: null, version: null };
}

export async function bindCard(db: Db, now: Date, cardId: string, tool: string, args: Record<string, unknown>): Promise<void> {
  if (!(await featureOn(db, 'verify'))) return;
  const t = targetOf(tool, args);
  await run(db, `UPDATE tasks SET args_hash = ?, target_ref = ?, target_version = ?, expires_at = ? WHERE id = ?`, await argsHash(args), t.ref, t.version, new Date(now.getTime() + CARD_TTL_MS).toISOString(), cardId);
}

interface CardRow {
  id: string;
  tool: string;
  plan_json: string;
  status: string;
  args_hash?: string | null;
  target_ref?: string | null;
  target_version?: string | null;
  expires_at?: string | null;
}

export type CardCheck = { ok: true } | { ok: false; code: 'expired' | 'tampered' | 'target_missing' | 'target_changed'; reason: string; reissue: boolean };

/** 승인 직전 검사(캐시 없이 대상 재조회). 실패면 카드를 닫는다. 새 카드는 호출한 쪽이 reissue 로 만든다 */
export async function checkCard(env: Env, deps: AppDeps, cardId: string): Promise<CardCheck> {
  if (!(await featureOn(env.DB, 'verify'))) return { ok: true };
  const row = await first<CardRow>(env.DB, `SELECT id, tool, plan_json, status, args_hash, target_ref, target_version, expires_at FROM tasks WHERE id = ?`, cardId);
  if (!row || !row.args_hash) return { ok: true }; // 4.1 이전에 만든 카드: 기존 검사만
  const now = deps.now();
  let res: CardCheck = { ok: true };
  if (row.expires_at && now.getTime() > new Date(row.expires_at).getTime()) res = { ok: false, code: 'expired', reason: '승인 카드가 만료됐어요(24시간). 다시 요청하면 새 카드를 만들어요.', reissue: false };
  else if ((await argsHash(JSON.parse(row.plan_json))) !== row.args_hash) res = { ok: false, code: 'tampered', reason: '승인 카드 내용이 처음 보여 준 것과 달라 실행하지 않았어요.', reissue: false };
  else if (row.target_ref?.startsWith('gcal:') && row.target_ref !== 'gcal:new') {
    try {
      const e = await getEvent(env, deps, row.target_ref.slice(5));
      if (!e) res = { ok: false, code: 'target_missing', reason: '대상 일정이 그사이 지워져 실행하지 않았어요.', reissue: false };
      else if (row.target_version && e.etag && e.etag !== row.target_version) res = { ok: false, code: 'target_changed', reason: '승인하기 직전에 대상 일정이 바뀌었어요. 바뀐 내용으로 새 카드를 만들었으니 다시 확인해 주세요.', reissue: true };
    } catch (err) {
      // 대상을 확인할 수 없으면 실행하지 않는다(덮어쓰기 위험). 연결이 끊긴 것이면 기다려도 안 되므로 다시 연결하라고 말한다
      res = { ok: false, code: 'target_missing', reason: err instanceof CalendarNotConnected ? `실행하지 않았어요. ${notConnectedText(err.reason)}` : '대상 일정을 다시 확인하지 못해 실행하지 않았어요. 잠시 뒤 다시 승인해 주세요.', reissue: false };
    }
  }
  if (!res.ok && res.code !== 'target_missing') {
    await run(env.DB, `UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'awaiting_approval'`, now.toISOString(), cardId);
    await run(env.DB, `INSERT INTO task_events (task_id, at, kind, text) VALUES (?,?,?,?)`, cardId, now.toISOString(), 'cancelled', res.reason.slice(0, 300));
  }
  if (!res.ok && res.code === 'target_missing' && res.reason.startsWith('대상 일정이 그사이')) {
    await run(env.DB, `UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'awaiting_approval'`, now.toISOString(), cardId);
  }
  return res;
}

export async function recordCardVerification(env: Env, cardId: string, status: string, detail: string): Promise<void> {
  if (!(await featureOn(env.DB, 'verify'))) return;
  await run(env.DB, `UPDATE tasks SET verify_status = ?, verify_detail = ? WHERE id = ?`, status, detail.slice(0, 200), cardId);
}

/**
 * 대상 일정이 바뀐 카드를 새로 만든다: 같은 변경(새 시각·제목)을 현재 일정 기준으로 다시 보여 준다.
 * 작업 단계에 딸린 카드였다면 단계가 새 카드를 가리키게 바꾼다. 새 카드 id 를 돌려준다(못 만들면 null).
 */
export async function reissueCalendarCard(env: Env, deps: AppDeps, oldCardId: string): Promise<string | null> {
  const row = await first<CardRow & { title: string; risk: string; target: string; reversible: string; due_at: string | null }>(env.DB, `SELECT * FROM tasks WHERE id = ?`, oldCardId);
  if (!row || !row.target_ref?.startsWith('gcal:')) return null;
  const args = JSON.parse(row.plan_json) as Record<string, unknown>;
  const cur = await getEvent(env, deps, row.target_ref.slice(5));
  if (!cur) return null;
  const now = deps.now();
  const next = { ...args, etag: cur.etag, ...(row.tool === 'calendar_delete' ? { title: cur.title } : {}) };
  const fmt = (iso: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
  const before = `지금: “${cur.title}” ${cur.allDay ? '종일' : `${fmt(cur.start)}~${fmt(cur.end).slice(-5)}`}`;
  const after =
    row.tool === 'calendar_delete'
      ? '변경: 삭제'
      : `변경: ${typeof args.start === 'string' && typeof args.end === 'string' ? `${fmt(args.start)}~${fmt(args.end).slice(-5)}` : '시각 그대로'}${typeof args.title === 'string' ? ` · 제목 “${args.title}”` : ''}`;
  const { createTask } = await import('../agent/repo');
  const id = await createTask(env.DB, now, { title: row.title, status: 'awaiting_approval', risk: row.risk as 'A3', tool: row.tool, args: next, what: `[다시 확인] ${before} → ${after}`.slice(0, 300), where: row.target, reversible: row.reversible, dueAt: row.due_at });
  await run(env.DB, `INSERT INTO task_events (task_id, at, kind, text) VALUES (?,?,?,?)`, oldCardId, now.toISOString(), 'replaced', `새 카드 ${id}로 대체(대상 일정 변경)`);
  // 작업 단계 카드였다면 단계를 새 카드로
  const step = await first<{ id: string }>(env.DB, `SELECT id FROM agent_task_steps WHERE approval_task_id = ?`, oldCardId);
  if (step) await run(env.DB, `UPDATE agent_task_steps SET approval_task_id = ?, args_json = ?, args_hash = ? WHERE id = ?`, id, JSON.stringify(next), await argsHash(next), step.id);
  return id;
}
