// 반복 루틴 저장·실행. 루틴마다 DO 를 만들지 않고, Agenda 알람 하나가 가장 이른 next_run_at 에 깨어나 runDueRoutines 를 부른다.
// 멱등: routine_runs(routine_id, scheduled_for) 유일 키로 회차를 "먼저 차지"한 뒤 실행한다. 같은 회차는 두 번 돌지 않는다.
// 실행 누락: 서버가 멈췄다가 돌아오면 늦은 회차는 6시간 안이면 한 번만 따라잡고, 그보다 늦으면 missed 로 남기고 다음 회차로 넘어간다.
// 안전: 루틴이 할 수 있는 일은 읽기·나에게 알리기뿐이다(ROUTINE_ACTIONS). 외부 변경·재실행은 루틴으로 만들 수 없다.
import type { RoutineAction, RoutineDto, RoutineRunDto, RoutineSchedule } from '../../../shared/types';
import type { AppDeps, Env } from '../env';
import { all, first, run, type Db } from '../lib/db';
import { kstDay, kstParts, newId } from '../lib/time';
import { DEFAULT_TZ } from '../lib/zone';
import { deliverExplicit } from '../alerts/deliver';
import { loadBrief } from '../connectors/morningbrief';
import { notifyMe } from '../notify/notify';
import { nextRun, scheduleText } from './schedule';

export const CATCH_UP_GRACE_MS = 6 * 3600_000;
export const MAX_ROUTINES = 30;

interface RoutineRow {
  id: string;
  title: string;
  kind: 'notify' | 'task';
  action: RoutineAction;
  message: string | null;
  schedule_json: string;
  timezone: string;
  paused: number;
  next_run_at: string | null;
  skip_next: number;
  last_run_at: string | null;
  last_status: string | null;
}

const toDto = (r: RoutineRow): RoutineDto => {
  const schedule = JSON.parse(r.schedule_json) as RoutineSchedule;
  return {
    id: r.id,
    title: r.title,
    kind: r.kind,
    action: r.action,
    message: r.message,
    schedule,
    scheduleText: scheduleText(schedule),
    timezone: r.timezone,
    paused: r.paused === 1,
    skipNext: r.skip_next === 1,
    nextRunAt: r.next_run_at,
    lastRunAt: r.last_run_at,
    lastStatus: r.last_status,
  };
};

export async function listRoutines(db: Db): Promise<RoutineDto[]> {
  return (await all<RoutineRow>(db, `SELECT * FROM routines ORDER BY paused, COALESCE(next_run_at, '9999'), created_at`)).map(toDto);
}
export async function getRoutine(db: Db, id: string): Promise<RoutineDto | null> {
  const r = await first<RoutineRow>(db, `SELECT * FROM routines WHERE id = ?`, id);
  return r ? toDto(r) : null;
}

export class RoutineError extends Error {}

export async function createRoutine(db: Db, now: Date, input: { title: string; action: RoutineAction; message?: string | null; schedule: RoutineSchedule; timezone?: string }): Promise<RoutineDto> {
  const n = (await first<{ n: number }>(db, `SELECT COUNT(*) AS n FROM routines`))?.n ?? 0;
  if (n >= MAX_ROUTINES) throw new RoutineError(`루틴은 ${MAX_ROUTINES}개까지 만들 수 있어요.`);
  if (input.schedule.until && new Date(input.schedule.until).getTime() <= now.getTime()) throw new RoutineError('끝나는 날짜가 이미 지났어요.');
  const tz = input.timezone ?? DEFAULT_TZ;
  // 과거 시각으로 등록해도 지난 회차는 돌리지 않는다: 다음 실행은 항상 "지금 이후"
  const next = nextRun(input.schedule, now, tz);
  if (!next) throw new RoutineError('다음 실행 시각을 계산하지 못했어요.');
  // 같은 제목·같은 주기의 루틴이 이미 있으면 새로 만들지 않는다(중복 등록 방지)
  const dup = await first<RoutineRow>(db, `SELECT * FROM routines WHERE title = ? AND schedule_json = ?`, input.title, JSON.stringify(input.schedule));
  if (dup) return toDto(dup);
  const id = newId('rtn');
  const at = now.toISOString();
  const kind = input.action === 'message' ? 'notify' : 'task';
  await run(
    db,
    `INSERT INTO routines (id, title, kind, action, message, schedule_json, timezone, paused, next_run_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,0,?,?,?)`,
    id,
    input.title,
    kind,
    input.action,
    input.message ?? null,
    JSON.stringify(input.schedule),
    tz,
    next.toISOString(),
    at,
    at,
  );
  return (await getRoutine(db, id))!;
}

export async function updateRoutine(db: Db, now: Date, id: string, patch: { title?: string; message?: string | null; schedule?: RoutineSchedule; paused?: boolean; skipNext?: boolean }): Promise<RoutineDto | null> {
  const r = await first<RoutineRow>(db, `SELECT * FROM routines WHERE id = ?`, id);
  if (!r) return null;
  const schedule = patch.schedule ?? (JSON.parse(r.schedule_json) as RoutineSchedule);
  const paused = patch.paused ?? r.paused === 1;
  let next = r.next_run_at;
  // 주기를 바꾸거나 다시 켜면 "지금 이후"로 다시 계산한다(멈춘 사이 지난 회차는 돌리지 않음)
  if (patch.schedule || (patch.paused === false && r.paused === 1)) next = nextRun(schedule, now, r.timezone)?.toISOString() ?? null;
  await run(
    db,
    `UPDATE routines SET title = ?, message = ?, schedule_json = ?, paused = ?, skip_next = ?, next_run_at = ?, updated_at = ? WHERE id = ?`,
    patch.title ?? r.title,
    patch.message !== undefined ? patch.message : r.message,
    JSON.stringify(schedule),
    paused ? 1 : 0,
    (patch.skipNext ?? r.skip_next === 1) ? 1 : 0,
    next,
    now.toISOString(),
    id,
  );
  return getRoutine(db, id);
}

export async function deleteRoutine(db: Db, id: string): Promise<boolean> {
  return (await run(db, `DELETE FROM routines WHERE id = ?`, id)).meta.changes > 0;
}

export async function nextRoutineAt(db: Db): Promise<string | null> {
  return (await first<{ t: string }>(db, `SELECT next_run_at AS t FROM routines WHERE paused = 0 AND next_run_at IS NOT NULL ORDER BY next_run_at LIMIT 1`))?.t ?? null;
}

export async function listRoutineRuns(db: Db, limit = 30): Promise<RoutineRunDto[]> {
  const rows = await all<{ id: number; routine_id: string; title: string | null; scheduled_for: string; status: RoutineRunDto['status']; started_at: string; finished_at: string | null; result_text: string | null }>(
    db,
    `SELECT rr.*, r.title FROM routine_runs rr LEFT JOIN routines r ON r.id = rr.routine_id ORDER BY rr.started_at DESC LIMIT ?`,
    limit,
  );
  return rows.map((r) => ({ id: r.id, routineId: r.routine_id, routineTitle: r.title ?? '(삭제된 루틴)', scheduledFor: r.scheduled_for, status: r.status, startedAt: r.started_at, finishedAt: r.finished_at, result: r.result_text }));
}

/** 루틴 행동 실행기(알림 문장 만들기). kakao 가 있으면 카톡에는 text 대신 이것을 보낸다. send 가 false 면 실행 기록만 남기고 보내지 않는다. routines/actions.ts 가 구현한다 — 도구 레지스트리와 순환 참조를 피하려고 주입한다. */
export type RoutineExecutor = (env: Env, deps: AppDeps, r: RoutineDto) => Promise<{ ok: boolean; text: string; kakao?: string; path?: string; send?: boolean }>;

export interface RoutineReport {
  ran: number;
  skipped: number;
  missed: number;
  failed: number;
}

/** 아침 브리핑 자료로 만드는 루틴 */
const NEEDS_BRIEF = new Set<RoutineAction>(['daily_plan', 'briefing', 'fixedcost_check']);
/** 원래 시각에서 이만큼까지만 기다린다. 넘으면 있는 자료로 보낸다 */
export const BRIEF_HOLD_MS = 20 * 60_000;
const HOLD_STEP_MS = 3 * 60_000;

/** 07:00 루틴이 07:03 에 나오는 브리핑보다 먼저 돌아 매일 어제 자료를 보냈다(2026-12-28) → 어제 것이면 3분 뒤에 다시 */
async function holdForBrief(env: Env, deps: AppDeps, r: RoutineRow, schedule: RoutineSchedule, now: Date): Promise<boolean> {
  const p = kstParts(now);
  const min = p.h * 60 + p.min;
  if (!NEEDS_BRIEF.has(r.action) || r.skip_next === 1 || min < 6 * 60 + 30 || min > 9 * 60 + 30) return false;
  const original = nextRun(schedule, new Date(now.getTime() - BRIEF_HOLD_MS), r.timezone);
  if (!original || original > now) return false;
  const brief = await loadBrief(env, deps, { fresh: true });
  return brief.available && !!brief.generatedAt && kstDay(new Date(brief.generatedAt)) < kstDay(now);
}

export async function runDueRoutines(env: Env, deps: AppDeps, exec: RoutineExecutor, limit = 10): Promise<RoutineReport> {
  const now = deps.now();
  const rep: RoutineReport = { ran: 0, skipped: 0, missed: 0, failed: 0 };
  // 실행 중에 멈춘 회차 정리(1시간 넘게 running → failed)
  await run(env.DB, `UPDATE routine_runs SET status = 'failed', finished_at = ?, result_text = '실행 중 중단됨' WHERE status = 'running' AND started_at < ?`, now.toISOString(), new Date(now.getTime() - 3600_000).toISOString());
  const due = await all<RoutineRow>(env.DB, `SELECT * FROM routines WHERE paused = 0 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at LIMIT ?`, now.toISOString(), limit);
  for (const r of due) {
    const scheduled = r.next_run_at!;
    const schedule = JSON.parse(r.schedule_json) as RoutineSchedule;
    if (await holdForBrief(env, deps, r, schedule, now)) {
      await run(env.DB, `UPDATE routines SET next_run_at = ? WHERE id = ? AND next_run_at = ?`, new Date(now.getTime() + HOLD_STEP_MS).toISOString(), r.id, scheduled);
      continue;
    }
    // 1) 회차를 차지한다(멱등). 이미 있으면 다른 실행이 처리한 회차다.
    const claimed = (await run(env.DB, `INSERT INTO routine_runs (routine_id, scheduled_for, status, started_at) VALUES (?,?,'running',?) ON CONFLICT(routine_id, scheduled_for) DO NOTHING`, r.id, scheduled, now.toISOString())).meta.changes > 0;
    // 2) 다음 회차를 먼저 계산해 둔다(실행이 실패해도 같은 회차를 반복하지 않음). 지난 회차는 건너뛴다.
    const next = nextRun(schedule, new Date(Math.max(new Date(scheduled).getTime(), now.getTime())), r.timezone);
    await run(env.DB, `UPDATE routines SET next_run_at = ?, skip_next = CASE WHEN ? THEN 0 ELSE skip_next END, updated_at = ? WHERE id = ? AND next_run_at = ?`, next?.toISOString() ?? null, claimed && r.skip_next === 1 ? 1 : 0, now.toISOString(), r.id, scheduled);
    if (!claimed) continue;
    const finish = async (status: 'done' | 'failed' | 'skipped' | 'missed', text: string) => {
      await run(env.DB, `UPDATE routine_runs SET status = ?, finished_at = ?, result_text = ? WHERE routine_id = ? AND scheduled_for = ?`, status, deps.now().toISOString(), text.slice(0, 1000), r.id, scheduled);
      await run(env.DB, `UPDATE routines SET last_run_at = ?, last_status = ? WHERE id = ?`, deps.now().toISOString(), next ? status : `${status}·종료`, r.id);
    };
    if (now.getTime() - new Date(scheduled).getTime() > CATCH_UP_GRACE_MS) {
      await finish('missed', '예정 시각에서 6시간 넘게 지나 건너뜀');
      rep.missed++;
      continue;
    }
    if (r.skip_next === 1) {
      await finish('skipped', '이번 회차 건너뛰기');
      rep.skipped++;
      continue;
    }
    try {
      const out = await exec(env, deps, toDto({ ...r, next_run_at: next?.toISOString() ?? null }));
      if (out.send === false) {
        await finish(out.ok ? 'done' : 'failed', `(모닝브리핑·HQ 카톡에 없는 새 내용이 없어 보내지 않음)\n${out.text}`);
        rep[out.ok ? 'ran' : 'failed']++;
        continue;
      }
      // R45-04: 공통 알림 정책(종류를 껐으면 보내지 않음). 사용자가 정한 시각이라 조용한 시간에도 그대로
      // 중간에서 자르지 않고 넘긴다(기록은 500자, 카톡은 200자로 각자 줄인다)
      const body = `${r.title}: ${out.text}`;
      const path = out.path ?? '/';
      const sent = await deliverExplicit(env, deps, { kind: 'routine', causeKey: `routine:${r.id}:${deps.now().toISOString()}`, title: r.title, detail: out.text.slice(0, 200) }, body, path, () => notifyMe(env, deps, body, path, `${r.title}: ${out.kakao ?? out.text}`));
      const delivered = sent.pushed > 0 || sent.kakao;
      await finish(out.ok ? 'done' : 'failed', `${out.text}${sent.muted ? '\n(알림 종류 꺼 둠: 보내지 않음)' : delivered ? '' : '\n(보낼 곳 없음: 웹 푸시·카카오 미연결)'}`);
      if (out.ok) rep.ran++;
      else rep.failed++;
    } catch (err) {
      await finish('failed', `실행 실패: ${(err as Error).message}`.slice(0, 300));
      rep.failed++;
    }
  }
  return rep;
}

/** 보존: 실행 기록 60일 */
export async function pruneRoutineRuns(db: Db, now: Date) {
  await run(db, `DELETE FROM routine_runs WHERE started_at < ?`, new Date(now.getTime() - 60 * 86400_000).toISOString());
}
