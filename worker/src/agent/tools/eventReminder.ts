// R45-03 일정에 딸린 알림. 도구 모듈(레지스트리)에 기대지 않는 작은 모듈 — 대화 엔진과 calendar_update 가 같이 쓴다.
import { pokeAgenda } from '../../agenda/Agenda';
import { first, run } from '../../lib/db';
import { fmtKst } from '../../lib/time';
import { createTask } from '../repo';
import type { ToolContext } from './types';

/**
 * 일정에 딸린 알림을 최종 시각 기준으로 다시 건다(R45-03). 같은 일정의 예정 알림은 취소하고 하나만 남긴다.
 * 이미 지난 시각이면 걸지 않고 null.
 */
export async function linkEventReminder(ctx: ToolContext, e: { id: string; title: string; start: string; lifeId?: string }, minutes: number): Promise<Date | null> {
  const at = new Date(new Date(e.start).getTime() - minutes * 60_000);
  // 생활 장부에서 시작한 일정이면 그 연결을 새 알림에도 남긴다
  const lifeId = e.lifeId ?? (await first<{ l: string | null }>(ctx.env.DB, `SELECT json_extract(plan_json, '$.lifeId') AS l FROM tasks WHERE tool IN ('reminder','calendar_create') AND (plan_json LIKE ? OR result_json LIKE ?) AND json_extract(plan_json, '$.lifeId') IS NOT NULL LIMIT 1`, `%"eventId":${JSON.stringify(e.id)}%`, `%"eventId":${JSON.stringify(e.id)}%`))?.l;
  await run(ctx.env.DB, `UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE tool = 'reminder' AND status = 'planned' AND plan_json LIKE ?`, ctx.deps.now().toISOString(), `%"eventId":${JSON.stringify(e.id)}%`);
  if (at <= ctx.deps.now()) return null;
  await createTask(ctx.env.DB, ctx.deps.now(), { title: `알림: ${e.title}`, status: 'planned', risk: 'A1', tool: 'reminder', args: { message: `${e.title} ${minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60}시간` : `${minutes}분`} 전`, eventId: e.id, ...(lifeId ? { lifeId } : {}) }, what: `${fmtKst(at)}에 알림`, where: '나에게(웹 푸시·카톡)', reversible: '작업함에서 취소 가능', dueAt: at.toISOString() });
  await pokeAgenda(ctx.env).catch(() => undefined);
  return at;
}
