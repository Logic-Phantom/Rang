// 사용자 목표(랭 3.0 §5-2). 진행률은 끝낸 단계 수로만 계산한다(AI 가 만들지 않음).
// 단계는 규칙 템플릿으로 제안하고, 사용자가 화면·대화에서 끝냈다고 하거나 연결된 작업이 끝났을 때만 done 이 된다.
import type { GoalCategory, GoalDto, GoalStatus, GoalStepDto } from '../../../shared/types';
import { all, first, run, type Db } from '../lib/db';
import { fromKst, kstDay, kstParts, newId } from '../lib/time';
import { recordActivity } from '../activity/log';
import { memoryRejectReason } from '../agent/repo';

interface GoalRow {
  id: string;
  title: string;
  description: string;
  category: GoalCategory;
  status: GoalStatus;
  priority: number;
  created_at: string;
  updated_at: string;
  target_date: string | null;
  next_action: string | null;
  completed_at: string | null;
  last_progress_at: string | null;
}
interface StepRow {
  id: string;
  goal_id: string;
  seq: number;
  title: string;
  status: 'todo' | 'done' | 'skipped';
  done_at: string | null;
  done_by: 'user' | 'task' | null;
  task_id: string | null;
}

export class GoalError extends Error {}

/** 진행률: 건너뛴 단계는 분모에서 뺀다. 단계가 없으면 null(지어내지 않는다) */
export function progressOf(steps: Pick<StepRow, 'status'>[]): GoalDto['progress'] {
  const counted = steps.filter((s) => s.status !== 'skipped');
  if (!counted.length) return null;
  const done = counted.filter((s) => s.status === 'done').length;
  return { done, total: counted.length, percent: Math.round((done / counted.length) * 100) };
}

export function categoryOf(text: string): GoalCategory {
  if (/(자격증|기사|산업기사|기능사|시험|공부|학습|토익|토플|오픽|어학|강의|책|합격)/.test(text)) return 'study';
  if (/(운동|다이어트|체중|살|건강|헬스|달리기|러닝|금연|수면)/.test(text)) return 'health';
  if (/(저축|돈|투자|모으|절약|지출|빚|대출)/.test(text)) return 'money';
  if (/(프로젝트|앱|개발|출시|배포|사이드|포트폴리오|블로그)/.test(text)) return 'project';
  if (/(이사|여행|정리|청소|요리)/.test(text)) return 'life';
  return 'general';
}

/** 분야별 기본 단계(규칙). 사용자가 화면에서 고치거나 지울 수 있다 */
export function stepTemplate(category: GoalCategory, title: string): string[] {
  switch (category) {
    case 'study':
      return ['시험 일정·접수 기간 확인', '공부 범위와 교재 정하기', '주간 공부 시간 캘린더에 잡기', '중간 점검(모의고사·복습)', '시험 접수'];
    case 'health':
      return ['목표 수치·기준 정하기', '주간 운동 시간 캘린더에 잡기', '2주 뒤 중간 점검', '기록 계속하기'];
    case 'money':
      return ['현재 고정비·지출 확인', '줄일 항목 정하기', '해지·변경 직접 진행', '한 달 뒤 다시 확인'];
    case 'project':
      return [`${title.slice(0, 20)} 범위 정하기`, '첫 작업 일정 잡기', '중간 점검', '마무리·공개'];
    default:
      return ['첫 단계 정하기', '일정 잡기', '중간 점검'];
  }
}

/** "올해 안에", "3월까지", "이번 달 안에", "연말까지" → YYYY-MM-DD(KST) */
export function targetDateFrom(text: string, now: Date): string | null {
  const p = kstParts(now);
  const ymd = (y: number, m: number, d: number) => kstDay(fromKst(y, m, d, 12));
  if (/(올해|연말|올\s*해)\s*(안에|까지|중|내)?/.test(text) && /(올해|연말)/.test(text)) return ymd(p.y, 12, 31);
  if (/내년\s*(안에|까지)/.test(text)) return ymd(p.y + 1, 12, 31);
  if (/이번\s*달\s*(안에|까지|중|내)/.test(text)) return kstDay(new Date(fromKst(p.y, p.m + 1, 1, 12).getTime() - 86400_000));
  const mm = /(\d{1,2})\s*월\s*(말|까지|안에)/.exec(text);
  if (mm) {
    const m = Number(mm[1]);
    if (m >= 1 && m <= 12) {
      const y = m < p.m ? p.y + 1 : p.y;
      return kstDay(new Date(fromKst(y, m + 1, 1, 12).getTime() - 86400_000));
    }
  }
  const md = /(\d{1,2})\s*월\s*(\d{1,2})\s*일\s*(까지|전에|안에)/.exec(text);
  if (md) {
    const m = Number(md[1]);
    const d = Number(md[2]);
    const y = m < p.m || (m === p.m && d < p.d) ? p.y + 1 : p.y;
    return ymd(y, m, d);
  }
  return null;
}

/** "올해 안에 자격증 취득하고 싶어" → "자격증 취득" */
export function goalTitle(text: string): string {
  return (
    text
      .replace(/^(랭아?|랭),?\s*/, '')
      .replace(/(목표\s*(로|를|는|:|：)?\s*(등록|추가|세워|정해|잡아)?\s*(해\s*줘|해줘|줘)?)/g, ' ')
      .replace(/(올해|연말|내년|이번\s*달|\d{1,2}\s*월(\s*\d{1,2}\s*일)?)\s*(안에|까지|중|내|말|전에)?\s*(는|에는)?/g, ' ')
      .replace(/(하고\s*싶어|하고\s*싶다|하고싶어|할\s*거야|할래|하기|해야\s*해)[.!~]*$/, ' ')
      .replace(/[“”"']/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60) || '새 목표'
  );
}

async function hydrate(db: Db, rows: GoalRow[]): Promise<GoalDto[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const steps = await all<StepRow>(db, `SELECT * FROM goal_steps WHERE goal_id IN (${ids.map(() => '?').join(',')}) ORDER BY seq`, ...ids);
  const tasks = await all<{ id: string; goal_id: string }>(db, `SELECT id, goal_id FROM agent_tasks WHERE goal_id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at DESC`, ...ids);
  return rows.map((r) => {
    const st = steps.filter((s) => s.goal_id === r.id);
    const dto: GoalStepDto[] = st.map((s) => ({ id: s.id, seq: s.seq, title: s.title, status: s.status, doneAt: s.done_at, doneBy: s.done_by, taskId: s.task_id }));
    return {
      id: r.id,
      title: r.title,
      description: r.description,
      category: r.category,
      status: r.status,
      priority: r.priority,
      createdAt: r.created_at,
      targetDate: r.target_date,
      progress: progressOf(st),
      nextAction: st.find((s) => s.status === 'todo')?.title ?? r.next_action,
      completedAt: r.completed_at,
      steps: dto,
      relatedTaskIds: tasks.filter((t) => t.goal_id === r.id).map((t) => t.id),
    };
  });
}

export async function listGoals(db: Db, opts: { statuses?: GoalStatus[] } = {}): Promise<GoalDto[]> {
  const where = opts.statuses?.length ? `WHERE status IN (${opts.statuses.map(() => '?').join(',')})` : '';
  return hydrate(db, await all<GoalRow>(db, `SELECT * FROM goals ${where} ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, priority, COALESCE(target_date, '9999') LIMIT 50`, ...(opts.statuses ?? [])));
}

export async function getGoal(db: Db, id: string): Promise<GoalDto | null> {
  const r = await first<GoalRow>(db, `SELECT * FROM goals WHERE id = ?`, id);
  return r ? ((await hydrate(db, [r]))[0] ?? null) : null;
}

export async function createGoal(db: Db, now: Date, input: { title: string; description?: string; category?: GoalCategory; targetDate?: string | null; priority?: number; steps?: string[] }): Promise<GoalDto> {
  const reject = memoryRejectReason(`${input.title} ${input.description ?? ''}`);
  if (reject) throw new GoalError(reject.replace('기억하지', '저장하지'));
  const title = input.title.trim().slice(0, 60);
  if (!title) throw new GoalError('목표 이름이 비어 있어요.');
  const dup = await first<{ id: string }>(db, `SELECT id FROM goals WHERE status IN ('active','paused') AND title = ?`, title);
  if (dup) return (await getGoal(db, dup.id))!;
  const id = newId('goal');
  const at = now.toISOString();
  const category = input.category ?? categoryOf(title);
  const steps = (input.steps ?? stepTemplate(category, title)).map((s) => s.trim().slice(0, 60)).filter(Boolean).slice(0, 12);
  await db.batch([
    db.prepare(`INSERT INTO goals (id, title, description, category, status, priority, created_at, updated_at, target_date, next_action) VALUES (?,?,?,?, 'active', ?,?,?,?,?)`).bind(id, title, (input.description ?? '').slice(0, 300), category, input.priority ?? 2, at, at, input.targetDate ?? null, steps[0] ?? null),
    ...steps.map((s, i) => db.prepare(`INSERT INTO goal_steps (id, goal_id, seq, title, status) VALUES (?,?,?,?, 'todo')`).bind(newId('gs'), id, i + 1, s)),
  ]);
  await recordActivity(db, now, { kind: 'goal_created', actor: 'user', goalId: id, summary: `목표 “${title}” 등록(단계 ${steps.length}개)` });
  return (await getGoal(db, id))!;
}

export async function updateGoal(db: Db, now: Date, id: string, patch: { title?: string; status?: GoalStatus; targetDate?: string | null; priority?: number; description?: string }): Promise<GoalDto | null> {
  const cur = await first<GoalRow>(db, `SELECT * FROM goals WHERE id = ?`, id);
  if (!cur) return null;
  const status = patch.status ?? cur.status;
  await run(
    db,
    `UPDATE goals SET title=?, status=?, target_date=?, priority=?, description=?, completed_at=?, updated_at=? WHERE id=?`,
    (patch.title ?? cur.title).slice(0, 60),
    status,
    patch.targetDate !== undefined ? patch.targetDate : cur.target_date,
    patch.priority ?? cur.priority,
    (patch.description ?? cur.description).slice(0, 300),
    status === 'done' ? (cur.completed_at ?? now.toISOString()) : null,
    now.toISOString(),
    id,
  );
  if (status === 'done' && cur.status !== 'done') await recordActivity(db, now, { kind: 'goal_done', actor: 'user', goalId: id, summary: `목표 “${cur.title}” 달성` });
  return getGoal(db, id);
}

export async function deleteGoal(db: Db, id: string): Promise<boolean> {
  return (await run(db, `DELETE FROM goals WHERE id = ?`, id)).meta.changes > 0;
}

/** 단계 상태 바꾸기(사용자 확인). 모든 단계가 끝나도 목표를 자동으로 "달성"으로 바꾸지 않고 사용자에게 맡긴다 */
export async function setGoalStep(db: Db, now: Date, goalId: string, stepId: string, status: 'todo' | 'done' | 'skipped', by: 'user' | 'task' = 'user'): Promise<GoalDto | null> {
  const s = await first<StepRow>(db, `SELECT * FROM goal_steps WHERE id = ? AND goal_id = ?`, stepId, goalId);
  if (!s) return null;
  await run(db, `UPDATE goal_steps SET status=?, done_at=?, done_by=? WHERE id=?`, status, status === 'done' ? now.toISOString() : null, status === 'done' ? by : null, stepId);
  if (status === 'done') {
    await run(db, `UPDATE goals SET last_progress_at=?, updated_at=? WHERE id=?`, now.toISOString(), now.toISOString(), goalId);
    await recordActivity(db, now, { kind: 'goal_step_done', actor: by === 'task' ? 'rang' : 'user', goalId, summary: `목표 단계 “${s.title}” 완료${by === 'task' ? '(연결된 작업 완료)' : ''}` });
  }
  return getGoal(db, goalId);
}

export async function addGoalStep(db: Db, goalId: string, title: string): Promise<GoalDto | null> {
  const g = await first<{ id: string }>(db, `SELECT id FROM goals WHERE id = ?`, goalId);
  if (!g) return null;
  const max = (await first<{ m: number | null }>(db, `SELECT MAX(seq) AS m FROM goal_steps WHERE goal_id = ?`, goalId))?.m ?? 0;
  await run(db, `INSERT INTO goal_steps (id, goal_id, seq, title, status) VALUES (?,?,?,?, 'todo')`, newId('gs'), goalId, max + 1, title.trim().slice(0, 60));
  return getGoal(db, goalId);
}

/** 목표 단계와 작업 연결(제안 수락 → 작업 생성 시) */
export async function linkStepTask(db: Db, goalId: string, taskId: string): Promise<void> {
  const s = await first<{ id: string }>(db, `SELECT id FROM goal_steps WHERE goal_id = ? AND status = 'todo' AND task_id IS NULL AND title LIKE '%캘린더%' ORDER BY seq LIMIT 1`, goalId);
  const t = s ?? (await first<{ id: string }>(db, `SELECT id FROM goal_steps WHERE goal_id = ? AND status = 'todo' AND task_id IS NULL ORDER BY seq LIMIT 1`, goalId));
  if (t) await run(db, `UPDATE goal_steps SET task_id = ? WHERE id = ?`, taskId, t.id);
}

/** 작업이 끝나면 연결된 목표 단계를 완료로(실제 완료된 작업만 진행률에 반영) */
export async function onTaskCompleted(env: { DB: Db }, now: Date, taskId: string): Promise<void> {
  const steps = await all<{ id: string; goal_id: string; title: string }>(env.DB, `SELECT id, goal_id, title FROM goal_steps WHERE task_id = ? AND status = 'todo'`, taskId);
  // 일부만 됐거나 거절·확인 불가면 완료 근거가 아니다(R60-02)
  const task = await first<{ outcome: string | null }>(env.DB, `SELECT outcome FROM agent_tasks WHERE id = ?`, taskId);
  if (task?.outcome && task.outcome !== 'succeeded') return;
  // 일정 등록 단계가 실제로 실행됐을 때만(건너뛰거나 거절했으면 진행으로 치지 않음)
  const created = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM agent_task_steps WHERE task_id = ? AND status = 'done' AND tool IN ('calendar_create','schedule_apply') AND json_extract(output_json, '$.facts.ok') != 0`, taskId);
  const anyWrite = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM agent_task_steps WHERE task_id = ? AND tool IN ('calendar_create','schedule_apply')`, taskId);
  if ((anyWrite?.n ?? 0) > 0 && (created?.n ?? 0) === 0) return;
  // 시간을 잡은 것은 ‘일정 잡기’ 단계의 근거일 뿐, 그 시간에 할 일(공부·접수 등)을 끝낸 근거가 아니다
  const booked = (anyWrite?.n ?? 0) > 0;
  for (const s of steps.filter((x) => !booked || /(캘린더|일정|시간).{0,6}(잡|넣|등록)/.test(x.title))) await setGoalStep(env.DB, now, s.goal_id, s.id, 'done', 'task');
}
