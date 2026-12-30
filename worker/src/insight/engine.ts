// R50-01 상황 판단 엔진: 규칙 후보 → 정렬(임박한 기한·피해 가능성 → 사용자 우선순위 → 시간순) → 저장.
// - dedupe_key(규칙+대상)마다 열린 줄 하나. 근거 버전(version_key)이 바뀌면 같은 줄을 다시 계산해 고친다.
// - 이번 계산에서 더 나오지 않으면(해제 조건 충족) released.
// - 거절은 조건(규칙+대상+버전) 단위로 30일 억제. 하루 새 후보 수 제한, 오늘 화면은 상위 3개.
import { DEFAULT_INSIGHT_PREFS, INSIGHT_RULE_LABEL, INSIGHT_RULES, type InsightDto, type InsightListDto, type InsightPrefsDto, type InsightRuleId } from '../../../shared/insight';
import type { AppDeps, Env } from '../env';
import { all, first, run } from '../lib/db';
import { getSetting, putSetting } from '../lib/kv';
import { kstDay, newId } from '../lib/time';
import { loadBrief } from '../connectors/morningbrief';
import { CalendarNotConnected, listEvents } from '../connectors/gcal';
import { listDates, listLife, listPrice } from '../life/store';
import { listGoals } from '../proactive/goals';
import { RULES, type Cand, type Sources } from './rules';

export const INSIGHT_PREFS_KEY = 'insight.prefs';
export const DISMISS_SUPPRESS_MS = 30 * 86400_000;
const D = 86400_000;

export async function getInsightPrefs(env: Env): Promise<InsightPrefsDto> {
  const s = await getSetting<Partial<InsightPrefsDto>>(env.DB, INSIGHT_PREFS_KEY, {});
  return { ...DEFAULT_INSIGHT_PREFS, ...s, rules: { ...(s.rules ?? {}) }, ruleOrder: s.ruleOrder?.length ? s.ruleOrder : DEFAULT_INSIGHT_PREFS.ruleOrder };
}
export async function putInsightPrefs(env: Env, now: Date, patch: Partial<InsightPrefsDto>): Promise<InsightPrefsDto> {
  const cur = await getInsightPrefs(env);
  const order = patch.ruleOrder ? [...new Set([...patch.ruleOrder.filter((r) => (INSIGHT_RULES as readonly string[]).includes(r)), ...INSIGHT_RULES])] : cur.ruleOrder;
  const next: InsightPrefsDto = { ...cur, ...patch, ruleOrder: order, rules: { ...cur.rules, ...(patch.rules ?? {}) }, maxPerDay: Math.max(0, Math.min(20, patch.maxPerDay ?? cur.maxPerDay)) };
  await putSetting(env.DB, INSIGHT_PREFS_KEY, next, now);
  return next;
}

/** 지연 로더: 규칙이 부를 때 한 번만 읽는다 */
export function makeSources(env: Env, deps: AppDeps, now: Date, prepMinutes: number | null): Sources & { used: Set<string> } {
  const used = new Set<string>();
  const memo = <T>(name: string, f: () => Promise<T>) => {
    let p: Promise<T> | null = null;
    return () => {
      used.add(name);
      return (p ??= f());
    };
  };
  return {
    now,
    used,
    prepMinutes,
    events: memo('calendar', async () => {
      try {
        return { ok: true, events: await listEvents(env, deps, new Date(now.getTime() - 3600_000), new Date(now.getTime() + 3 * D)), note: null };
      } catch (e) {
        return { ok: false, events: [], note: e instanceof CalendarNotConnected ? { not_configured: '연결 설정 안 됨', not_connected: '연결 안 됨', reauth: '연결 만료, 설정에서 다시 연결해 주세요' }[e.reason] : (e as Error).message.slice(0, 120) };
      }
    }),
    brief: memo('brief', () => loadBrief(env, deps)),
    life: memo('life', () => listLife(env)),
    dates: memo('dates', () => listDates(env, now).catch(() => [])),
    openTasks: memo('tasks', async () => {
      const a = await all<{ id: string; title: string; status: string; updated_at: string; due_at: string | null }>(env.DB, `SELECT id, title, status, updated_at, due_at FROM tasks WHERE status IN ('planned','awaiting_approval','failed') ORDER BY updated_at DESC LIMIT 100`);
      const b = await all<{ id: string; title: string; status: string; last_activity_at: string }>(env.DB, `SELECT id, title, status, last_activity_at FROM agent_tasks WHERE status NOT IN ('completed','cancelled','failed') LIMIT 50`).catch(() => []);
      return [...a.map((t) => ({ id: t.id, title: t.title, status: t.status, updatedAt: t.updated_at, dueAt: t.due_at })), ...b.map((t) => ({ id: t.id, title: t.title, status: t.status, updatedAt: t.last_activity_at, dueAt: null }))];
    }),
    prices: memo('price', () => listPrice(env, now)),
    failedRuns: memo('workflows', async () => {
      const since = new Date(now.getTime() - D).toISOString();
      const a = await all<{ execution_id: string; workflow_id: string; workflow_name: string; updated_at: string }>(env.DB, `SELECT execution_id, workflow_id, workflow_name, updated_at FROM workflow_executions WHERE status IN ('failed','timed_out') AND updated_at >= ? ORDER BY updated_at DESC LIMIT 20`, since);
      const b = await all<{ id: string; source: string; title: string; detected_at: string }>(env.DB, `SELECT id, source, title, detected_at FROM change_events WHERE source LIKE 'workflow:%' AND kind LIKE 'run_%' AND kind != 'run_completed' AND detected_at >= ? ORDER BY detected_at DESC LIMIT 20`, since);
      return [...a.map((x) => ({ id: x.execution_id, key: x.workflow_id, name: x.workflow_name, at: x.updated_at })), ...b.map((x) => ({ id: x.id, key: x.source.slice('workflow:'.length), name: x.title, at: x.detected_at }))];
    }),
    goals: memo('goals', async () => {
      const gs = await listGoals(env.DB, { statuses: ['active'] });
      const lp = new Map((await all<{ id: string; last_progress_at: string | null }>(env.DB, `SELECT id, last_progress_at FROM goals WHERE status = 'active'`)).map((r) => [r.id, r.last_progress_at]));
      return gs.map((g) => ({ ...g, lastProgressAt: lp.get(g.id) ?? null }));
    }),
  };
}

const IMPACT = { high: 0, medium: 1, low: 2 } as const;
/** 임박(24시간·3일·그 밖) → 피해 가능성 → 사용자 우선순위 → 기한 시각 */
export function rankCands(cands: Cand[], now: Date, order: InsightRuleId[]): Cand[] {
  const bucket = (c: Cand) => {
    if (!c.deadline) return 2;
    const left = new Date(c.deadline).getTime() - now.getTime();
    return left <= D ? 0 : left <= 3 * D ? 1 : 2;
  };
  const pri = (r: InsightRuleId) => {
    const i = order.indexOf(r);
    return i < 0 ? 99 : i;
  };
  return [...cands].sort((a, b) => bucket(a) - bucket(b) || IMPACT[a.impact] - IMPACT[b.impact] || pri(a.ruleId) - pri(b.ruleId) || (a.deadline ?? '9').localeCompare(b.deadline ?? '9'));
}

const versionOf = (c: Cand) => c.evidence.map((e) => `${e.type}:${e.id}@${e.version}`).sort().join('|');

interface Row {
  id: string;
  rule_id: string;
  dedupe_key: string;
  version_key: string;
  json: string;
  status: InsightDto['status'];
  created_at: string;
}
const toDto = (r: Row, order: number): InsightDto => ({ ...(JSON.parse(r.json) as Omit<InsightDto, 'id' | 'status' | 'order'>), id: r.id, status: r.status, order });

export interface ComputeResult extends InsightListDto {
  /** 이번에 읽은 원천(필요한 것만 읽었는지 확인용) */
  read: string[];
  created: number;
  updated: number;
  released: number;
}

/** rules 를 주면 그 규칙만 계산하고 그 규칙의 줄만 해제 판단한다(요청 범위) */
export async function computeInsights(env: Env, deps: AppDeps, opts: { rules?: InsightRuleId[] } = {}): Promise<ComputeResult> {
  const now = deps.now();
  const prefs = await getInsightPrefs(env);
  const notes: string[] = [];
  const wanted = (opts.rules ?? [...INSIGHT_RULES]).filter((r) => prefs.rules[r] !== false);
  const src = makeSources(env, deps, now, prefs.prepMinutes);
  const cands: Cand[] = [];
  const ok = new Set<InsightRuleId>();
  for (const r of wanted) {
    try {
      cands.push(...(await RULES[r](src)));
      ok.add(r);
    } catch (e) {
      notes.push(`${INSIGHT_RULE_LABEL[r]}: 계산하지 못했어요(${(e as Error).message.slice(0, 80)})`);
    }
  }
  const cal = src.used.has('calendar') ? await src.events() : null;
  if (cal && !cal.ok) notes.push(`캘린더를 읽지 못해 일정이 필요한 판단은 건너뛰었어요(${cal.note ?? '미연결'}).`);

  const brief = src.used.has('brief') ? await src.brief() : null;
  if (brief && !Object.values(brief.services).some((s) => s?.fresh && !s.digestEmpty)) notes.push('오늘 아침 브리핑 자료를 읽지 못해 날씨·고정비 판단은 빠졌어요.');

  const ranked = rankCands(cands, now, prefs.ruleOrder);
  const seen = new Set<string>();
  let created = 0;
  let updated = 0;
  const startOfDay = new Date(`${kstDay(now)}T00:00:00+09:00`).toISOString();
  let budget = Math.max(0, prefs.maxPerDay - ((await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM insights WHERE created_at >= ?`, startOfDay))?.n ?? 0));
  for (const c of ranked) {
    const dedupeKey = `${c.ruleId}:${c.target}`;
    const versionKey = versionOf(c);
    seen.add(dedupeKey);
    const condition = `${dedupeKey}#${versionKey}`;
    const dismissed = await first<{ dismissed_at: string }>(env.DB, `SELECT dismissed_at FROM insight_dismissals WHERE condition_key = ? AND dismissed_at >= ?`, condition, new Date(now.getTime() - DISMISS_SUPPRESS_MS).toISOString());
    if (dismissed) continue;
    const body: Omit<InsightDto, 'id' | 'status' | 'order'> = { ruleId: c.ruleId, ruleLabel: INSIGHT_RULE_LABEL[c.ruleId], title: c.title, facts: c.facts, finding: c.finding, evidence: c.evidence, asOf: now.toISOString(), impact: c.impact, deadline: c.deadline, uncertainty: c.uncertainty, action: c.action, release: c.release, dedupeKey, versionKey };
    const open = await first<Row>(env.DB, `SELECT * FROM insights WHERE dedupe_key = ? AND status = 'open'`, dedupeKey);
    if (open) {
      if (open.version_key !== versionKey || open.json !== JSON.stringify({ ...body, asOf: (JSON.parse(open.json) as { asOf: string }).asOf })) {
        // 근거가 바뀜 → 다시 계산한 내용으로 고친다(같은 줄)
        await run(env.DB, `UPDATE insights SET version_key = ?, title = ?, json = ?, as_of = ?, updated_at = ? WHERE id = ?`, versionKey, c.title, JSON.stringify(body), now.toISOString(), now.toISOString(), open.id);
        if (open.version_key !== versionKey) updated++;
      }
      continue;
    }
    if (budget <= 0) continue;
    const r = await run(env.DB, `INSERT OR IGNORE INTO insights (id, rule_id, dedupe_key, version_key, title, json, status, as_of, created_at, updated_at) VALUES (?,?,?,?,?,?, 'open', ?,?,?)`, newId('ins'), c.ruleId, dedupeKey, versionKey, c.title, JSON.stringify(body), now.toISOString(), now.toISOString(), now.toISOString());
    if (r.meta.changes) {
      created++;
      budget--;
    }
  }
  // 해제: 이번에 계산한 규칙에서 더 나오지 않은 열린 줄
  let released = 0;
  for (const r of await all<Row>(env.DB, `SELECT * FROM insights WHERE status = 'open'`)) {
    if (!ok.has(r.rule_id as InsightRuleId) || seen.has(r.dedupe_key)) continue;
    released += (await run(env.DB, `UPDATE insights SET status = 'released', updated_at = ? WHERE id = ? AND status = 'open'`, now.toISOString(), r.id)).meta.changes;
  }
  const list = await listInsights(env, now, prefs);
  return { ...list, notes: [...notes, ...list.notes], read: [...src.used].sort(), created, updated, released };
}

export async function listInsights(env: Env, now: Date, prefs?: InsightPrefsDto): Promise<InsightListDto> {
  const p = prefs ?? (await getInsightPrefs(env));
  const rows = await all<Row>(env.DB, `SELECT * FROM insights WHERE status = 'open'`);
  // 저장된 내용으로 다시 정렬(같은 기준)
  const dtos = rows.map((r) => toDto(r, 0));
  const ranked = rankCands(dtos as unknown as Cand[], now, p.ruleOrder) as unknown as InsightDto[];
  const ordered = ranked.map((d, i) => ({ ...d, order: i }));
  const off = INSIGHT_RULES.filter((r) => p.rules[r] === false);
  return { top: ordered.slice(0, 3), more: ordered.slice(3), asOf: rows.reduce((a, r) => (r.created_at > a ? r.created_at : a), ''), notes: off.length ? [`꺼 둔 규칙: ${off.map((r) => INSIGHT_RULE_LABEL[r]).join(', ')}`] : [] };
}

export async function getInsight(env: Env, id: string): Promise<InsightDto | null> {
  const r = await first<Row>(env.DB, `SELECT * FROM insights WHERE id = ?`, id);
  return r ? toDto(r, 0) : null;
}

export class InsightError extends Error {}

/** 거절: 같은 조건(근거 버전 포함)을 30일 동안 다시 만들지 않는다. 근거가 바뀌면 새 조건 */
export async function dismissInsight(env: Env, now: Date, id: string): Promise<InsightDto> {
  const r = await first<Row>(env.DB, `SELECT * FROM insights WHERE id = ?`, id);
  if (!r) throw new InsightError('없는 제안이에요.');
  if (r.status !== 'open') throw new InsightError('이미 처리된 제안이에요.');
  await run(env.DB, `UPDATE insights SET status = 'dismissed', updated_at = ? WHERE id = ?`, now.toISOString(), id);
  await run(env.DB, `INSERT INTO insight_dismissals (condition_key, rule_id, dismissed_at) VALUES (?,?,?) ON CONFLICT(condition_key) DO UPDATE SET dismissed_at = excluded.dismissed_at`, `${r.dedupe_key}#${r.version_key}`, r.rule_id, now.toISOString());
  return (await getInsight(env, id))!;
}

/** 수락: 상태만 바꾼다. 외부 변경은 action 이 보내는 대화에서 다시 승인 카드를 거친다(수락 ≠ 승인) */
export async function acceptInsight(env: Env, now: Date, id: string): Promise<InsightDto> {
  const r = await run(env.DB, `UPDATE insights SET status = 'accepted', updated_at = ? WHERE id = ? AND status = 'open'`, now.toISOString(), id);
  if (!r.meta.changes) throw new InsightError('이미 처리된 제안이에요.');
  return (await getInsight(env, id))!;
}

/** “왜 이 제안이 나왔나요?” — 사실 → 연관 → 판단 → 순서 → 제안, 근거 버전과 기준 시각, 해제 조건 */
export function explainInsight(d: InsightDto): string {
  const at = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() + 9 * 3600_000).toISOString().slice(5, 16).replace('T', ' ') : '시각 모름');
  return [
    `규칙: ${d.ruleLabel}`,
    `사실: ${d.facts.join(' / ')}`,
    `근거: ${d.evidence.map((e) => `${e.label}(${at(e.asOf)} 기준)`).join(', ')}`,
    `판단: ${d.finding}`,
    `순서: ${d.deadline ? `기한 ${at(d.deadline)}, ` : ''}영향 ${{ high: '큼', medium: '보통', low: '작음' }[d.impact]}`,
    d.uncertainty ? `확정 아님: ${d.uncertainty}` : '근거만으로 확인된 내용이에요.',
    d.action ? `제안: ${d.action.label}${d.action.kind === 'chat' ? '(대화로 보내면 필요한 승인 카드를 따로 만들어요)' : ''}` : null,
    `사라지는 조건: ${d.release}`,
    `계산 시각: ${at(d.asOf)}`,
  ]
    .filter(Boolean)
    .join('\n');
}

export async function pruneInsights(env: Env, now: Date): Promise<void> {
  await run(env.DB, `DELETE FROM insights WHERE status != 'open' AND updated_at < ?`, new Date(now.getTime() - 60 * D).toISOString());
  await run(env.DB, `DELETE FROM insight_dismissals WHERE dismissed_at < ?`, new Date(now.getTime() - DISMISS_SUPPRESS_MS).toISOString());
}
