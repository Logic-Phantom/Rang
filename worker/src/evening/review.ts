// R45-04 저녁 정리: 오늘 계획·완료·남은 일·내일 일정·마감·갱신 오류를 규칙으로 계산한다(AI 없음).
// - 하루 한 줄(evening_reviews.day). 다시 만들어도 같은 줄을 고친다 → 알림·작업 중복 0
// - 남은 일은 사용자가 고른 것만 내일로: 내부 알림은 바로 옮기고, 캘린더 일정은 승인 카드(A3)
// - 같은 항목을 두 번 눌러도 replanned 에 남은 결과를 돌려준다(새 카드·새 작업 0)
import { DEFAULT_EVENING_PREFS, type EveningItemDto, type EveningPrefsDto, type EveningReviewDto } from '../../../shared/alerts';
import type { SettingsDto } from '../../../shared/types';
import { calendarStatus, listEvents } from '../connectors/gcal';
import type { AppDeps, Env } from '../env';
import { all, first, run } from '../lib/db';
import { getSetting, putSetting } from '../lib/kv';
import { fromKst, kstDay, kstParts } from '../lib/time';
import { upcoming } from '../life/due';
import { dailyPlan } from '../plan/dailyPlan';
import { createTask } from '../agent/repo';

export const EVENING_PREFS_KEY = 'evening.prefs';

export async function getEveningPrefs(env: Env): Promise<EveningPrefsDto> {
  return { ...DEFAULT_EVENING_PREFS, ...(await getSetting<Partial<EveningPrefsDto>>(env.DB, EVENING_PREFS_KEY, {})) };
}
export async function putEveningPrefs(env: Env, now: Date, p: Partial<EveningPrefsDto>): Promise<EveningPrefsDto> {
  const next = { ...(await getEveningPrefs(env)), ...p };
  await putSetting(env.DB, EVENING_PREFS_KEY, next, now);
  return next;
}

/** 오늘 저녁 정리 시각(KST) */
export function eveningAt(now: Date, time: string): Date {
  const [h, m] = time.split(':').map(Number);
  const k = kstParts(now);
  return fromKst(k.y, k.m, k.d, h ?? 21, m ?? 0);
}

interface TaskLite {
  id: string;
  title: string;
  status: string;
  tool: string;
  due_at: string | null;
  updated_at: string;
}

export async function buildEvening(env: Env, deps: AppDeps): Promise<Omit<EveningReviewDto, 'createdAt' | 'updatedAt' | 'replanned'>> {
  const now = deps.now();
  const day = kstDay(now);
  const k = kstParts(now);
  const start = fromKst(k.y, k.m, k.d);
  const end = fromKst(k.y, k.m, k.d + 1);
  const end2 = fromKst(k.y, k.m, k.d + 2);
  const iso = (d: Date) => d.toISOString();

  const plan = await dailyPlan(env, deps, 'today').catch(() => null);
  const planned: EveningItemDto[] = (plan?.items ?? []).slice(0, 12).map((i) => ({ key: `plan:${i.id}`, title: i.title, at: i.at, source: '아침 계획', replannable: false, external: false }));

  const tasks = await all<TaskLite>(env.DB, `SELECT id, title, status, tool, due_at, updated_at FROM tasks WHERE (due_at >= ? AND due_at < ?) OR (updated_at >= ? AND updated_at < ? AND status IN ('done','failed')) ORDER BY COALESCE(due_at, updated_at)`, iso(start), iso(end), iso(start), iso(end));
  const done: EveningItemDto[] = tasks.filter((t) => t.status === 'done').map((t) => ({ key: `task:${t.id}`, title: t.title, at: t.due_at ?? t.updated_at, source: '작업함', replannable: false, external: false }));
  const ag = await all<{ id: string; title: string; completed_at: string }>(env.DB, `SELECT id, title, completed_at FROM agent_tasks WHERE status = 'completed' AND completed_at >= ? AND completed_at < ?`, iso(start), iso(end)).catch(() => []);
  for (const a of ag) done.push({ key: `agent:${a.id}`, title: a.title, at: a.completed_at, source: '여러 단계 작업', replannable: false, external: false });

  const remaining: EveningItemDto[] = tasks
    .filter((t) => t.status === 'planned' || t.status === 'failed')
    .map((t) => ({ key: `task:${t.id}`, title: t.status === 'failed' ? `${t.title}(실패)` : t.title, at: t.due_at, source: '작업함', replannable: t.tool === 'reminder', external: false }));

  const tomorrow: EveningItemDto[] = [];
  const errors: EveningReviewDto['errors'] = [];
  const cal = await calendarStatus(env).catch(() => null);
  if (cal?.connected) {
    try {
      for (const e of await listEvents(env, deps, now, end)) if (!e.allDay && new Date(e.start) > now) remaining.push({ key: `cal:${e.id}`, title: e.title, at: e.start, source: 'Google 캘린더', replannable: !e.recurring, external: true });
      for (const e of await listEvents(env, deps, end, end2)) tomorrow.push({ key: `cal:${e.id}`, title: e.title, at: e.allDay ? null : e.start, source: 'Google 캘린더', replannable: false, external: true });
    } catch {
      errors.push({ source: 'Google 캘린더', text: '일정을 읽지 못했어요.' });
    }
  } else if (cal?.needsReauth) errors.push({ source: 'Google 캘린더', text: '다시 연결이 필요해요.' });
  for (const t of await all<TaskLite>(env.DB, `SELECT id, title, status, tool, due_at, updated_at FROM tasks WHERE status = 'planned' AND due_at >= ? AND due_at < ? ORDER BY due_at`, iso(end), iso(end2)))
    tomorrow.push({ key: `task:${t.id}`, title: t.title, at: t.due_at, source: '작업함', replannable: false, external: false });

  const deadlines: EveningItemDto[] = (await upcoming(env, now, 3).catch(() => []))
    .filter((u) => u.type !== 'price')
    .map((u) => ({ key: `life:${u.ref}`, title: `${u.title} ${u.label}`, at: u.date, source: '생활 장부', replannable: false, external: false }));

  for (const s of plan?.sources ?? []) if (s.state !== 'ok') errors.push({ source: s.label, text: s.state === 'stale' ? `오늘 데이터 아님(마지막 갱신 ${s.updatedAt ? s.updatedAt.slice(5, 16).replace('T', ' ') : '모름'})` : s.state === 'disconnected' ? '연결 안 됨' : (s.note ?? '데이터 없음') });

  return { day, planned, done, remaining, tomorrow, deadlines, errors };
}

interface Row {
  day: string;
  json: string;
  created_at: string;
  updated_at: string;
}

export async function getEvening(env: Env, day: string): Promise<EveningReviewDto | null> {
  const r = await first<Row>(env.DB, `SELECT * FROM evening_reviews WHERE day = ?`, day);
  return r ? { ...(JSON.parse(r.json) as EveningReviewDto), createdAt: r.created_at, updatedAt: r.updated_at } : null;
}

/** 만들거나 다시 만든다(같은 날은 같은 줄). 이미 다시 계획한 결과는 유지 */
export async function generateEvening(env: Env, deps: AppDeps): Promise<{ review: EveningReviewDto; created: boolean }> {
  const now = deps.now();
  const built = await buildEvening(env, deps);
  const prev = await getEvening(env, built.day);
  const review: EveningReviewDto = { ...built, replanned: prev?.replanned ?? {}, createdAt: prev?.createdAt ?? now.toISOString(), updatedAt: now.toISOString() };
  await run(env.DB, `INSERT INTO evening_reviews (day, json, created_at, updated_at) VALUES (?,?,?,?) ON CONFLICT(day) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`, built.day, JSON.stringify(review), review.createdAt, review.updatedAt);
  return { review, created: !prev };
}

export class ReplanError extends Error {}

/**
 * 고른 항목만 내일로. 내부 알림: 같은 시각으로 하루 뒤(실패한 것은 새 알림), 캘린더: 일정 변경 승인 카드.
 * 같은 키를 다시 보내면 앞 결과를 돌려준다.
 */
export async function replanEvening(env: Env, deps: AppDeps, settings: SettingsDto, day: string, keys: string[]): Promise<EveningReviewDto> {
  const now = deps.now();
  const review = await getEvening(env, day);
  if (!review) throw new ReplanError('그날 저녁 정리가 없어요. 먼저 만들어 주세요.');
  const allowed = new Map(review.remaining.filter((r) => r.replannable).map((r) => [r.key, r]));
  for (const key of keys) {
    if (review.replanned[key]) continue;
    const item = allowed.get(key);
    if (!item) throw new ReplanError(`다시 계획할 수 없는 항목이에요: ${key}`);
    // 정리한 날의 다음 날, 원래 시각(시각이 없으면 09:00). 며칠 밀린 실패 알림도 '내일'로 — 이미 지난 날로 옮기지 않는다
    const [ry, rm, rd] = day.split('-').map(Number) as [number, number, number];
    const plusDay = (iso: string | null) => {
      const k = iso ? kstParts(new Date(iso)) : { h: 9, min: 0 };
      return fromKst(ry, rm, rd + 1, k.h, k.min);
    };
    if (key.startsWith('task:')) {
      const id = key.slice(5);
      const t = await first<{ status: string; due_at: string | null; title: string; plan_json: string }>(env.DB, `SELECT status, due_at, title, plan_json FROM tasks WHERE id = ?`, id);
      if (!t) throw new ReplanError('작업이 이미 없어요.');
      const at = plusDay(t.due_at);
      if (t.status === 'planned') {
        await run(env.DB, `UPDATE tasks SET due_at = ?, updated_at = ? WHERE id = ? AND status = 'planned'`, at.toISOString(), now.toISOString(), id);
        review.replanned[key] = { kind: 'moved', taskId: id, at: at.toISOString() };
      } else {
        const args = JSON.parse(t.plan_json) as Record<string, unknown>;
        const nid = await createTask(env.DB, now, { title: t.title, status: 'planned', risk: 'A1', tool: 'reminder', args, what: '저녁 정리에서 내일로 다시 잡음', where: '나에게(웹 푸시·카톡)', reversible: '작업함에서 취소 가능', dueAt: at.toISOString() });
        review.replanned[key] = { kind: 'moved', taskId: nid, at: at.toISOString() };
      }
    } else if (key.startsWith('cal:')) {
      const at = plusDay(item.at);
      // 외부 변경은 승인 카드(일반 대화와 같은 정책 경로)
      const { proposeApproval } = await import('../agent/loop');
      const ev = (await listEvents(env, deps, new Date(item.at ?? now), new Date(new Date(item.at ?? now).getTime() + 60_000)).catch(() => [])).find((e) => `cal:${e.id}` === key);
      const dur = ev ? new Date(ev.end).getTime() - new Date(ev.start).getTime() : 3600_000;
      const taskId = await proposeApproval(env, deps, settings, 'calendar_update', { query: item.title, eventId: key.slice(4), start: at.toISOString(), end: new Date(at.getTime() + dur).toISOString(), allDay: false });
      if (!taskId) throw new ReplanError('일정 변경 카드를 만들지 못했어요(캘린더 연결·대상 확인).');
      review.replanned[key] = { kind: 'card', taskId, at: at.toISOString() };
    }
  }
  review.updatedAt = now.toISOString();
  await run(env.DB, `UPDATE evening_reviews SET json = ?, updated_at = ? WHERE day = ?`, JSON.stringify(review), review.updatedAt, day);
  return review;
}

/** Agenda: 오늘 정리 시각이 지났고 아직 안 만들었으면 지금, 아니면 다음 시각 */
export async function nextEveningAt(env: Env, now: Date): Promise<number> {
  const p = await getEveningPrefs(env);
  if (!p.on) return Infinity;
  const at = eveningAt(now, p.time);
  const made = await first<{ day: string }>(env.DB, `SELECT day FROM evening_reviews WHERE day = ?`, kstDay(now));
  if (now >= at) return made ? eveningAt(new Date(now.getTime() + 86400_000), p.time).getTime() : now.getTime();
  return at.getTime();
}
