// 통합 활동 기록(랭 3.0 §7): 요청·작업·계획·도구·승인/거절·결과·실패·재시도·재개·제안·사용자 개입.
// 요약만 남기고, 저장 전에 비밀 패턴(redact)과 번호·이메일·금액을 가린다. OAuth 토큰·비밀번호는 여기에 들어오지 않는다.
import { logSafe } from '../privacy/policy';
import type { ActivityDto } from '../../../shared/types';
import { all, run, type Db } from '../lib/db';
import { redact } from '../security/redact';

export type ActivityKind =
  | 'request'
  | 'late_result'
  | 'step_verified'
  | 'step_blocked'
  | 'job_failed'
  | 'job_recovered'
  | 'alarm_spin'
  | 'backup'
  | 'restore'
  | 'data_deleted'
  | 'automation_fired'
  | 'alert_action'
  | 'mode_changed'
  | 'task_created'
  | 'task_planned'
  | 'step_started'
  | 'step_done'
  | 'step_failed'
  | 'step_retry'
  | 'step_skipped'
  | 'approval_requested'
  | 'approved'
  | 'rejected'
  | 'task_paused'
  | 'task_resumed'
  | 'task_cancelled'
  | 'task_completed'
  | 'task_failed'
  | 'task_expired'
  | 'handoff_done'
  | 'user_intervention'
  | 'suggestion_created'
  | 'suggestion_accepted'
  | 'suggestion_dismissed'
  | 'suggestion_snoozed'
  | 'goal_created'
  | 'goal_step_done'
  | 'goal_done'
  | 'permission_changed'
  | 'connector_changed'
  | 'diagnostics';

/** 개인 정보 가리기: 긴 번호(계좌·카드·전화)·이메일·원 단위 금액 */
export function maskPersonal(text: string): string {
  return redact(text, 400)
    // 흔한 API 키 모양(sk-·AIza·xoxb-)과 32자 넘는 토큰 같은 문자열
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}|\bAIza[0-9A-Za-z_-]{20,}|\bxox[abposr]-[A-Za-z0-9-]{10,}|\b[A-Za-z0-9_-]{32,}\b/g, '[REDACTED]')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[이메일]')
    .replace(/\d[\d\s-]{7,}\d/g, '[번호]')
    .replace(/\d[\d,]*\s*(원|만원|억)/g, '[금액]');
}

export interface ActivityInput {
  kind: ActivityKind;
  actor: 'user' | 'rang' | 'system';
  summary: string;
  taskId?: string | null;
  stepId?: string | null;
  goalId?: string | null;
  suggestionId?: string | null;
  tool?: string | null;
}

/** 기록 실패가 본 작업을 막지 않는다 */
export async function recordActivity(db: Db, now: Date, a: ActivityInput): Promise<void> {
  try {
    await run(
      db,
      `INSERT INTO activity_log (at, kind, actor, task_id, step_id, goal_id, suggestion_id, tool, summary) VALUES (?,?,?,?,?,?,?,?,?)`,
      now.toISOString(),
      a.kind,
      a.actor,
      a.taskId ?? null,
      a.stepId ?? null,
      a.goalId ?? null,
      a.suggestionId ?? null,
      a.tool ?? null,
      maskPersonal(a.summary).slice(0, 300),
    );
  } catch (err) {
    console.error('activity_record_failed', logSafe((err as Error)?.message ?? String(err)));
  }
}

interface Row {
  id: number;
  at: string;
  kind: string;
  actor: 'user' | 'rang' | 'system';
  task_id: string | null;
  goal_id: string | null;
  suggestion_id: string | null;
  tool: string | null;
  summary: string;
}
const toDto = (r: Row): ActivityDto => ({ id: r.id, at: r.at, kind: r.kind, actor: r.actor, taskId: r.task_id, goalId: r.goal_id, suggestionId: r.suggestion_id, tool: r.tool, summary: r.summary });

export async function listActivity(db: Db, opts: { since?: string; until?: string; kinds?: string[]; taskId?: string; limit?: number } = {}): Promise<ActivityDto[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (clause: string, ...vals: unknown[]) => {
    where.push(clause);
    params.push(...vals);
  };
  if (opts.since) add('at >= ?', opts.since);
  if (opts.until) add('at < ?', opts.until);
  if (opts.taskId) add('task_id = ?', opts.taskId);
  if (opts.kinds?.length) add(`kind IN (${opts.kinds.map(() => '?').join(',')})`, ...opts.kinds);
  const sql = `SELECT * FROM activity_log ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY at DESC, id DESC LIMIT ?`;
  return (await all<Row>(db, sql, ...params, Math.min(opts.limit ?? 50, 200))).map(toDto);
}

/** 90일 넘은 기록은 지운다(대화 원문 7일 정책과 별개로, 요약만 있는 기록) */
export async function pruneActivity(db: Db, now: Date): Promise<number> {
  return (await run(db, `DELETE FROM activity_log WHERE at < ?`, new Date(now.getTime() - 90 * 86400_000).toISOString())).meta.changes;
}
