// R41-02 독립 감시(watchdog): 앱을 열지 않아도 누락·지연된 알람을 찾아 복구한다.
// 깨우는 쪽(어느 것이든 같은 함수):
//  - Agenda 알람(가장 이른 할 일), 앱·API 접속 시 /ensure 와 isolate 첫 요청(boot, 배포 직후 점검)
//  - scheduled() 핸들러: Cron 트리거가 생기면 바로 동작(지금은 무료 Cron 5개가 다 쓰여 비어 있음, D-50)
//  - 외부 무료 스케줄러(예: MorningBrief 의 morning-dispatch Cron, GitHub Actions)가 비밀 헤더로 부르는 엔드포인트
// 실제 일은 DO 안에서 돈다(직렬화 → 알람과 겹쳐도 두 번 보내지 않음). DO 가 없으면(데모·테스트) 직접 돈다.
// 리마인더 발사는 조건부 UPDATE 로 한 번만 차지하므로 겹쳐 돌아도 중복 알림이 없다.
import type { AppDeps, Env } from '../env';
import { all, first, run } from '../lib/db';
import { featureOn } from '../lib/features';
import { newId } from '../lib/time';
import { redact } from '../security/redact';

export type WatchSource = 'alarm' | 'ensure' | 'boot' | 'scheduled' | 'external' | 'app';
/** 이만큼 넘게 늦으면 "지연"으로 본다 */
export const LATE_GRACE_MS = 2 * 60_000;
/** 외부 감시 호출은 5분에 한 번만 실제로 돈다(비용·남용 방지) */
export const EXTERNAL_MIN_INTERVAL_MS = 5 * 60_000;

export interface LateItem {
  kind: 'reminder' | 'routine' | 'agent_task' | 'job';
  id: string;
  dueAt: string;
  lateMs: number;
}

/** DB 만 읽어 늦은 일을 찾는다(외부 호출 없음) */
export async function findLate(env: Env, now: Date): Promise<LateItem[]> {
  const cut = new Date(now.getTime() - LATE_GRACE_MS).toISOString();
  const out: LateItem[] = [];
  const push = (kind: LateItem['kind'], id: string, dueAt: string) => out.push({ kind, id, dueAt, lateMs: now.getTime() - new Date(dueAt).getTime() });
  for (const r of await all<{ id: string; due_at: string }>(env.DB, `SELECT id, due_at FROM tasks WHERE status = 'planned' AND tool = 'reminder' AND due_at IS NOT NULL AND due_at < ? ORDER BY due_at LIMIT 50`, cut)) push('reminder', r.id, r.due_at);
  for (const r of await all<{ id: string; next_run_at: string }>(env.DB, `SELECT id, next_run_at FROM routines WHERE status = 'active' AND next_run_at IS NOT NULL AND next_run_at < ? LIMIT 20`, cut).catch(() => [])) push('routine', r.id, r.next_run_at);
  for (const r of await all<{ id: string; next_run_at: string }>(env.DB, `SELECT id, next_run_at FROM agent_tasks WHERE status = 'queued' AND next_run_at IS NOT NULL AND next_run_at < ? LIMIT 20`, cut).catch(() => [])) push('agent_task', r.id, r.next_run_at);
  if (await featureOn(env.DB, 'jobs')) for (const r of await all<{ job: string; due_at: string }>(env.DB, `SELECT job, due_at FROM agenda_jobs WHERE attempt > 0 AND due_at IS NOT NULL AND due_at < ? AND (quarantined_until IS NULL OR quarantined_until < ?)`, cut, now.toISOString())) push('job', r.job, r.due_at);
  return out.sort((a, b) => b.lateMs - a.lateMs);
}

export interface WatchResult {
  source: WatchSource;
  late: number;
  recovered: number;
  oldest: LateItem | null;
  ran: boolean;
  skipped?: string;
}

/**
 * 감시 한 번: 늦은 일이 있으면 알람 틱을 돌려 복구하고, 알람이 비었거나 늦게 걸렸으면 다시 건다.
 * tick: 실제 할 일(DO 안이면 runAgendaTick, 밖이면 DO 에 위임)
 */
export async function runWatch(env: Env, deps: AppDeps, source: WatchSource, tick: () => Promise<unknown>): Promise<WatchResult> {
  const now = deps.now();
  if (!(await featureOn(env.DB, 'jobs'))) {
    await tick();
    return { source, late: 0, recovered: 0, oldest: null, ran: true };
  }
  if (source === 'external') {
    const last = await first<{ ran_at: string }>(env.DB, `SELECT ran_at FROM agenda_watch WHERE source = 'external' ORDER BY ran_at DESC LIMIT 1`);
    if (last && now.getTime() - new Date(last.ran_at).getTime() < EXTERNAL_MIN_INTERVAL_MS) return { source, late: 0, recovered: 0, oldest: null, ran: false, skipped: 'too_soon' };
  }
  const before = await findLate(env, now);
  let ok = true;
  let error: string | null = null;
  try {
    // 늦은 게 없어도 scheduled·external 은 한 번 돌려 알람이 살아 있는지 확인한다(다음 알람 재계산 포함)
    if (before.length || source === 'scheduled' || source === 'external' || source === 'app') await tick();
  } catch (err) {
    ok = false;
    error = redact((err as Error).message, 160);
  }
  const after = await findLate(env, deps.now());
  const recovered = Math.max(0, before.length - after.length);
  const oldest = before[0] ?? null;
  await run(env.DB, `INSERT INTO agenda_watch (id, source, ran_at, recovered, oldest_late_job, oldest_late_ms, ok, error) VALUES (?,?,?,?,?,?,?,?)`, newId('aw'), source, now.toISOString(), recovered, oldest ? `${oldest.kind}:${oldest.id}` : null, oldest?.lateMs ?? null, ok ? 1 : 0, error);
  return { source, late: before.length, recovered, oldest, ran: true };
}

export interface WatchHealth {
  enabled: boolean;
  reason: string | null;
  lastWatch: { source: string; ranAt: string; ok: boolean; recovered: number } | null;
  lastSuccessBySource: Record<string, string>;
  late: LateItem[];
  jobs: { job: string; lastSuccessAt: string | null; attempt: number; lastError: string | null; quarantinedUntil: string | null; retryAt: string | null; locked: boolean }[];
  external: { configured: boolean };
}

export async function watchHealth(env: Env, now: Date): Promise<WatchHealth> {
  const st = await featureOn(env.DB, 'jobs');
  if (!st) return { enabled: false, reason: '스케줄 복구 표가 없어요(0009 적용 전) 또는 꺼 둠', lastWatch: null, lastSuccessBySource: {}, late: await findLate(env, now), jobs: [], external: { configured: !!env.RANG_WATCH_SECRET } };
  const last = await first<{ source: string; ran_at: string; ok: number; recovered: number }>(env.DB, `SELECT source, ran_at, ok, recovered FROM agenda_watch ORDER BY ran_at DESC LIMIT 1`);
  const bySource = await all<{ source: string; t: string }>(env.DB, `SELECT source, MAX(ran_at) AS t FROM agenda_watch WHERE ok = 1 GROUP BY source`);
  const jobs = await all<{ job: string; last_success_at: string | null; attempt: number; last_error: string | null; quarantined_until: string | null; due_at: string | null; lease_until: string | null }>(env.DB, `SELECT * FROM agenda_jobs ORDER BY job`);
  const at = now.toISOString();
  return {
    enabled: true,
    reason: null,
    lastWatch: last ? { source: last.source, ranAt: last.ran_at, ok: last.ok === 1, recovered: last.recovered } : null,
    lastSuccessBySource: Object.fromEntries(bySource.map((r) => [r.source, r.t])),
    late: await findLate(env, now),
    jobs: jobs.map((j) => ({ job: j.job, lastSuccessAt: j.last_success_at, attempt: j.attempt, lastError: j.last_error, quarantinedUntil: j.quarantined_until && j.quarantined_until > at ? j.quarantined_until : null, retryAt: j.attempt > 0 ? j.due_at : null, locked: !!j.lease_until && j.lease_until > at })),
    external: { configured: !!env.RANG_WATCH_SECRET },
  };
}

/** 오래된 감시 기록 정리(30일) */
export async function pruneWatch(env: Env, now: Date): Promise<number> {
  if (!(await featureOn(env.DB, 'jobs'))) return 0;
  const r = await run(env.DB, `DELETE FROM agenda_watch WHERE ran_at < ?`, new Date(now.getTime() - 30 * 86400_000).toISOString());
  return r.meta.changes;
}
