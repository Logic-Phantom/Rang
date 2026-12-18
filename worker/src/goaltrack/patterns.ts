// R60-02 반복 문제: 같은 서비스·작업·정규화한 실패 단계끼리 묶고, 연기·무시는 사용자가 실제로 누른 것만 센다.
// 마지막 실패 뒤에 성공했으면 해결된 사례다(미해결로 다시 제안하지 않음).
import type { AlertPriority } from '../../../shared/alerts';
import { durKo } from '../../../shared/goaltrack';
import type { PatternsDto, PreferenceConflictDto, RepeatBehaviorDto, RepeatFailureDto } from '../../../shared/goaltrack';
import { getMemory, updateMemory } from '../agent/repo';
import { getTool } from '../agent/tools/registry';
import { KIND_LABEL } from '../alerts/policy';
import { setKindPref } from '../alerts/store';
import type { AppDeps, Env } from '../env';
import { all, first, run } from '../lib/db';
import { getSetting, putSetting } from '../lib/kv';
import { fmtKst, kstDay } from '../lib/time';
import { rejectObservation } from '../personal/observe';
import { GoalTrackError } from './track';

const DAY = 86400_000;
const WINDOW_DAYS = 90;
const KEPT = 'patterns.kept';
const REPEAT = 2;
const CONFLICT_MIN = 3;

/** 실패 설명 → 비교할 수 있는 단계 이름. 번호·해시·버전·시각처럼 매번 바뀌는 것을 뺀다 */
export function normalizeStage(error: string | null, status = 'failed'): string {
  const e = error ?? '';
  const named = /단계 [“"](.+?)[”"]/.exec(e)?.[1] ?? /작업 [“"](.+?)[”"]/.exec(e)?.[1];
  let base = named ?? e;
  if (!named) {
    if (status === 'timed_out' || /시간\s*초과|timeout|timed out/i.test(e)) base = '시간 초과';
    else if (/\b(401|403)\b|인증|권한|로그인/.test(e)) base = '인증·권한';
    else if (/\b(429|5\d\d)\b/.test(e)) base = '서비스 응답 오류';
    else if (/네트워크|fetch failed|ECONN/i.test(e)) base = '연결 오류';
  }
  return (
    base
      .replace(/https?:\/\/\S+/g, '')
      .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/gi, '')
      .replace(/v?\d+([.:_-]\d+)*/g, '')
      .replace(/[()[\]{}#@“”"']/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60) || '단계 확인 불가'
  );
}

export interface RunEvent {
  group: string;
  service: string;
  task: string;
  at: string;
  ok: boolean;
  stage: string;
}

/** 시간순 사건 → 묶음. 같은 작업의 성공이 그 전 실패를 닫는다 */
export function groupFailures(evs: RunEvent[]): RepeatFailureDto[] {
  const groups = new Map<string, { group: string; dto: RepeatFailureDto; open: string | null; rec: number[] }>();
  for (const e of [...evs].sort((a, b) => a.at.localeCompare(b.at))) {
    if (e.ok) {
      for (const g of groups.values()) {
        if (g.group !== e.group || !g.open) continue;
        g.rec.push((new Date(e.at).getTime() - new Date(g.open).getTime()) / 60_000);
        g.open = null;
        g.dto.recoveredAt = e.at;
      }
      continue;
    }
    const key = `${e.group}|${e.stage}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { group: e.group, open: null, rec: [], dto: { key, service: e.service, task: e.task, stage: e.stage, count: 0, firstAt: e.at, lastAt: e.at, recoveredAt: null, avgRecoveryMin: null, unresolved: true } }));
    g.dto.count++;
    g.dto.lastAt = e.at;
    g.dto.recoveredAt = null;
    g.open ??= e.at;
  }
  return [...groups.values()].map(({ dto, open, rec }) => ({ ...dto, unresolved: !!open, avgRecoveryMin: rec.length ? Math.round(rec.reduce((a, b) => a + b, 0) / rec.length) : null }));
}

async function runEvents(env: Env, since: string): Promise<{ evs: RunEvent[]; unknown: number }> {
  // 시간순 상한이 최근 기록을 자르지 않도록 최신부터 읽는다(묶을 때 다시 시간순)
  const wf = await all<{ workflow_id: string; workflow_name: string; status: string; error_message: string | null; at: string }>(env.DB, `SELECT workflow_id, workflow_name, status, error_message, COALESCE(completed_at, updated_at) AS at FROM workflow_executions WHERE status IN ('completed','failed','timed_out','unknown') AND requested_at >= ? ORDER BY requested_at DESC LIMIT 1000`, since);
  const known = wf.filter((r) => r.status !== 'unknown');
  const evs: RunEvent[] = known.map((r) => ({ group: `github|${r.workflow_id}`, service: 'GitHub', task: r.workflow_name, at: r.at, ok: r.status === 'completed', stage: r.status === 'completed' ? '' : normalizeStage(r.error_message, r.status) }));
  // 랭 작업 단계(활동 기록 90일). 자동 재시도도 실패 한 번으로 세고, 사용자가 누른 재시도는 실패가 아니다
  const act = await all<{ kind: string; tool: string; summary: string; at: string }>(env.DB, `SELECT kind, tool, summary, at FROM activity_log WHERE tool IS NOT NULL AND at >= ? AND (kind IN ('step_failed','task_failed','step_done') OR (kind = 'step_retry' AND actor = 'system')) ORDER BY at DESC LIMIT 2000`, since);
  for (const a of act) {
    const ok = a.kind === 'step_done';
    evs.push({ group: `rang|${a.tool}`, service: '랭 작업', task: getTool(a.tool)?.label ?? a.tool, at: a.at, ok, stage: ok ? '' : normalizeStage(a.summary.replace(/^.*?(?: — |\): )/, '')) });
  }
  return { evs, unknown: wf.length - known.length };
}

interface Agg {
  n: number;
  a: string;
  b: string;
}
async function behaviors(env: Env, since: string): Promise<RepeatBehaviorDto[]> {
  const out: RepeatBehaviorDto[] = [];
  const add = (kind: RepeatBehaviorDto['kind'], key: string, label: string, r: Agg) => {
    if (r.n >= REPEAT) out.push({ key: `${kind}:${key}`, kind, label, count: r.n, firstAt: r.a, lastAt: r.b });
  };
  // 알림 미루기: 누른 기록(이 기능부터 남긴다)
  for (const r of await all<Agg & { target: string }>(env.DB, `SELECT target, COUNT(*) AS n, MIN(at) AS a, MAX(at) AS b FROM audit_log WHERE action = 'alert.snooze' AND at >= ? GROUP BY target`, since)) add('postpone', `alert:${r.target}`, `${KIND_LABEL[r.target] ?? r.target} 알림 미루기`, r);
  // 작업 멈춤·나중에(아직 안 끝난 것만)
  for (const r of await all<Agg & { id: string; title: string }>(env.DB, `SELECT t.id, t.title, COUNT(*) AS n, MIN(l.at) AS a, MAX(l.at) AS b FROM activity_log l JOIN agent_tasks t ON t.id = l.task_id WHERE l.kind = 'task_paused' AND l.actor = 'user' AND l.at >= ? AND t.status NOT IN ('completed','cancelled') GROUP BY t.id, t.title`, since)) add('postpone', `task:${r.id}`, `작업 “${r.title}” 멈추기`, r);
  // 승인해서 실제로 시각이 바뀐 일정만, 같은 일정끼리
  for (const r of await all<Agg & { ev: string | null; what: string }>(env.DB, `SELECT json_extract(plan_json, '$.eventId') AS ev, MAX(what) AS what, COUNT(*) AS n, MIN(updated_at) AS a, MAX(updated_at) AS b FROM tasks WHERE tool = 'calendar_update' AND status = 'done' AND json_extract(plan_json, '$.start') IS NOT NULL AND updated_at >= ? GROUP BY ev`, since)) if (r.ev) add('postpone', `event:${r.ev}`, `일정 “${/“(.+?)”/.exec(r.what)?.[1] ?? '이름 없음'}” 시각 바꾸기`, r);
  // 알림 무시: “무시”로 닫은 것만(아직 안 본 것은 무시로 세지 않는다)
  for (const r of await all<Agg & { kind: string }>(env.DB, `SELECT kind, COUNT(*) AS n, MIN(last_at) AS a, MAX(last_at) AS b FROM alert_items WHERE status = 'dismissed' AND last_at >= ? GROUP BY kind`, since).catch(() => [])) add('ignore', r.kind, `${KIND_LABEL[r.kind] ?? r.kind} 알림 무시`, r);
  return out.sort((x, y) => y.count - x.count).slice(0, 12);
}

// ---------------- 선호와 최근 행동 ----------------
interface ObsRow {
  id: string;
  key: string;
  label: string;
  count: number;
  days_json: string;
  first_at: string;
  last_at: string;
  status: string;
  memory_id: string | null;
}
const span = (a: string, b: string) => `${kstDay(new Date(a))}~${kstDay(new Date(b))}`;
const LOUD: AlertPriority[] = ['P0', 'P1', 'P2'];

async function conflictsOf(env: Env): Promise<PreferenceConflictDto[]> {
  const kept = await getSetting<Record<string, string>>(env.DB, KEPT, {});
  const out: PreferenceConflictDto[] = [];
  // 1) 확인한 습관과 다른 시간대가 새로 반복됨(새 습관이 시작된 뒤로 옛 습관은 나오지 않음)
  const obs = await all<ObsRow>(env.DB, `SELECT * FROM observations WHERE status IN ('confirmed','proposed')`).catch(() => [] as ObsRow[]);
  const intent = (o: ObsRow) => o.key.split('@')[0];
  for (const c of obs.filter((o) => o.status === 'confirmed' && o.memory_id)) {
    const n = obs.find((o) => o.status === 'proposed' && intent(o) === intent(c) && o.first_at > c.last_at);
    if (!n || !(await getMemory(env.DB, c.memory_id!))) continue;
    out.push({ key: `habit:${c.id}:${n.id}`, title: '확인한 습관과 최근 행동이 달라요', before: `${c.label} · ${c.count}번 · ${span(c.first_at, c.last_at)}`, after: `${n.label} · ${(JSON.parse(n.days_json) as string[]).length}일 · ${span(n.first_at, n.last_at)}`, ask: `기억을 “${n.label}”로 바꿀까요?`, changeLabel: '기억 바꾸기' });
  }
  // 2) 직접 높게 정한 알림을 그 뒤로 계속 무시함(한 번도 처리하지 않았을 때만)
  const prefs = await all<{ kind: string; priority: AlertPriority; updated_at: string }>(env.DB, `SELECT kind, priority, updated_at FROM alert_prefs WHERE muted = 0 AND priority IS NOT NULL`).catch(() => []);
  for (const p of prefs.filter((x) => LOUD.includes(x.priority))) {
    const key = `alert:${p.kind}`;
    const since = kept[key] && kept[key]! > p.updated_at ? kept[key]! : p.updated_at;
    const r = await first<{ ig: number | null; ok: number | null; a: string | null; b: string | null }>(env.DB, `SELECT SUM(status = 'dismissed') AS ig, SUM(status = 'handled') AS ok, MIN(last_at) AS a, MAX(last_at) AS b FROM alert_items WHERE kind = ? AND last_at > ? AND status IN ('dismissed','handled')`, p.kind, since);
    if (!r || (r.ig ?? 0) < CONFLICT_MIN || r.ok) continue;
    out.push({ key, title: `${KIND_LABEL[p.kind] ?? p.kind} 알림 중요도와 최근 행동이 달라요`, before: `중요도 ${p.priority}로 정함 · ${fmtKst(new Date(p.updated_at))}`, after: `그 뒤 ${r.ig}번 모두 무시 · ${span(r.a!, r.b!)}`, ask: '중요도를 P3로 낮출까요?', changeLabel: 'P3로 낮추기' });
  }
  return out.slice(0, 5);
}

export async function getPatterns(env: Env, deps: AppDeps): Promise<PatternsDto> {
  const since = new Date(deps.now().getTime() - WINDOW_DAYS * DAY).toISOString();
  const { evs, unknown } = await runEvents(env, since);
  const failures = groupFailures(evs)
    .filter((f) => f.count >= REPEAT)
    .sort((a, b) => Number(b.unresolved) - Number(a.unresolved) || b.lastAt.localeCompare(a.lastAt))
    .slice(0, 12);
  return { since: kstDay(new Date(since)), failures, unknownRuns: unknown, behaviors: await behaviors(env, since), conflicts: await conflictsOf(env) };
}

/** 선호 충돌 결정. 사용자가 고르기 전에는 아무것도 바꾸지 않는다 */
export async function decideConflict(env: Env, deps: AppDeps, key: string, choice: 'change' | 'keep'): Promise<PatternsDto> {
  const now = deps.now();
  if (!(await conflictsOf(env)).some((x) => x.key === key)) throw new GoalTrackError('근거가 바뀌어 이 질문은 더 이상 맞지 않아요.');
  const [type, a, b] = key.split(':') as [string, string, string | undefined];
  if (type === 'alert') {
    if (choice === 'change') await setKindPref(env, now, a, { priority: 'P3' });
    else await putSetting(env.DB, KEPT, { ...(await getSetting<Record<string, string>>(env.DB, KEPT, {})), [key]: now.toISOString() }, now);
  } else if (choice === 'keep') await rejectObservation(env, b!);
  else {
    const old = (await first<ObsRow>(env.DB, `SELECT * FROM observations WHERE id = ?`, a))!;
    const next = (await first<ObsRow>(env.DB, `SELECT * FROM observations WHERE id = ?`, b!))!;
    const m = (await getMemory(env.DB, old.memory_id!))!;
    // 기억 하나를 고친다(둘 다 남기면 서로 다른 선호가 된다). 새 관찰이 그 기억을 이어받는다
    await updateMemory(env.DB, now, m.id, { kind: m.kind, text: `${next.label}(관찰 후 확인)`, pinned: m.pinned });
    await run(env.DB, `UPDATE observations SET status = 'rejected', memory_id = NULL WHERE id = ?`, old.id);
    await run(env.DB, `UPDATE observations SET status = 'confirmed', memory_id = ? WHERE id = ?`, m.id, next.id);
  }
  return getPatterns(env, deps);
}

export function patternsText(p: PatternsDto): string {
  const d = (iso: string) => fmtKst(new Date(iso));
  const out: string[] = [];
  const open = p.failures.filter((f) => f.unresolved);
  const fixed = p.failures.filter((f) => !f.unresolved);
  if (open.length) out.push('아직 해결 안 된 반복 실패', ...open.slice(0, 5).map((f) => `— ${f.service} ${f.task} · ${f.stage}: ${f.count}번, 처음 ${d(f.firstAt)}, 최근 ${d(f.lastAt)}`));
  if (fixed.length) out.push('해결된 것', ...fixed.slice(0, 3).map((f) => `— ${f.service} ${f.task} · ${f.stage}: ${f.count}번, 복구까지 평균 ${durKo(f.avgRecoveryMin ?? 0)}`));
  if (p.behaviors.length) out.push('직접 미루거나 무시한 것', ...p.behaviors.slice(0, 4).map((b) => `— ${b.label} ${b.count}번 (${span(b.firstAt, b.lastAt)})`));
  for (const c of p.conflicts) out.push(`${c.title}: ${c.before} → ${c.after}. ${c.ask}`);
  if (!out.length) out.push(`${p.since}부터 두 번 넘게 반복된 문제가 없어요.`);
  if (p.unknownRuns) out.push(`결과를 확인하지 못한 실행 ${p.unknownRuns}건은 세지 않았어요.`);
  return out.join('\n');
}
