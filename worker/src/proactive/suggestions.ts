// 선제적 제안(랭 3.0 §5-3~5-5). 후보는 AI 없이 코드로만 계산한다: 있는 데이터(목표·작업·실행 기록·변화·승인 대기)에서만.
// 같은 조건(condition_key)을 거절하면 30일 동안 다시 만들지 않고, 같은 지문(fingerprint)은 한 번만 만든다.
// 사용자 설정(종류별 끄기·하루 최대 수)을 따른다. 제안은 콘솔·작업함에만 보이고 푸시로 보내지 않는다(알림 피로 방지).
import { DEFAULT_PROACTIVE_PREFS, type ProactivePrefsDto, type SuggestionDto, type SuggestionStatus } from '../../../shared/types';
import type { AppDeps, Env } from '../env';
import { all, first, run, type Db } from '../lib/db';
import { getSetting, putSetting } from '../lib/kv';
import { kstDay, newId } from '../lib/time';
import { recordActivity } from '../activity/log';
import { getGoal, linkStepTask } from './goals';
import { goalSchedulePlan, matchTemplate, rulePlan } from '../taskengine/planner';
import { requestKey, startTask } from '../taskengine/control';
import type { AgentTaskDto } from '../../../shared/types';
import { listDates } from '../life/store';

export const PROACTIVE_PREFS_KEY = 'proactive.prefs';
export const PROACTIVE_LAST_KEY = 'proactive.last_run';
export const PROACTIVE_INTERVAL_MS = 6 * 3600_000;
export const DISMISS_SUPPRESS_MS = 30 * 86400_000;
const DAY = 86400_000;

export async function getProactivePrefs(env: Env): Promise<ProactivePrefsDto> {
  const s = await getSetting<Partial<ProactivePrefsDto>>(env.DB, PROACTIVE_PREFS_KEY, {});
  return { ...DEFAULT_PROACTIVE_PREFS, ...s, kinds: { ...DEFAULT_PROACTIVE_PREFS.kinds, ...(s.kinds ?? {}) } };
}
export async function putProactivePrefs(env: Env, now: Date, patch: Partial<ProactivePrefsDto>): Promise<ProactivePrefsDto> {
  const cur = await getProactivePrefs(env);
  const next: ProactivePrefsDto = { ...cur, ...patch, kinds: { ...cur.kinds, ...(patch.kinds ?? {}) }, maxPerDay: Math.max(0, Math.min(10, patch.maxPerDay ?? cur.maxPerDay)) };
  await putSetting(env.DB, PROACTIVE_PREFS_KEY, next, now);
  return next;
}

// ---------------- 후보 계산(순수 함수: 입력 데이터만 본다) ----------------
export interface ProactiveInput {
  now: Date;
  goals: { id: string; title: string; status: string; targetDate: string | null; createdAt: string; lastProgressAt: string | null; total: number; done: number; nextStep: string | null }[];
  tasks: { id: string; title: string; status: string; lastActivityAt: string }[];
  failedRuns: { workflowId: string; name: string; count: number; lastAt: string }[];
  fixedcostChanges: { id: string; title: string; detectedAt: string }[];
  oldApprovals: { id: string; title: string; createdAt: string }[];
  /** 랭 4.0: 2주 안 생일·기념일(사용자가 저장한 것만). 없으면 빈 배열 */
  anniversaries?: { id: string; label: string; personName: string | null; date: string; daysLeft: number }[];
}
export interface Candidate {
  kind: string;
  title: string;
  reason: string;
  source: Record<string, unknown>;
  goalId?: string | null;
  taskId?: string | null;
  action?: { template: string; params: Record<string, unknown> } | null;
  priority: number;
  /** 같은 대상·같은 데이터 상태 */
  conditionKey: string;
  expiresAt: string | null;
}

export function computeCandidates(i: ProactiveInput): Candidate[] {
  const out: Candidate[] = [];
  const now = i.now.getTime();
  const iso = (ms: number) => new Date(ms).toISOString();
  for (const g of i.goals.filter((x) => x.status === 'active')) {
    const last = new Date(g.lastProgressAt ?? g.createdAt).getTime();
    const idleDays = Math.floor((now - last) / DAY);
    // 마감 임박: 7일 안이고 남은 단계가 있음
    if (g.targetDate && g.total > g.done) {
      const left = Math.ceil((new Date(`${g.targetDate}T23:59:59+09:00`).getTime() - now) / DAY);
      if (left >= 0 && left <= 7)
        out.push({
          kind: 'goal_deadline',
          title: `“${g.title}” 마감까지 ${left}일`,
          reason: `목표 날짜 ${g.targetDate}까지 ${left}일 남았고, 단계 ${g.total}개 중 ${g.done}개를 끝냈어요.`,
          source: { goalId: g.id, targetDate: g.targetDate, done: g.done, total: g.total },
          goalId: g.id,
          action: { template: 'goal_schedule', params: { goalId: g.id } },
          priority: 1,
          conditionKey: `goal_deadline:${g.id}:${g.targetDate}:${g.done}`,
          expiresAt: `${g.targetDate}T23:59:59+09:00`,
        });
    }
    // 정체: 7일 넘게 진행 없음
    if (idleDays >= 7 && g.total > g.done)
      out.push({
        kind: 'goal_stalled',
        title: `“${g.title}” ${g.done === 0 ? '아직 시작 전' : `${idleDays}일째 진행 없음`}`,
        reason: `${g.done === 0 ? '등록한 뒤' : '마지막 단계 이후'} ${idleDays}일 동안 끝낸 단계가 없어요. 다음 단계: ${g.nextStep ?? '정하기'}. 이번 주에 2시간 정도 일정을 잡아 볼까요?`,
        source: { goalId: g.id, idleDays, done: g.done, total: g.total },
        goalId: g.id,
        action: { template: 'goal_schedule', params: { goalId: g.id } },
        priority: 2,
        conditionKey: `goal_stalled:${g.id}:${g.lastProgressAt ?? g.createdAt}`,
        expiresAt: iso(now + 7 * DAY),
      });
  }
  // 오래 멈춘 작업(2일)
  for (const t of i.tasks.filter((x) => ['waiting_user', 'pending_approval', 'paused'].includes(x.status))) {
    const days = Math.floor((now - new Date(t.lastActivityAt).getTime()) / DAY);
    if (days >= 2)
      out.push({
        kind: 'task_stuck',
        title: `작업 “${t.title}” ${days}일째 멈춤`,
        reason: `${t.status === 'paused' ? '멈춘' : '확인을 기다리는'} 상태로 ${days}일이 지났어요. 이어서 하거나 취소할까요?`,
        source: { taskId: t.id, status: t.status, days },
        taskId: t.id,
        priority: 2,
        conditionKey: `task_stuck:${t.id}:${t.lastActivityAt}`,
        expiresAt: iso(now + 7 * DAY),
      });
  }
  // 반복 실패 자동화(7일 안 2회 이상)
  for (const f of i.failedRuns.filter((x) => x.count >= 2))
    out.push({
      kind: 'automation_failing',
      title: `${f.name} 자동화 ${f.count}회 실패`,
      reason: `최근 7일 동안 ${f.name} 실행이 ${f.count}번 실패했어요. 상태를 점검하고 해결 방안을 정리해 볼까요?`,
      source: { workflowId: f.workflowId, count: f.count, lastAt: f.lastAt },
      action: { template: 'automation_check', params: { text: `${f.name} 자동화 상태 확인하고 실패 원인과 해결 방안 알려줘` } },
      priority: 1,
      conditionKey: `automation_failing:${f.workflowId}:${f.lastAt}`,
      expiresAt: iso(now + 3 * DAY),
    });
  // 고정비 증가(변화 감지가 만든 이벤트, 확인 안 한 것)
  for (const c of i.fixedcostChanges.slice(0, 1))
    out.push({
      kind: 'fixedcost_up',
      title: '고정비 변화 점검',
      reason: `변화 감지: ${c.title}. 지출을 분석하고 줄일 수 있는 항목을 정리해 볼까요?`,
      source: { changeId: c.id, detectedAt: c.detectedAt },
      action: { template: 'spending_review', params: { text: '고정비 지출 분석하고 줄일 방법 정리해 줘' } },
      priority: 2,
      conditionKey: `fixedcost_up:${c.id}`,
      expiresAt: iso(now + 7 * DAY),
    });
  // 하루 넘게 기다리는 승인 카드
  if (i.oldApprovals.length)
    out.push({
      kind: 'approval_waiting',
      title: `승인 대기 ${i.oldApprovals.length}건`,
      reason: `하루 넘게 결정을 기다리는 카드가 있어요: ${i.oldApprovals
        .slice(0, 3)
        .map((a) => a.title)
        .join(', ')}`,
      source: { taskIds: i.oldApprovals.map((a) => a.id) },
      priority: 3,
      conditionKey: `approval_waiting:${i.oldApprovals.map((a) => a.id).sort().join(',')}`,
      expiresAt: iso(now + DAY),
    });
  // 랭 4.0: 기념일 준비(선물 후보 조사·예산·일정·준비 할 일 제안). 근거는 사용자가 저장한 날짜뿐
  for (const a of (i.anniversaries ?? []).filter((x) => x.daysLeft >= 1 && x.daysLeft <= 14).slice(0, 1)) {
    const who = a.personName ? `${a.personName} ` : '';
    out.push({
      kind: 'anniversary_prep',
      title: `${who}${a.label} ${a.daysLeft}일 전`,
      reason: `저장한 날짜(${a.date})가 ${a.daysLeft}일 남았어요. 선물 후보 링크를 주시면 비교하고, 예산 메모·식당 후보·일정 등록·준비할 일을 만들 수 있어요.`,
      source: { dateId: a.id, date: a.date, daysLeft: a.daysLeft },
      priority: a.daysLeft <= 3 ? 1 : 2,
      conditionKey: `anniversary_prep:${a.id}:${a.date}`,
      expiresAt: `${a.date}T23:59:59+09:00`,
    });
  }
  return out.sort((a, b) => a.priority - b.priority);
}

// ---------------- 데이터 모으기(D1 만) ----------------
export async function gatherInput(env: Env, now: Date): Promise<ProactiveInput> {
  const db = env.DB;
  const goals = await all<{ id: string; title: string; status: string; target_date: string | null; created_at: string; last_progress_at: string | null; total: number; done: number; next_step: string | null }>(
    db,
    `SELECT g.id, g.title, g.status, g.target_date, g.created_at, g.last_progress_at,
            (SELECT COUNT(*) FROM goal_steps s WHERE s.goal_id = g.id AND s.status != 'skipped') AS total,
            (SELECT COUNT(*) FROM goal_steps s WHERE s.goal_id = g.id AND s.status = 'done') AS done,
            (SELECT title FROM goal_steps s WHERE s.goal_id = g.id AND s.status = 'todo' ORDER BY seq LIMIT 1) AS next_step
     FROM goals g WHERE g.status = 'active' LIMIT 30`,
  );
  const tasks = await all<{ id: string; title: string; status: string; last_activity_at: string }>(db, `SELECT id, title, status, last_activity_at FROM agent_tasks WHERE status IN ('waiting_user','pending_approval','paused') LIMIT 30`);
  const since7 = new Date(now.getTime() - 7 * DAY).toISOString();
  const failedRuns = await all<{ workflow_id: string; workflow_name: string; n: number; last_at: string }>(
    db,
    // 마지막 실패 뒤에 성공했으면 해결된 것 — 새 장애로 다시 제안하지 않는다(R60-02)
    `SELECT workflow_id, workflow_name, COUNT(*) AS n, MAX(requested_at) AS last_at FROM workflow_executions f WHERE status IN ('failed','timed_out') AND requested_at >= ? AND NOT EXISTS (SELECT 1 FROM workflow_executions c WHERE c.workflow_id = f.workflow_id AND c.status = 'completed' AND c.requested_at > f.requested_at) GROUP BY workflow_id, workflow_name`,
    since7,
  );
  const fixedcostChanges = await all<{ id: string; title: string; detected_at: string }>(db, `SELECT id, title, detected_at FROM change_events WHERE category = 'fixedcost' AND acknowledged_at IS NULL AND detected_at >= ? ORDER BY detected_at DESC LIMIT 3`, since7);
  const oldApprovals = await all<{ id: string; title: string; created_at: string }>(db, `SELECT id, title, created_at FROM tasks WHERE status = 'awaiting_approval' AND created_at < ? ORDER BY created_at LIMIT 10`, new Date(now.getTime() - DAY).toISOString());
  return {
    now,
    goals: goals.map((g) => ({ id: g.id, title: g.title, status: g.status, targetDate: g.target_date, createdAt: g.created_at, lastProgressAt: g.last_progress_at, total: g.total, done: g.done, nextStep: g.next_step })),
    tasks: tasks.map((t) => ({ id: t.id, title: t.title, status: t.status, lastActivityAt: t.last_activity_at })),
    failedRuns: failedRuns.map((f) => ({ workflowId: f.workflow_id, name: f.workflow_name, count: f.n, lastAt: f.last_at })),
    fixedcostChanges: fixedcostChanges.map((c) => ({ id: c.id, title: c.title, detectedAt: c.detected_at })),
    oldApprovals: oldApprovals.map((a) => ({ id: a.id, title: a.title, createdAt: a.created_at })),
    anniversaries: await listDates(env, now)
      .then((ds) => ds.filter((d) => d.nextDate && d.daysLeft != null && (d.kind === 'birthday' || d.kind === 'anniversary')).map((d) => ({ id: d.id, label: d.label || (d.kind === 'birthday' ? '생일' : '기념일'), personName: d.personName, date: d.nextDate!, daysLeft: d.daysLeft! })))
      .catch(() => []),
  };
}

/** 후보 → 저장. 끈 종류·거절한 조건·이미 있는 지문·하루 최대 수를 거른다. 새로 만든 수를 돌려준다 */
export async function generateSuggestions(env: Env, deps: AppDeps): Promise<number> {
  const now = deps.now();
  const prefs = await getProactivePrefs(env);
  if (!prefs.enabled) return 0;
  // 만료 처리
  await run(env.DB, `UPDATE suggestions SET status = 'expired' WHERE status IN ('new','snoozed') AND expires_at IS NOT NULL AND expires_at < ?`, now.toISOString());
  await run(env.DB, `UPDATE suggestions SET status = 'new' WHERE status = 'snoozed' AND snoozed_until IS NOT NULL AND snoozed_until <= ?`, now.toISOString());
  const today = kstDay(now);
  const madeToday = (await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM suggestions WHERE created_at >= ?`, new Date(new Date(`${today}T00:00:00+09:00`).getTime()).toISOString()))?.n ?? 0;
  let budget = Math.max(0, prefs.maxPerDay - madeToday);
  let made = 0;
  for (const c of computeCandidates(await gatherInput(env, now))) {
    if (budget <= 0) break;
    if (prefs.kinds[c.kind] === false) continue;
    // 거절한 같은 조건은 30일 동안 다시 만들지 않는다
    const dismissed = await first<{ id: string }>(env.DB, `SELECT id FROM suggestions WHERE condition_key = ? AND status = 'dismissed' AND decided_at >= ?`, c.conditionKey, new Date(now.getTime() - DISMISS_SUPPRESS_MS).toISOString());
    if (dismissed) continue;
    // 같은 대상에 아직 열린 제안이 있으면 새로 만들지 않는다(중복 제안 차단)
    const open = await first<{ id: string }>(env.DB, `SELECT id FROM suggestions WHERE kind = ? AND COALESCE(related_goal_id, '') = ? AND COALESCE(related_task_id, '') = ? AND status IN ('new','snoozed')`, c.kind, c.goalId ?? '', c.taskId ?? '');
    if (open) continue;
    const id = newId('sg');
    const r = await run(
      env.DB,
      `INSERT OR IGNORE INTO suggestions (id, kind, title, reason, source_json, related_goal_id, related_task_id, action_json, priority, status, condition_key, fingerprint, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?, 'new', ?,?,?,?)`,
      id,
      c.kind,
      c.title.slice(0, 80),
      c.reason.slice(0, 300),
      JSON.stringify(c.source),
      c.goalId ?? null,
      c.taskId ?? null,
      c.action ? JSON.stringify(c.action) : null,
      c.priority,
      c.conditionKey,
      `${c.conditionKey}`,
      now.toISOString(),
      c.expiresAt,
    );
    if (r.meta.changes) {
      made++;
      budget--;
      await recordActivity(env.DB, now, { kind: 'suggestion_created', actor: 'rang', suggestionId: id, goalId: c.goalId ?? null, taskId: c.taskId ?? null, summary: `제안 “${c.title}” — 근거: ${c.reason}` });
    }
  }
  await putSetting(env.DB, PROACTIVE_LAST_KEY, now.toISOString(), now);
  return made;
}

export async function nextProactiveAt(env: Env): Promise<number> {
  const last = await getSetting<string | null>(env.DB, PROACTIVE_LAST_KEY, null);
  return last ? new Date(last).getTime() + PROACTIVE_INTERVAL_MS : 0;
}

interface Row {
  id: string;
  kind: string;
  title: string;
  reason: string;
  source_json: string;
  related_goal_id: string | null;
  related_task_id: string | null;
  action_json: string | null;
  priority: number;
  status: SuggestionStatus;
  created_at: string;
  expires_at: string | null;
}
const toDto = (r: Row): SuggestionDto => ({
  id: r.id,
  kind: r.kind,
  title: r.title,
  reason: r.reason,
  source: JSON.parse(r.source_json) as Record<string, unknown>,
  relatedGoalId: r.related_goal_id,
  relatedTaskId: r.related_task_id,
  priority: r.priority,
  status: r.status,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  actionable: !!r.action_json,
});

export async function listSuggestions(db: Db, opts: { open?: boolean; limit?: number } = {}): Promise<SuggestionDto[]> {
  const where = opts.open ? `WHERE status = 'new'` : '';
  return (await all<Row>(db, `SELECT * FROM suggestions ${where} ORDER BY CASE status WHEN 'new' THEN 0 ELSE 1 END, priority, created_at DESC LIMIT ?`, Math.min(opts.limit ?? 20, 100))).map(toDto);
}

export class SuggestionError extends Error {}

/** 거절·미루기. 거절은 같은 조건을 30일 동안 다시 만들지 않는다 */
export async function decideSuggestion(env: Env, now: Date, id: string, decision: 'dismissed' | 'snoozed', snoozeHours = 24): Promise<SuggestionDto> {
  const r = await run(env.DB, `UPDATE suggestions SET status = ?, decided_at = ?, snoozed_until = ? WHERE id = ? AND status IN ('new','snoozed')`, decision, now.toISOString(), decision === 'snoozed' ? new Date(now.getTime() + snoozeHours * 3600_000).toISOString() : null, id);
  if (!r.meta.changes) throw new SuggestionError('이미 처리된 제안이에요.');
  const row = (await first<Row>(env.DB, `SELECT * FROM suggestions WHERE id = ?`, id))!;
  await recordActivity(env.DB, now, { kind: decision === 'dismissed' ? 'suggestion_dismissed' : 'suggestion_snoozed', actor: 'user', suggestionId: id, summary: `제안 “${row.title}” ${decision === 'dismissed' ? '거절' : `${snoozeHours}시간 미룸`}` });
  return toDto(row);
}

/**
 * 수락 → 작업으로 전환. 외부 변경(일정 등록 등)은 작업 안에서 다시 승인 카드를 거친다(수락 = 승인 아님).
 * 작업으로 바꿀 수 없는 제안(정보성)은 accepted 로만 남긴다.
 */
export async function acceptSuggestion(env: Env, deps: AppDeps, id: string): Promise<{ suggestion: SuggestionDto; task: AgentTaskDto | null }> {
  const now = deps.now();
  const row = await first<Row>(env.DB, `SELECT * FROM suggestions WHERE id = ?`, id);
  if (!row) throw new SuggestionError('없는 제안이에요.');
  // 먼저 차지한다(두 번 눌러도 작업은 하나)
  const claim = await run(env.DB, `UPDATE suggestions SET status = 'accepted', decided_at = ? WHERE id = ? AND status IN ('new','snoozed')`, now.toISOString(), id);
  if (!claim.meta.changes) throw new SuggestionError('이미 처리된 제안이에요.');
  await recordActivity(env.DB, now, { kind: 'suggestion_accepted', actor: 'user', suggestionId: id, summary: `제안 “${row.title}” 수락` });
  const action = row.action_json ? (JSON.parse(row.action_json) as { template: string; params: Record<string, unknown> }) : null;
  let task: AgentTaskDto | null = null;
  if (action) {
    if (action.template === 'goal_schedule' && row.related_goal_id) {
      const goal = await getGoal(env.DB, row.related_goal_id);
      if (goal) {
        const plan = goalSchedulePlan(goal.nextAction ? `${goal.title} · ${goal.nextAction}` : goal.title, now);
        task = (await startTask(env, deps, { plan, request: row.reason, source: 'suggestion', idempotencyKey: `suggestion:${id}`, goalId: goal.id, interactive: true })).task;
        await linkStepTask(env.DB, goal.id, task.id);
      }
    } else {
      const text = String(action.params.text ?? row.title);
      const t = matchTemplate(text);
      if (t) task = (await startTask(env, deps, { plan: await rulePlan(env, deps, text, t), request: text, source: 'suggestion', idempotencyKey: await requestKey(`suggestion:${id}`, now, 'suggestion'), interactive: true })).task;
    }
  }
  if (task) await run(env.DB, `UPDATE suggestions SET status = 'converted_to_task', related_task_id = ? WHERE id = ?`, task.id, id);
  return { suggestion: toDto((await first<Row>(env.DB, `SELECT * FROM suggestions WHERE id = ?`, id))!), task };
}

/** 90일 지난 끝난 제안 정리 */
export async function pruneSuggestions(db: Db, now: Date): Promise<number> {
  return (await run(db, `DELETE FROM suggestions WHERE status NOT IN ('new','snoozed') AND created_at < ?`, new Date(now.getTime() - 90 * DAY).toISOString())).meta.changes;
}
