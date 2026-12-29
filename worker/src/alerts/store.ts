// R45-04 알림 저장: 같은 원인(cause_key)은 열린 사건 하나로 묶는다(12시간 창). 원문 대신 짧은 근거 줄만 남긴다.
import { audit } from '../lib/kv';
import { ALERT_PRIORITIES, type AlertAction, type AlertDto, type AlertKindPrefDto, type AlertPriority, type AlertSourceRef, type AlertStatus, type Via } from '../../../shared/alerts';
import type { AppDeps, Env } from '../env';
import { all, first, run } from '../lib/db';
import { featureOn } from '../lib/features';
import { fromKst, fmtKst, kstDay, kstParts, newId } from '../lib/time';
import { createTask } from '../agent/repo';
import { APP_ONLY_KINDS, DEFAULT_PRIORITY, higher, IGNORE_DEMOTE_AFTER, INCIDENT_WINDOW_MS, KIND_LABEL } from './policy';

export interface AlertCandidate {
  kind: string;
  causeKey: string;
  title: string;
  detail?: string | null;
  ref?: string | null;
  dueAt?: string | null;
  /** 기본 중요도 대신(예: 치명 장애) — 사용자가 정한 종류별 중요도가 더 우선 */
  priority?: AlertPriority;
  /** 사건 제목(여러 원본이 묶일 때 쓰는 공통 제목) */
  incidentTitle?: string;
  /** 모닝브리핑·HQ 카톡으로 이미 오는 내용이면 앱 안에만 남긴다(D-84) */
  via?: Via;
}

type StoredState = AlertStatus | 'in_progress';
/** 상태가 바뀐 이력(D-67). 0015 적용 전에는 표가 없으므로 조용히 건너뛴다 */
export async function logTransition(env: Env, now: Date, alertId: string, from: StoredState, to: StoredState, actor: 'user' | 'system', note: string | null = null): Promise<void> {
  if (!(await featureOn(env.DB, 'ops').catch(() => false))) return;
  await run(env.DB, `INSERT INTO alert_history (id, alert_id, at, actor, from_state, to_state, note) VALUES (?,?,?,?,?,?,?)`, newId('ah'), alertId, now.toISOString(), actor, from, to, note);
}

interface Row {
  id: string;
  cause_key: string;
  kind: string;
  priority: AlertPriority;
  title: string;
  detail: string | null;
  source_refs: string;
  due_at: string | null;
  status: AlertStatus;
  snooze_until: string | null;
  first_at: string;
  last_at: string;
  occurrences: number;
  delivered_at: string | null;
  delivery_error: string | null;
  ignored_count: number;
  task_id: string | null;
}

/** 사용자가 시각을 정해 둔 종류(그 시각에 보낸다) */
export const EXPLICIT_KINDS = new Set(['reminder', 'routine', 'evening_review']);
const HREF: Record<string, string> = { life_due: '/life', price: '/life', evening_review: '/today', claude: '/tasks', health: '/ops#health', commitment: '/ops#records', decision: '/ops#records' };

export function toAlertDto(r: Row): AlertDto {
  return {
    id: r.id,
    causeKey: r.cause_key,
    kind: r.kind,
    kindLabel: KIND_LABEL[r.kind] ?? r.kind,
    priority: r.priority,
    title: r.title,
    detail: r.detail,
    sources: JSON.parse(r.source_refs) as AlertSourceRef[],
    dueAt: r.due_at,
    status: r.status,
    snoozeUntil: r.snooze_until,
    firstAt: r.first_at,
    lastAt: r.last_at,
    occurrences: r.occurrences,
    deliveredAt: r.delivered_at,
    deliveryError: r.delivery_error,
    ignoredCount: r.ignored_count,
    taskId: r.task_id,
    href: HREF[r.kind] ?? '/today',
  };
}

export async function kindPref(env: Env, kind: string): Promise<{ muted: boolean; priority: AlertPriority | null }> {
  const r = await first<{ muted: number; priority: AlertPriority | null }>(env.DB, `SELECT muted, priority FROM alert_prefs WHERE kind = ?`, kind);
  return { muted: !!r?.muted, priority: r?.priority ?? null };
}

/** 사건 설명: 원본마다 한 줄(시각 포함). 오래된 수치는 원본 detail 이 이미 “마지막 수집 …”으로 적는다 */
function describe(sources: AlertSourceRef[]): string {
  return sources
    .slice(-6)
    .map((s) => `${KIND_LABEL[s.kind] ?? s.kind} · ${fmtKst(new Date(s.at))} · ${s.title}${s.detail ? ` — ${s.detail}` : ''}`)
    .join('\n');
}

export interface Raised {
  id: string;
  created: boolean;
  /** 다시 보낼 필요가 있는지(새 사건이거나 중요도가 올라감) */
  needsDelivery: boolean;
}

export async function raiseAlert(env: Env, now: Date, c: AlertCandidate): Promise<Raised> {
  const pref = await kindPref(env, c.kind);
  const pri: AlertPriority = pref.priority ?? c.priority ?? DEFAULT_PRIORITY[c.kind] ?? 'P2';
  const src: AlertSourceRef = { kind: c.kind, ref: c.ref ?? null, title: c.title.slice(0, 120), detail: c.detail?.slice(0, 200) ?? null, at: now.toISOString(), ...(c.via ? { via: c.via } : {}) };
  const cur = await first<Row>(env.DB, `SELECT * FROM alert_items WHERE cause_key = ? AND status IN ('open','snoozed')`, c.causeKey);
  if (cur && now.getTime() - new Date(cur.last_at).getTime() > INCIDENT_WINDOW_MS) {
    // 오래 떨어진 같은 원인은 다른 사건: 앞 사건을 닫는다
    await run(env.DB, `UPDATE alert_items SET status = 'resolved' WHERE id = ?`, cur.id);
    await logTransition(env, now, cur.id, cur.status, 'resolved', 'system', '오래 떨어진 같은 원인');
  } else if (cur) {
    const sources = JSON.parse(cur.source_refs) as AlertSourceRef[];
    const same = sources.findIndex((s) => s.kind === src.kind && s.ref === src.ref && s.title === src.title);
    if (same >= 0) sources[same] = src;
    else sources.push(src);
    // 앱 안 전용 종류(D-67)는 기존 알림의 중요도와 다시 보낼지를 바꾸지 않는다. 반대로 기존 종류가 앱 안 전용 카드에 붙으면 보통 알림이 된다
    const appOnly = APP_ONLY_KINDS.has(c.kind);
    const curAppOnly = APP_ONLY_KINDS.has(cur.kind);
    const takeover = curAppOnly && !appOnly;
    const merged = appOnly && !curAppOnly ? cur.priority : takeover ? pri : higher(cur.priority, pri);
    const escalated = takeover || merged !== cur.priority;
    // 다른 카톡으로 이미 온 소식이 붙어 중요도가 올랐다고 다시 보내지 않는다
    const resend = escalated && !c.via;
    // 보냈는데 아무 조치 없이 같은 원인이 또 왔다 = 무시(발송 실패와 구분: delivery_error 가 있으면 세지 않는다)
    const ignored = !appOnly && cur.delivered_at && !cur.delivery_error && same >= 0 ? cur.ignored_count + 1 : cur.ignored_count;
    const final: AlertPriority = !escalated && ignored >= IGNORE_DEMOTE_AFTER && (merged === 'P2' || merged === 'P1') && !pref.priority ? 'P3' : merged;
    const multi = new Set(sources.map((s) => s.kind)).size > 1;
    const title = multi && c.incidentTitle ? c.incidentTitle : cur.title;
    await run(
      env.DB,
      `UPDATE alert_items SET kind = ?, priority = ?, title = ?, detail = ?, source_refs = ?, last_at = ?, occurrences = occurrences + 1, ignored_count = ?, due_at = COALESCE(?, due_at), delivered_at = CASE WHEN ? THEN NULL ELSE delivered_at END WHERE id = ?`,
      takeover ? c.kind : cur.kind,
      final,
      title,
      multi ? describe(sources) : (src.detail ?? cur.detail),
      JSON.stringify(sources.slice(-12)),
      now.toISOString(),
      ignored,
      c.dueAt ?? null,
      resend ? 1 : 0,
      cur.id,
    );
    // 새 근거가 왔으므로 인박스에서 다시 읽지 않은 것으로 둔다(D-67)
    if (await featureOn(env.DB, 'ops').catch(() => false)) await run(env.DB, `UPDATE alert_items SET read_at = NULL WHERE id = ?`, cur.id);
    return { id: cur.id, created: false, needsDelivery: resend };
  }
  const id = newId('alr');
  await run(
    env.DB,
    `INSERT INTO alert_items (id, cause_key, kind, priority, title, detail, source_refs, due_at, status, first_at, last_at) VALUES (?,?,?,?,?,?,?,?, 'open', ?, ?)`,
    id,
    c.causeKey,
    c.kind,
    pri,
    c.title.slice(0, 160),
    c.detail?.slice(0, 400) ?? null,
    JSON.stringify([src]),
    c.dueAt ?? null,
    now.toISOString(),
    now.toISOString(),
  );
  return { id, created: true, needsDelivery: !c.via };
}

/** 원인 ID 에 날짜가 있는 알림이 더는 볼 필요가 없어졌는가. 결제는 그날이 지나면, 저녁 정리와 시장 변동은 다음 날까지 보여 주고 닫는다.
 * seenAt: 마지막으로 생기거나 보낸 시각. 미뤘다가 다시 뜬 것, 사용자가 되살린 것은 그날부터 다시 센다 */
export function staleByDate(causeKey: string, seenAt: string, now: Date): boolean {
  const seen = kstDay(new Date(seenAt));
  const due = /^chg:fixedcost:due:(\d{4}-\d{2}-\d{2}):/.exec(causeKey)?.[1];
  if (due) return due < kstDay(now) && seen < kstDay(now);
  const day = /^(?:evening|chg:market:[^:]+):(\d{4}-\d{2}-\d{2})$/.exec(causeKey)?.[1];
  const yesterday = kstDay(new Date(now.getTime() - 86400_000));
  return !!day && day < yesterday && seen < yesterday;
}

/** 날짜가 지난 알림을 닫는다. 사용자가 미뤘거나(snoozed) 진행 중으로 둔 것은 건드리지 않는다 */
export async function closeStaleAlerts(env: Env, now: Date): Promise<number> {
  const mine = (await featureOn(env.DB, 'ops').catch(() => false)) ? ' AND started_at IS NULL' : '';
  const rows = await all<{ id: string; cause_key: string; last_at: string; delivered_at: string | null }>(env.DB, `SELECT id, cause_key, last_at, delivered_at FROM alert_items WHERE status = 'open'${mine} AND (cause_key LIKE 'evening:%' OR cause_key LIKE 'chg:fixedcost:due:%' OR cause_key LIKE 'chg:market:%')`);
  let closed = 0;
  for (const r of rows) {
    if (!staleByDate(r.cause_key, r.delivered_at && r.delivered_at > r.last_at ? r.delivered_at : r.last_at, now)) continue;
    await run(env.DB, `UPDATE alert_items SET status = 'resolved', last_at = ? WHERE id = ?`, now.toISOString(), r.id);
    await logTransition(env, now, r.id, 'open', 'resolved', 'system', '날짜가 지남');
    closed++;
  }
  return closed;
}

/** 원인이 해결됐다(복구·성공): 열린 사건을 닫는다 */
export async function resolveCause(env: Env, now: Date, causeKey: string): Promise<number> {
  const cur = await first<{ id: string; status: AlertStatus }>(env.DB, `SELECT id, status FROM alert_items WHERE cause_key = ? AND status IN ('open','snoozed')`, causeKey);
  if (!cur) return 0;
  const r = await run(env.DB, `UPDATE alert_items SET status = 'resolved', last_at = ? WHERE id = ? AND status IN ('open','snoozed')`, now.toISOString(), cur.id);
  if (r.meta.changes) await logTransition(env, now, cur.id, cur.status, 'resolved', 'system', '원인이 해결됨');
  return r.meta.changes;
}

export async function getAlert(env: Env, id: string): Promise<AlertDto | null> {
  const r = await first<Row>(env.DB, `SELECT * FROM alert_items WHERE id = ?`, id);
  return r ? toAlertDto(r) : null;
}
export async function getAlertRow(env: Env, id: string): Promise<Row | null> {
  return first<Row>(env.DB, `SELECT * FROM alert_items WHERE id = ?`, id);
}

export async function listAlerts(env: Env, opts: { all?: boolean; limit?: number } = {}): Promise<AlertDto[]> {
  const rows = await all<Row>(
    env.DB,
    opts.all ? `SELECT * FROM alert_items ORDER BY last_at DESC LIMIT ?` : `SELECT * FROM alert_items WHERE status IN ('open','snoozed') AND priority != 'P4' ORDER BY priority, last_at DESC LIMIT ?`,
    opts.limit ?? 100,
  );
  return rows.map(toAlertDto);
}

/** 내일 아침(조용한 시간이 끝나는 시각, 기본 9시) */
export function tomorrowMorning(now: Date, hour = 9): Date {
  const k = kstParts(now);
  return fromKst(k.y, k.m, k.d + 1, hour, 0);
}

export class AlertActionError extends Error {}

export async function actOnAlert(env: Env, deps: AppDeps, id: string, action: AlertAction, opts: { priority?: AlertPriority } = {}): Promise<AlertDto> {
  const now = deps.now();
  const r = await getAlertRow(env, id);
  if (!r) throw new AlertActionError('알림을 찾지 못했어요.');
  const closed = r.status === 'resolved' || r.status === 'dismissed' || r.status === 'handled';
  if (closed && action !== 'priority' && action !== 'mute_kind') throw new AlertActionError('이미 닫힌 알림이에요.');
  const iso = now.toISOString();
  switch (action) {
    case 'snooze30':
    case 'tomorrow': {
      const until = action === 'snooze30' ? new Date(now.getTime() + 30 * 60_000) : tomorrowMorning(now);
      await run(env.DB, `UPDATE alert_items SET status = 'snoozed', snooze_until = ?, delivered_at = NULL WHERE id = ?`, until.toISOString(), id);
      // R60-02: 실제로 누른 미루기만 반복 문제에 센다
      await audit(env.DB, now, 'alert.snooze', r.kind, action);
      break;
    }
    case 'ignore':
      await run(env.DB, `UPDATE alert_items SET status = 'dismissed', last_at = ? WHERE id = ?`, iso, id);
      break;
    case 'handled':
      await run(env.DB, `UPDATE alert_items SET status = 'handled', last_at = ? WHERE id = ?`, iso, id);
      break;
    case 'mute_kind':
      await run(env.DB, `INSERT INTO alert_prefs (kind, muted, updated_at) VALUES (?, 1, ?) ON CONFLICT(kind) DO UPDATE SET muted = 1, updated_at = excluded.updated_at`, r.kind, iso);
      if (!closed) await run(env.DB, `UPDATE alert_items SET status = 'dismissed', last_at = ? WHERE id = ?`, iso, id);
      break;
    case 'priority': {
      const p = opts.priority;
      if (!p || !ALERT_PRIORITIES.includes(p)) throw new AlertActionError('중요도를 골라 주세요(P0~P4).');
      await run(env.DB, `INSERT INTO alert_prefs (kind, muted, priority, updated_at) VALUES (?, 0, ?, ?) ON CONFLICT(kind) DO UPDATE SET priority = excluded.priority, updated_at = excluded.updated_at`, r.kind, p, iso);
      if (!closed) await run(env.DB, `UPDATE alert_items SET priority = ? WHERE id = ?`, p, id);
      break;
    }
    case 'to_task': {
      // 알림을 작업함의 할 일로: 마감(없으면 내일 아침)에 다시 알려 준다. 내부 작업(A1)
      const due = r.due_at && new Date(r.due_at) > now ? new Date(r.due_at) : tomorrowMorning(now);
      const taskId = await createTask(env.DB, now, { title: `할 일: ${r.title}`.slice(0, 120), status: 'planned', risk: 'A1', tool: 'reminder', args: { message: r.title.slice(0, 200), alertId: r.id }, what: `${fmtKst(due)}에 다시 알림`, where: '나에게(웹 푸시·카톡)', reversible: '작업함에서 취소 가능', dueAt: due.toISOString() });
      await run(env.DB, `UPDATE alert_items SET status = 'handled', task_id = ?, last_at = ? WHERE id = ?`, taskId, iso, id);
      break;
    }
  }
  const after = (await getAlert(env, id))!;
  if (after.status !== r.status) await logTransition(env, now, id, r.status, after.status, 'user');
  return after;
}

export async function listKindPrefs(env: Env): Promise<AlertKindPrefDto[]> {
  const rows = await all<{ kind: string; muted: number; priority: AlertPriority | null }>(env.DB, `SELECT kind, muted, priority FROM alert_prefs`);
  const by = new Map(rows.map((r) => [r.kind, r]));
  return Object.keys(DEFAULT_PRIORITY).map((kind) => ({ kind, label: KIND_LABEL[kind] ?? kind, muted: !!by.get(kind)?.muted, priority: by.get(kind)?.priority ?? null, defaultPriority: DEFAULT_PRIORITY[kind]! }));
}

export async function setKindPref(env: Env, now: Date, kind: string, p: { muted?: boolean; priority?: AlertPriority | null }): Promise<void> {
  const cur = await kindPref(env, kind);
  await run(
    env.DB,
    `INSERT INTO alert_prefs (kind, muted, priority, updated_at) VALUES (?,?,?,?) ON CONFLICT(kind) DO UPDATE SET muted = excluded.muted, priority = excluded.priority, updated_at = excluded.updated_at`,
    kind,
    (p.muted ?? cur.muted) ? 1 : 0,
    p.priority === undefined ? cur.priority : p.priority,
    now.toISOString(),
  );
}

export async function pruneAlertItems(env: Env, now: Date): Promise<void> {
  await run(env.DB, `DELETE FROM alert_items WHERE status IN ('resolved','dismissed','handled') AND last_at < ?`, new Date(now.getTime() - 90 * 86400_000).toISOString());
  if (await featureOn(env.DB, 'ops').catch(() => false)) await run(env.DB, `DELETE FROM alert_history WHERE alert_id NOT IN (SELECT id FROM alert_items)`);
}
