// R60-02 목표 추적: 장기 목표 → 마일스톤(goal_steps) → 작업(agent_tasks) → 검증 결과.
// - 진척은 근거 있는 완료만: 연결된 작업이 실제로 끝났거나 사용자가 근거를 적은 단계.
// - 남은 소요와 마감 전 빈 시간을 비교한다. 모르는 값은 추측하지 않고 필요한 입력만 묻는다.
// - 다음 주 계획은 제안일 뿐. 수락하면 작업 하나를 만들고, 캘린더 쓰기는 그 안에서 승인 카드(A3)를 거친다.
import { durKo } from '../../../shared/goaltrack';
import type { BottleneckDto, CapacityDto, GoalNeedDto, GoalPlanDto, GoalReviewDto, GoalTrackDto, PlanBlockDto, TrackStepDto } from '../../../shared/goaltrack';
import type { AgentTaskDto, GoalDto } from '../../../shared/types';
import { TASK_OUTCOME_LABEL } from '../../../shared/types';
import { memoryRejectReason } from '../agent/repo';
import { calendarStatus, listEvents, notConnectedText, type CalEvent } from '../connectors/gcal';
import type { AppDeps, Env } from '../env';
import { all, first, run } from '../lib/db';
import { fromKst, hmKst, kstDay, kstParts } from '../lib/time';
import { diffDays, todayKst } from '../life/dates';
import { freeSlots, slotsAtLeast, type Slot } from '../plan/slots';
import { getGoal, listGoals, onTaskCompleted } from '../proactive/goals';
import { getBuffers, propose, type BufferPrefs } from '../replan/engine';
import { startTask } from '../taskengine/control';

export class GoalTrackError extends Error {}

const DAY = 86400_000;
const MIN = 60_000;
/** 마감이 멀어도 이만큼만 일정을 읽는다 */
const HORIZON_DAYS = 60;
const MIN_SLOT = 30;
const MAX_BLOCK = 120;
const MAX_BLOCKS = 6;
const kst0 = (day: string) => new Date(`${day}T00:00:00+09:00`);
const minutes = (s: Slot) => (s.end.getTime() - s.start.getTime()) / MIN;

interface MetaRow {
  step_id: string;
  estimate_min: number | null;
  due_date: string | null;
  evidence: string | null;
}
interface TaskRow {
  id: string;
  title: string;
  status: string;
  outcome: keyof typeof TASK_OUTCOME_LABEL | null;
  goal_id: string | null;
  task_type: string;
  last_activity_at: string;
}
const TASK_STATUS_KO: Record<string, string> = { completed: '끝남', failed: '실패', cancelled: '취소', expired: '만료', pending_approval: '승인 대기', waiting_user: '확인 대기', paused: '멈춤', queued: '대기', running: '실행 중' };

// ---------------- 단계 정보 저장 ----------------
export async function setStepMeta(env: Env, now: Date, goalId: string, stepId: string, p: { estimateMin?: number | null; dueDate?: string | null; evidence?: string | null; taskId?: string | null }): Promise<boolean> {
  const s = await first<{ id: string; task_id: string | null }>(env.DB, `SELECT id, task_id FROM goal_steps WHERE id = ? AND goal_id = ?`, stepId, goalId);
  if (!s) return false;
  if (p.evidence) {
    const reject = memoryRejectReason(p.evidence);
    if (reject) throw new GoalTrackError(reject.replace('기억하지', '저장하지'));
  }
  const link = p.taskId ? await first<{ status: string }>(env.DB, `SELECT status FROM agent_tasks WHERE id = ?`, p.taskId) : null;
  if (p.taskId && !link) throw new GoalTrackError('없는 작업이에요.');
  const cur = await first<MetaRow>(env.DB, `SELECT * FROM goal_step_meta WHERE step_id = ?`, stepId);
  await run(
    env.DB,
    `INSERT INTO goal_step_meta (step_id, estimate_min, due_date, evidence, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(step_id) DO UPDATE SET estimate_min = excluded.estimate_min, due_date = excluded.due_date, evidence = excluded.evidence, updated_at = excluded.updated_at`,
    stepId,
    p.estimateMin === undefined ? (cur?.estimate_min ?? null) : p.estimateMin,
    p.dueDate === undefined ? (cur?.due_date ?? null) : p.dueDate,
    p.evidence === undefined ? (cur?.evidence ?? null) : p.evidence?.trim() || null,
    now.toISOString(),
  );
  if (p.taskId !== undefined && p.taskId !== s.task_id) {
    await run(env.DB, `UPDATE goal_steps SET task_id = ? WHERE id = ?`, p.taskId, stepId);
    // 이미 끝난 작업을 연결했으면 같은 규칙(실제로 끝난 것만)으로 단계에 반영
    if (p.taskId && link!.status === 'completed') await onTaskCompleted(env, now, p.taskId);
  }
  return true;
}

// ---------------- 추적 ----------------
function stepDto(s: GoalDto['steps'][number], m: MetaRow | undefined, t: TaskRow | undefined, today: string): TrackStepDto {
  const result = t ? (t.outcome ? (TASK_OUTCOME_LABEL[t.outcome] ?? t.outcome) : (TASK_STATUS_KO[t.status] ?? t.status)) : null;
  const evidence = m?.evidence ?? null;
  // 작업으로 끝난 단계는 완료 시점에 실제 완료만 반영했다(작업 기록은 180일 뒤 지워질 수 있음)
  const backed = s.status === 'done' && (s.doneBy === 'task' || !!evidence);
  return {
    id: s.id,
    seq: s.seq,
    title: s.title,
    status: s.status,
    backed,
    proof: backed ? (evidence ?? (t ? `작업 “${t.title}” ${result}` : '연결된 작업 완료')) : null,
    estimateMin: m?.estimate_min ?? null,
    dueDate: m?.due_date ?? null,
    evidence,
    taskId: s.taskId,
    task: t ? { title: t.title, status: t.status, result: result! } : null,
    overdueDays: s.status === 'todo' && m?.due_date && m.due_date < today ? diffDays(m.due_date, today) : 0,
  };
}

function bottlenecksOf(g: GoalDto, steps: TrackStepDto[], tasks: TaskRow[], lastProgress: string, now: Date): BottleneckDto[] {
  const out: BottleneckDto[] = [];
  const monthStart = kst0(`${todayKst(now).slice(0, 7)}-01`).toISOString();
  const day = (t: TaskRow) => kstDay(new Date(t.last_activity_at));
  const late = steps.filter((s) => s.overdueDays > 0);
  if (late.length) out.push({ kind: 'overdue', text: `기한이 지난 단계 ${late.length}개: ${late.slice(0, 3).map((s) => `${s.title}(${s.overdueDays}일)`).join(', ')}`, evidence: late.slice(0, 3).map((s) => `${s.title} 기한 ${s.dueDate}`).join(' · '), href: '/tasks#goaltrack' });
  const mine = tasks.filter((t) => t.goal_id === g.id || steps.some((s) => s.taskId === t.id));
  for (const t of mine.filter((x) => ['pending_approval', 'waiting_user', 'paused'].includes(x.status)).slice(0, 2)) {
    const d = Math.floor((now.getTime() - new Date(t.last_activity_at).getTime()) / DAY);
    if (d >= 1) out.push({ kind: 'waiting', text: `작업 “${t.title}” ${d}일째 ${TASK_STATUS_KO[t.status]}`, evidence: `마지막 움직임 ${day(t)}`, href: '/tasks' });
  }
  // 같은 종류 작업이 그 뒤에 끝났으면 해결된 실패
  const failed = mine.filter((x) => x.status === 'failed' && !mine.some((y) => y.task_type === x.task_type && y.status === 'completed' && y.last_activity_at > x.last_activity_at));
  if (failed.length) out.push({ kind: 'failed', text: `실패한 채 남은 작업 ${failed.length}개: ${failed.slice(0, 2).map((t) => t.title).join(', ')}`, evidence: failed.slice(0, 2).map((t) => `${t.title} ${day(t)}`).join(' · '), href: '/tasks' });
  const declined = mine.filter((x) => x.last_activity_at >= monthStart && (x.status === 'cancelled' || x.outcome === 'rejected'));
  if (declined.length) out.push({ kind: 'declined', text: `이번 달에 취소하거나 거절한 작업 ${declined.length}개`, evidence: declined.slice(0, 3).map((t) => `${t.title} ${day(t)}`).join(' · '), href: '/tasks' });
  const idle = Math.floor((now.getTime() - new Date(lastProgress).getTime()) / DAY);
  if (idle >= 7 && steps.some((s) => s.status === 'todo')) out.push({ kind: 'idle', text: `${idle}일 동안 끝낸 단계가 없어요`, evidence: `마지막 진행 ${kstDay(new Date(lastProgress))}`, href: '/tasks#goaltrack' });
  return out;
}

/** 다음 주 월요일 0시 ~ 그다음 월요일 0시(KST) */
export function nextWeek(now: Date): { from: Date; to: Date } {
  const p = kstParts(now);
  const from = fromKst(p.y, p.m, p.d + ((8 - p.dow) % 7 || 7), 0);
  return { from, to: new Date(from.getTime() + 7 * DAY) };
}

const busyOf = (evs: CalEvent[], b: BufferPrefs) => evs.map((e) => ({ start: e.start, end: e.end, allDay: e.allDay, beforeMin: b.beforeMin, afterMin: b.afterMin }));
const usable = (xs: Slot[]) => Math.floor(slotsAtLeast(xs, MIN_SLOT).reduce((a, s) => a + minutes(s), 0));

function capacityOf(g: GoalTrackDto, goals: GoalTrackDto[], evs: CalEvent[], buf: BufferPrefs, now: Date): CapacityDto | null {
  if (!g.targetDate || !g.remainingMin) return null;
  const limit = kstDay(new Date(now.getTime() + HORIZON_DAYS * DAY));
  const until = g.targetDate < limit ? g.targetDate : limit;
  const end = new Date(kst0(until).getTime() + DAY);
  const freeMin = end > now ? usable(freeSlots(busyOf(evs, buf), now, end)) : 0;
  const needMin = goals.filter((x) => x.targetDate && x.targetDate <= g.targetDate!).reduce((a, x) => a + x.remainingMin, 0);
  return { until, partial: g.targetDate > limit, freeMin, needMin, enough: freeMin >= needMin };
}

/** 다음 주 배정: 마감 빠른 목표부터, 목표마다 하루 한 덩어리(최대 2시간). 겹치지 않는 빈 시간만 */
export function planWeek(goals: GoalTrackDto[], evs: CalEvent[], buf: BufferPrefs, now: Date): GoalPlanDto {
  const { from, to } = nextWeek(now);
  const busy = busyOf(evs, buf);
  const blocks: PlanBlockDto[] = [];
  const taken = () => [...busy, ...blocks.map((b) => ({ start: b.start, end: b.end }))];
  const diff: GoalPlanDto['diff'] = [];
  const freeBeforeMin = usable(freeSlots(busy, from, to));
  for (const g of goals) {
    const left = g.steps.filter((s) => s.status === 'todo' && s.estimateMin).map((s) => ({ s, min: s.estimateMin! }));
    if (!left.length) continue;
    // 마감까지 남은 주로 나눠 30분 단위로 올림. 마감이 지났거나 한 주 남았으면 남은 전부, 마감이 없으면 4주로 나눔
    const weeks = g.targetDate ? Math.max(1, Math.ceil((kst0(g.targetDate).getTime() + DAY - from.getTime()) / (7 * DAY))) : 4;
    let want = Math.min(g.remainingMin, Math.ceil(g.remainingMin / weeks / 30) * 30);
    let planned = 0;
    for (let d = 0; d < 7 && want > 0 && blocks.length < MAX_BLOCKS; d++) {
      const cur = left.find((x) => x.min > 0);
      if (!cur) break;
      const need = Math.min(MAX_BLOCK, want, cur.min);
      const len = Math.max(MIN_SLOT, need);
      const day = new Date(from.getTime() + d * DAY);
      const slot = slotsAtLeast(freeSlots(taken(), day, new Date(day.getTime() + DAY)), len)[0];
      if (!slot) continue;
      blocks.push({ goalId: g.id, goalTitle: g.title, stepId: cur.s.id, stepTitle: cur.s.title, start: slot.start.toISOString(), end: new Date(slot.start.getTime() + len * MIN).toISOString() });
      cur.min -= need;
      want -= need;
      planned += need;
    }
    diff.push({ goalId: g.id, title: g.title, remainingMin: g.remainingMin, plannedMin: planned, leftMin: g.remainingMin - planned });
  }
  return { from: kstDay(from), to: kstDay(new Date(to.getTime() - DAY)), blocks, diff, freeBeforeMin, freeAfterMin: usable(freeSlots(taken(), from, to)) };
}

export async function reviewGoals(env: Env, deps: AppDeps, opts: { fresh?: boolean } = {}): Promise<GoalReviewDto> {
  const now = deps.now();
  const today = todayKst(now);
  const list = await listGoals(env.DB, { statuses: ['active'] });
  const meta = new Map((await all<MetaRow>(env.DB, `SELECT m.* FROM goal_step_meta m JOIN goal_steps s ON s.id = m.step_id JOIN goals g ON g.id = s.goal_id WHERE g.status = 'active'`)).map((m) => [m.step_id, m]));
  const last = new Map((await all<{ id: string; at: string }>(env.DB, `SELECT id, COALESCE(last_progress_at, created_at) AS at FROM goals WHERE status = 'active'`)).map((r) => [r.id, r.at]));
  const tasks = await all<TaskRow>(env.DB, `SELECT id, title, status, outcome, goal_id, task_type, last_activity_at FROM agent_tasks WHERE goal_id IS NOT NULL OR id IN (SELECT task_id FROM goal_steps WHERE task_id IS NOT NULL) ORDER BY last_activity_at DESC LIMIT 200`);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const needs: GoalNeedDto[] = [];
  const goals = list
    .map((g): GoalTrackDto => {
      const steps = g.steps.map((s) => stepDto(s, meta.get(s.id), s.taskId ? byId.get(s.taskId) : undefined, today));
      const counted = steps.filter((s) => s.status !== 'skipped');
      const done = counted.filter((s) => s.backed).length;
      const todo = steps.filter((s) => s.status === 'todo');
      const unknown = todo.filter((s) => !s.estimateMin);
      if (!counted.length) needs.push({ goalId: g.id, stepId: null, title: g.title, need: 'steps', ask: `“${g.title}” 목표를 어떤 단계로 나눌까요?` });
      // 한꺼번에 다 묻지 않는다: 다음에 할 단계의 소요부터
      if (unknown[0]) needs.push({ goalId: g.id, stepId: unknown[0].id, title: g.title, need: 'estimate', ask: `“${unknown[0].title}” 단계는 얼마나 걸릴까요?` });
      if (!g.targetDate && counted.length) needs.push({ goalId: g.id, stepId: null, title: g.title, need: 'target', ask: `“${g.title}” 목표는 언제까지 할까요?` });
      return {
        id: g.id,
        title: g.title,
        targetDate: g.targetDate,
        verified: counted.length ? { done, total: counted.length, percent: Math.round((done / counted.length) * 100) } : null,
        claimed: counted.filter((s) => s.status === 'done' && !s.backed).length,
        remainingMin: todo.reduce((a, s) => a + (s.estimateMin ?? 0), 0),
        unknownEstimates: unknown.length,
        capacity: null,
        bottlenecks: bottlenecksOf(g, steps, tasks, last.get(g.id) ?? g.createdAt, now),
        steps,
      };
    })
    .sort((a, b) => (a.targetDate ?? '9999').localeCompare(b.targetDate ?? '9999'));

  let plan: GoalPlanDto | null = null;
  let calendarNote: string | null = null;
  if (goals.some((g) => g.remainingMin > 0)) {
    const st = await calendarStatus(env);
    if (!st.connected) calendarNote = `${notConnectedText(st.needsReauth ? 'reauth' : st.configured ? 'not_connected' : 'not_configured')} 그래서 마감 전 빈 시간과 다음 주 계획은 확인할 수 없어요.`;
    else {
      try {
        const week = nextWeek(now);
        const far = goals.reduce((a, g) => (g.targetDate && g.remainingMin && g.targetDate > a ? g.targetDate : a), kstDay(week.to));
        const end = Math.min(now.getTime() + (HORIZON_DAYS + 1) * DAY, kst0(far).getTime() + DAY);
        const evs = await listEvents(env, deps, now, new Date(end), { fresh: opts.fresh });
        const buf = await getBuffers(env);
        for (const g of goals) {
          g.capacity = capacityOf(g, goals, evs, buf, now);
          if (g.capacity && !g.capacity.enough) g.bottlenecks.push({ kind: 'capacity', text: `${g.capacity.until}까지 비는 시간이 ${durKo(g.capacity.freeMin)}뿐인데 ${durKo(g.capacity.needMin)}이 필요해요`, evidence: '캘린더 09~21시의 30분 이상 빈 구간, 마감이 같거나 이른 목표까지 합친 필요 시간', href: '/today' });
        }
        plan = planWeek(goals, evs, buf, now);
      } catch (e) {
        calendarNote = `캘린더를 읽지 못해(${(e as Error).message.slice(0, 60)}) 빈 시간과 다음 주 계획은 확인할 수 없어요.`;
      }
    }
  }
  const recent = await all<{ id: string; title: string; status: string }>(env.DB, `SELECT id, title, status FROM agent_tasks ORDER BY last_activity_at DESC LIMIT 20`);
  const linked = tasks.filter((t) => goals.some((g) => g.steps.some((s) => s.taskId === t.id)) && !recent.some((r) => r.id === t.id));
  return { today, goals, needs: needs.slice(0, 6), plan, calendarNote, taskOptions: [...recent, ...linked].map((t) => ({ id: t.id, title: t.title, status: TASK_STATUS_KO[t.status] ?? t.status })) };
}

/** 제안한 덩어리 하나 수락 → 작업 하나. 일정은 그 작업의 승인 카드(A3)를 승인해야 만들어지고, 단계 완료로 치지 않는다 */
export async function acceptBlock(env: Env, deps: AppDeps, b: { goalId: string; stepId: string; start: string; end: string }): Promise<{ task: AgentTaskDto; created: boolean }> {
  const now = deps.now();
  const g = await getGoal(env.DB, b.goalId);
  const s = g?.steps.find((x) => x.id === b.stepId);
  if (!g || !s) throw new GoalTrackError('목표나 단계가 없어졌어요. 계획을 다시 확인해 주세요.');
  if (g.status !== 'active' || s.status !== 'todo') throw new GoalTrackError('이미 끝났거나 멈춘 단계예요. 계획을 다시 확인해 주세요.');
  const start = new Date(b.start);
  const len = (new Date(b.end).getTime() - start.getTime()) / MIN;
  if (!(len >= MIN_SLOT && len <= MAX_BLOCK)) throw new GoalTrackError('한 번에 30분~2시간만 잡을 수 있어요.');
  if (start <= now || start.getTime() > now.getTime() + 15 * DAY) throw new GoalTrackError('지난 시각이거나 너무 먼 날이에요. 계획을 다시 확인해 주세요.');
  // 진행 중이면 같은 작업, 거절·취소·실패한 뒤 다시 수락하면 새 작업
  const base = `goalplan:${b.stepId}:${start.toISOString()}`;
  const prev = await all<{ status: string; outcome: string | null }>(env.DB, `SELECT status, outcome FROM agent_tasks WHERE substr(idempotency_key, 1, ?) = ?`, base.length, base);
  const live = prev.filter((t) => !['failed', 'cancelled', 'expired'].includes(t.status) && t.outcome !== 'rejected' && t.outcome !== 'failed').length;
  const title = `${g.title} · ${s.title}`.slice(0, 60);
  let proposalId = 'none';
  if (!live) {
    const buf = await getBuffers(env);
    const p = await propose(env, deps, { title, windowStart: b.start, windowEnd: b.end, durationMin: len, splittable: false, bufferBeforeMin: buf.beforeMin, bufferAfterMin: buf.afterMin, deadline: null }, { fresh: true });
    if (!p.candidates.length) throw new GoalTrackError('그사이 그 시간에 일정이 생겼어요. 계획을 다시 확인해 주세요.');
    proposalId = p.id;
  }
  return startTask(env, deps, {
    plan: { title: `${title} 시간 잡기`, taskType: 'goal_schedule', steps: [{ title: `${title} ${durKo(len)} 일정 등록`, tool: 'schedule_apply', args: { proposalId, no: 1 } }] },
    request: `목표 “${g.title}” 다음 주 계획 수락`,
    source: 'goal',
    idempotencyKey: `${base}#${prev.length - live}`,
    goalId: g.id,
    interactive: true,
  });
}

export function reviewText(r: GoalReviewDto): string {
  if (!r.goals.length) return '진행 중인 목표가 없어요. “목표: 올해 안에 자격증 따기”처럼 말해 주세요.';
  const out: string[] = [];
  for (const g of r.goals.slice(0, 4)) {
    out.push(`— ${g.title}: 근거 있는 완료 ${g.verified ? `${g.verified.done}/${g.verified.total}` : '단계 없음'}${g.claimed ? ` · 근거 없이 끝냄으로 적은 것 ${g.claimed}` : ''}${g.targetDate ? ` · ${g.targetDate}까지` : ''}`);
    if (!g.bottlenecks.length) out.push('   · 기록에서 밀린 이유를 찾지 못했어요.');
    for (const b of g.bottlenecks.slice(0, 4)) out.push(`   · ${b.text} (근거: ${b.evidence})`);
  }
  const p = r.plan;
  if (p?.blocks.length) {
    out.push(`다음 주(${p.from}~${p.to}) 가능한 시간`);
    for (const b of p.blocks) out.push(`   · ${kstDay(new Date(b.start)).slice(5)} ${hmKst(new Date(b.start))}~${hmKst(new Date(b.end))} ${b.goalTitle} · ${b.stepTitle}`);
    for (const d of p.diff) if (d.plannedMin) out.push(`   · ${d.title}: 남은 ${durKo(d.remainingMin)} → 이대로 하면 ${durKo(d.leftMin)}`);
  } else if (p) out.push('다음 주에 30분 넘게 비는 시간이 없어요.');
  if (r.calendarNote) out.push(r.calendarNote);
  if (r.needs.length) out.push(`계산하려면 필요해요: ${r.needs.slice(0, 2).map((n) => n.ask).join(' ')}`);
  return out.join('\n');
}
