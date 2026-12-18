// R50-04 행동 관찰: 기본 꺼짐. 켜면 "평일 어느 시간대에 어떤 종류의 요청을 했나"만 센다(말 원문은 남기지 않음).
// 서로 다른 평일 N일(기본 3) 반복이면 제안 → 사용자가 확인해야 장기 기억으로. 민감한 종류(돈·건강·기억 내용 등)는 세지 않는다.
import { DEFAULT_OBSERVE_PREFS, type ObservationDto, type ObservePrefsDto } from '../../../shared/personal';
import type { Env } from '../env';
import { all, first, run } from '../lib/db';
import { featureOn } from '../lib/features';
import { getSetting, putSetting } from '../lib/kv';
import { kstDay, kstParts, newId } from '../lib/time';
import { createMemory } from '../agent/repo';

const PREFS_KEY = 'personal.observe';
/** 세는 요청 종류(민감하지 않은 것만) */
export const OBSERVABLE: Record<string, string> = {
  briefing: '브리핑 확인',
  daily_plan: '오늘 계획 확인',
  weather: '날씨 확인',
  calendar_list: '일정 확인',
  calendar_free: '빈 시간 확인',
  workflow_status: '자동화 상태 확인',
  hq: 'HQ 상태 확인',
  changes: '변화 확인',
  situation_check: '챙길 것 확인',
  routine_list: '루틴 확인',
};

export async function getObservePrefs(env: Env): Promise<ObservePrefsDto> {
  return { ...DEFAULT_OBSERVE_PREFS, ...(await getSetting<Partial<ObservePrefsDto>>(env.DB, PREFS_KEY, {})) };
}
export async function putObservePrefs(env: Env, now: Date, p: Partial<ObservePrefsDto>): Promise<ObservePrefsDto> {
  const next = { ...(await getObservePrefs(env)), ...p };
  await putSetting(env.DB, PREFS_KEY, next, now);
  return next;
}

const hourLabel = (h: number) => (h < 12 ? `오전 ${h === 0 ? 12 : h}시` : `오후 ${h === 12 ? 12 : h - 12}시`);
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

interface Row {
  id: string;
  key: string;
  kind: string;
  label: string;
  count: number;
  days_json: string;
  evidence: string;
  first_at: string;
  last_at: string;
  status: ObservationDto['status'];
  memory_id: string | null;
  expires_at: string;
}
const toDto = (r: Row, prefs: ObservePrefsDto): ObservationDto => {
  const days = JSON.parse(r.days_json) as string[];
  return { id: r.id, label: r.label, kind: 'routine_intent', count: r.count, days, firstAt: r.first_at, lastAt: r.last_at, status: r.status, evidence: r.evidence, criterion: `서로 다른 평일 ${prefs.minDays}일 이상 반복이면 제안(지금 ${days.length}일)`, expiresAt: r.expires_at, memoryId: r.memory_id };
};

/** 대화 한 번(규칙으로 해석된 요청)을 센다. 꺼져 있으면 아무것도 남기지 않는다 */
export async function observeTurn(env: Env, now: Date, intent: string | null): Promise<void> {
  if (!intent || !(intent in OBSERVABLE)) return;
  if (!(await featureOn(env.DB, 'personal').catch(() => false))) return;
  const prefs = await getObservePrefs(env);
  if (!prefs.on) return;
  const k = kstParts(now);
  if (k.dow === 0 || k.dow === 6) return; // 평일만
  const key = `${intent}@${k.h}`;
  const day = kstDay(now);
  const label = `평일 ${hourLabel(k.h)}쯤 ${OBSERVABLE[intent]}`;
  const exp = new Date(now.getTime() + prefs.expireDays * 86400_000).toISOString();
  const cur = await first<Row>(env.DB, `SELECT * FROM observations WHERE key = ?`, key);
  if (!cur) {
    await run(env.DB, `INSERT INTO observations (id, key, kind, label, count, days_json, evidence, first_at, last_at, status, expires_at) VALUES (?,?,?,?,1,?,?,?,?,'watching',?)`, newId('ob'), key, 'routine_intent', label, JSON.stringify([day]), `${md(day)} ${OBSERVABLE[intent]}`, now.toISOString(), now.toISOString(), exp);
    return;
  }
  if (cur.status === 'rejected' || cur.status === 'confirmed') {
    await run(env.DB, `UPDATE observations SET count = count + 1, last_at = ? WHERE id = ?`, now.toISOString(), cur.id);
    return;
  }
  const days = [...new Set([...(JSON.parse(cur.days_json) as string[]), day])].slice(-14);
  const status = days.length >= prefs.minDays ? 'proposed' : 'watching';
  const evidence = `${days.map(md).join(', ')} — 같은 시간대(${hourLabel(k.h)})에 ${OBSERVABLE[intent]}`;
  await run(env.DB, `UPDATE observations SET count = count + 1, days_json = ?, evidence = ?, last_at = ?, status = ?, expires_at = ? WHERE id = ?`, JSON.stringify(days), evidence, now.toISOString(), status, exp, cur.id);
}

export async function listObservations(env: Env): Promise<ObservationDto[]> {
  const prefs = await getObservePrefs(env);
  return (await all<Row>(env.DB, `SELECT * FROM observations ORDER BY CASE status WHEN 'proposed' THEN 0 WHEN 'watching' THEN 1 WHEN 'confirmed' THEN 2 ELSE 3 END, last_at DESC`)).map((r) => toDto(r, prefs));
}

export class ObserveError extends Error {}

/** 확인: 그때서야 장기 기억으로(사용자가 확인한 선호). label 을 고쳐서 확인할 수 있다 */
export async function confirmObservation(env: Env, now: Date, id: string, label?: string): Promise<ObservationDto> {
  const r = await first<Row>(env.DB, `SELECT * FROM observations WHERE id = ?`, id);
  if (!r) throw new ObserveError('없는 관찰이에요.');
  if (r.status === 'confirmed') return toDto(r, await getObservePrefs(env));
  const text = (label?.trim() || r.label).slice(0, 120);
  const m = await createMemory(env.DB, now, 'preference', `${text}(관찰 후 확인)`, 'user_confirmed', false, { category: 'habit', expiresAt: null });
  await run(env.DB, `UPDATE observations SET status = 'confirmed', label = ?, memory_id = ? WHERE id = ?`, text, m.id, id);
  return toDto((await first<Row>(env.DB, `SELECT * FROM observations WHERE id = ?`, id))!, await getObservePrefs(env));
}
export async function rejectObservation(env: Env, id: string): Promise<boolean> {
  return (await run(env.DB, `UPDATE observations SET status = 'rejected' WHERE id = ?`, id)).meta.changes > 0;
}
export async function deleteObservation(env: Env, id: string): Promise<boolean> {
  return (await run(env.DB, `DELETE FROM observations WHERE id = ?`, id)).meta.changes > 0;
}
/** 초기화: 관찰 기록을 모두 지운다(확인해서 기억으로 옮긴 것은 기억 화면에서 따로 지운다) */
export async function resetObservations(env: Env): Promise<number> {
  return (await run(env.DB, `DELETE FROM observations`)).meta.changes;
}
export async function pruneObservations(env: Env, now: Date): Promise<void> {
  await run(env.DB, `DELETE FROM observations WHERE status != 'confirmed' AND expires_at < ?`, now.toISOString());
}
