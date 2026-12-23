// R41-02 스케줄 복구: Agenda 알람 하나는 그대로 두고, 알람이 맡은 일(job)마다 기한·잠금·재시도·격리를 따로 관리한다.
// - 작업별 시간 제한(넘으면 실패로 기록하고 다음 일로 넘어감 → 한 커넥터 실패가 나머지를 막지 않음)
// - 제한된 재시도 + 지수 백오프(1분 → 2 → 4 → … 최대 1시간), 연속 5번 실패하면 6시간 격리
// - 실행 잠금(lease)이 남아 있으면 건너뛰고, 잠금 시각이 지났으면(재배포·중단) 회수해 다시 돈다
// - 예외가 나도 호출한 쪽(Agenda.alarm)이 finally 에서 다음 알람을 다시 계산한다
import { logSafe } from '../privacy/policy';
import type { Env } from '../env';
import { all, first, run } from '../lib/db';
import { featureOn } from '../lib/features';
import { redact } from '../security/redact';
import { recordActivity } from '../activity/log';

export const JOB_BACKOFF_BASE_MS = 60_000;
export const JOB_BACKOFF_MAX_MS = 3600_000;
export const JOB_QUARANTINE_AFTER = 5;
export const JOB_QUARANTINE_MS = 6 * 3600_000;
export const JOB_DEFAULT_TIMEOUT_MS = 25_000;
/** 리마인더는 기한이 있는 알림이라 가장 먼저, 시간 제한도 길게 */
export const JOB_TIMEOUTS: Record<string, number> = { reminders: 20_000, routines: 20_000, executions: 15_000, detection: 20_000, delivery: 10_000, knowledge: 20_000, agentTasks: 25_000, proactive: 10_000, diagnostics: 15_000, life: 20_000, housekeeping: 20_000, insight: 10_000, automations: 15_000, alerts: 10_000 };

export interface JobRow {
  job: string;
  due_at: string | null;
  last_run_at: string | null;
  last_success_at: string | null;
  attempt: number;
  lease_until: string | null;
  last_error: string | null;
  quarantined_until: string | null;
  updated_at: string;
}

export class JobTimeout extends Error {}

export function backoffMs(attempt: number): number {
  return Math.min(JOB_BACKOFF_BASE_MS * 2 ** Math.max(0, attempt - 1), JOB_BACKOFF_MAX_MS);
}

async function withTimeout<T>(p: Promise<T>, ms: number, name: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<T>((_, rej) => (timer = setTimeout(() => rej(new JobTimeout(`${name} ${Math.round(ms / 1000)}초 시간 초과`)), ms)))]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export type JobResult = { ran: true; value: unknown } | { ran: false; skipped: 'locked' | 'quarantined' | 'backoff' } | { ran: true; error: string };

/**
 * 일 하나 실행. now 는 가짜 시계를 받을 수 있게 함수로.
 * leaseMs: 잠금 시간(시간 제한 + 여유). 끝나면 잠금을 푼다
 */
export async function runJob(env: Env, now: () => Date, job: string, fn: () => Promise<unknown>, opts: { timeoutMs?: number; force?: boolean } = {}): Promise<JobResult> {
  if (!(await featureOn(env.DB, 'jobs'))) {
    try {
      return { ran: true, value: await fn() };
    } catch (err) {
      return { ran: true, error: (err as Error).message };
    }
  }
  const t0 = now();
  const at = t0.toISOString();
  const timeoutMs = opts.timeoutMs ?? JOB_TIMEOUTS[job] ?? JOB_DEFAULT_TIMEOUT_MS;
  await run(env.DB, `INSERT INTO agenda_jobs (job, attempt, updated_at) VALUES (?, 0, ?) ON CONFLICT(job) DO NOTHING`, job, at);
  const row = (await first<JobRow>(env.DB, `SELECT * FROM agenda_jobs WHERE job = ?`, job))!;
  if (!opts.force && row.quarantined_until && row.quarantined_until > at) return { ran: false, skipped: 'quarantined' };
  if (!opts.force && row.attempt > 0 && row.due_at && row.due_at > at) return { ran: false, skipped: 'backoff' };
  // 잠금: 비어 있거나 만료된 경우만 차지(재배포·중단으로 남은 잠금은 만료 뒤 회수)
  const recovered = !!row.lease_until && row.lease_until <= at;
  const claimed = await run(env.DB, `UPDATE agenda_jobs SET lease_until = ?, last_run_at = ?, updated_at = ? WHERE job = ? AND (lease_until IS NULL OR lease_until <= ?)`, new Date(t0.getTime() + timeoutMs + 5_000).toISOString(), at, at, job, at);
  if (claimed.meta.changes === 0) return { ran: false, skipped: 'locked' };
  if (recovered) await recordActivity(env.DB, t0, { kind: 'job_recovered', actor: 'system', summary: `${job}: 만료된 실행 잠금 회수(이전 실행이 끝나지 못함)` }).catch(() => undefined);
  try {
    const value = await withTimeout(fn(), timeoutMs, job);
    const t1 = now().toISOString();
    await run(env.DB, `UPDATE agenda_jobs SET lease_until = NULL, last_success_at = ?, attempt = 0, last_error = NULL, quarantined_until = NULL, due_at = NULL, updated_at = ? WHERE job = ?`, t1, t1, job);
    return { ran: true, value };
  } catch (err) {
    const msg = redact((err as Error)?.message ?? String(err), 160);
    const t1 = now();
    const attempt = row.attempt + 1;
    const quarantine = attempt >= JOB_QUARANTINE_AFTER ? new Date(t1.getTime() + JOB_QUARANTINE_MS).toISOString() : null;
    await run(env.DB, `UPDATE agenda_jobs SET lease_until = NULL, attempt = ?, last_error = ?, due_at = ?, quarantined_until = ?, updated_at = ? WHERE job = ?`, attempt, msg, new Date(t1.getTime() + backoffMs(attempt)).toISOString(), quarantine, t1.toISOString(), job);
    await recordActivity(env.DB, t1, { kind: 'job_failed', actor: 'system', summary: `${job} 실패 ${attempt}회째${quarantine ? '(6시간 격리)' : ''}: ${msg}` }).catch(() => undefined);
    console.error(`agenda_${job}_failed`, logSafe(msg));
    return { ran: true, error: msg };
  }
}

/**
 * 지금은 돌 수 없는 일(격리·백오프·잠금)과 풀리는 시각. 알람은 그 전에 이 일 때문에 깨어나지 않는다
 * (깨어나도 건너뛰기만 해서 1초마다 헛돈다).
 */
export async function blockedJobs(env: Env, now: Date): Promise<Map<string, number>> {
  if (!(await featureOn(env.DB, 'jobs'))) return new Map();
  const at = now.toISOString();
  const out = new Map<string, number>();
  for (const r of await all<JobRow>(env.DB, `SELECT * FROM agenda_jobs WHERE quarantined_until > ? OR lease_until > ? OR (attempt > 0 AND due_at > ?)`, at, at, at)) {
    const ts = [r.quarantined_until, r.lease_until, r.attempt > 0 ? r.due_at : null].filter((x): x is string => !!x && x > at).map((x) => new Date(x).getTime());
    if (ts.length) out.set(r.job, Math.max(...ts));
  }
  return out;
}

/**
 * 재시도 대기 중인 일 중 가장 이른 시각(알람 계산용). 이미 지난 재시도 시각은 세지 않는다:
 * 시간 초과로 실패 처리된 일이 뒤에서 끝나면 자기 일정은 몇 시간 뒤로 가고 지난 due_at 만 남는다.
 * 2026-12-22: 이 값 때문에 알람이 6시간 동안 헛돌아 D1 하루 쓰기 한도(계정 공용)를 다 썼고, 랭과 HQ 가 아침까지 멈췄다.
 * 아직 할 일이 남았으면 그 일 자신의 다음 시각이 알람을 깨운다.
 */
export async function nextJobRetryAt(env: Env, now: Date): Promise<string | null> {
  if (!(await featureOn(env.DB, 'jobs'))) return null;
  const r = await first<{ t: string | null }>(env.DB, `SELECT MIN(due_at) AS t FROM agenda_jobs WHERE attempt > 0 AND due_at > ? AND (quarantined_until IS NULL OR quarantined_until < due_at)`, now.toISOString());
  return r?.t ?? null;
}

export async function listJobs(env: Env): Promise<JobRow[]> {
  if (!(await featureOn(env.DB, 'jobs'))) return [];
  return all<JobRow>(env.DB, `SELECT * FROM agenda_jobs ORDER BY job`);
}

/** 격리 해제(설정 화면 "다시 시도") */
export async function releaseJob(env: Env, now: Date, job: string): Promise<boolean> {
  const r = await run(env.DB, `UPDATE agenda_jobs SET quarantined_until = NULL, attempt = 0, due_at = NULL, lease_until = NULL, updated_at = ? WHERE job = ?`, now.toISOString(), job);
  return r.meta.changes > 0;
}
