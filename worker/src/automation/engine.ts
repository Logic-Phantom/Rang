// R50-03 조건부 자동화 엔진.
// - watch: 조건이 안 맞다가 맞게 바뀔 때 1회(last_met 가장자리). schedule: 정해진 주기마다 1회(run_key = 주기 시각).
// - 쿨다운·재진입 차단(running_until)·중복 키(automation_runs.run_key UNIQUE)·실행 횟수 상한·권한 재확인·지연된 과거 이벤트 무시.
// - 값이 없거나 오래되면(결측) 실행하지 않고 이유를 기록한다. A2 동작은 승인 카드까지만.
import type { AutomationAction, AutomationCondition, AutomationDraftDto, AutomationDto, AutomationRunDto, AutomationSpec } from '../../../shared/automation';
import type { AppDeps, Env } from '../env';
import { all, first, run } from '../lib/db';
import { fmtKst, fromKst, hmKst, kstDay, kstParts, newId } from '../lib/time';
import { loadBrief, metric } from '../connectors/morningbrief';
import { calendarStatus, listEvents } from '../connectors/gcal';
import { listPrice } from '../life/store';
import { workflowList } from '../workflows/tracker';
import { nextRun } from '../routines/schedule';
import { createTask } from '../agent/repo';
import { deliverExplicit, sendAlert } from '../alerts/deliver';
import { notifyMe } from '../notify/notify';
import { previewOf, riskOf, specZ } from './spec';
import { DEFAULT_SETTINGS, type SettingsDto } from '../../../shared/types';
import { getSetting } from '../lib/kv';

const MIN = 60_000;
const LEASE_MS = 2 * MIN;
/** 이보다 오래된 주기·이벤트는 늦게 처리하지 않는다(지연된 과거 이벤트) */
export const LATE_GRACE_MS = 6 * 60 * MIN;
export const MAX_AUTOMATIONS = 20;

interface Row {
  id: string;
  name: string;
  template: string | null;
  spec_json: string;
  enabled: number;
  cooldown_min: number;
  max_runs: number | null;
  run_count: number;
  last_met: number | null;
  last_eval_at: string | null;
  last_fired_at: string | null;
  running_until: string | null;
  created_at: string;
  updated_at: string;
}
const labelsOf = (env: Env) => Object.fromEntries(workflowList(env).map((w) => [w.key, w.label]));
const toDto = (env: Env, r: Row): AutomationDto => {
  const spec = JSON.parse(r.spec_json) as AutomationSpec;
  return { id: r.id, name: r.name, template: r.template, spec, preview: previewOf(spec, r.cooldown_min, r.max_runs, labelsOf(env)), enabled: !!r.enabled, cooldownMin: r.cooldown_min, maxRuns: r.max_runs, runCount: r.run_count, lastMet: r.last_met === null ? null : !!r.last_met, lastEvalAt: r.last_eval_at, lastFiredAt: r.last_fired_at, risk: riskOf(spec) };
};

export class AutomationError extends Error {}

// ---------------- CRUD ----------------
export async function listAutomations(env: Env): Promise<AutomationDto[]> {
  return (await all<Row>(env.DB, `SELECT * FROM automations ORDER BY created_at`)).map((r) => toDto(env, r));
}
export async function getAutomation(env: Env, id: string): Promise<AutomationDto | null> {
  const r = await first<Row>(env.DB, `SELECT * FROM automations WHERE id = ?`, id);
  return r ? toDto(env, r) : null;
}
function validate(env: Env, spec: AutomationSpec): AutomationSpec {
  const s = specZ.parse(spec) as AutomationSpec;
  const keys = new Set(workflowList(env).map((w) => w.key));
  for (const c of s.conditions) if (c.type === 'workflow_fail_streak' && c.key && !keys.has(c.key)) throw new AutomationError(`허용 목록에 없는 자동화예요: ${c.key}`);
  if (s.action.type === 'rerun_workflow' && !keys.has(s.action.key)) throw new AutomationError(`허용 목록에 없는 자동화예요: ${s.action.key}`);
  if (s.window && s.window.endH <= s.window.startH) throw new AutomationError('시간대는 시작이 끝보다 빨라야 해요.');
  if (s.trigger.type === 'watch' && !s.conditions.length) throw new AutomationError('확인형 자동화에는 조건이 하나 이상 필요해요.');
  return s;
}
export async function createAutomation(env: Env, now: Date, d: Pick<AutomationDraftDto, 'name' | 'template' | 'spec' | 'cooldownMin' | 'maxRuns'>): Promise<AutomationDto> {
  const n = (await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM automations`))?.n ?? 0;
  if (n >= MAX_AUTOMATIONS) throw new AutomationError(`자동화는 ${MAX_AUTOMATIONS}개까지예요.`);
  const spec = validate(env, d.spec);
  const id = newId('au');
  await run(env.DB, `INSERT INTO automations (id, name, template, spec_json, enabled, cooldown_min, max_runs, created_at, updated_at, last_eval_at) VALUES (?,?,?,?,1,?,?,?,?,?)`, id, d.name.slice(0, 60), d.template, JSON.stringify(spec), Math.max(0, Math.min(7 * 24 * 60, d.cooldownMin)), d.maxRuns, now.toISOString(), now.toISOString(), now.toISOString());
  return (await getAutomation(env, id))!;
}
export async function updateAutomation(env: Env, now: Date, id: string, patch: { name?: string; enabled?: boolean; cooldownMin?: number; maxRuns?: number | null; spec?: AutomationSpec }): Promise<AutomationDto> {
  const cur = await first<Row>(env.DB, `SELECT * FROM automations WHERE id = ?`, id);
  if (!cur) throw new AutomationError('없는 자동화예요.');
  const spec = patch.spec ? validate(env, patch.spec) : null;
  await run(
    env.DB,
    `UPDATE automations SET name = ?, enabled = ?, cooldown_min = ?, max_runs = ?, spec_json = ?, last_met = ?, updated_at = ? WHERE id = ?`,
    (patch.name ?? cur.name).slice(0, 60),
    patch.enabled === undefined ? cur.enabled : patch.enabled ? 1 : 0,
    patch.cooldownMin ?? cur.cooldown_min,
    patch.maxRuns === undefined ? cur.max_runs : patch.maxRuns,
    spec ? JSON.stringify(spec) : cur.spec_json,
    // 조건을 바꾸면 가장자리 상태를 처음부터
    spec ? null : cur.last_met,
    now.toISOString(),
    id,
  );
  return (await getAutomation(env, id))!;
}
export async function deleteAutomation(env: Env, id: string): Promise<boolean> {
  return (await run(env.DB, `DELETE FROM automations WHERE id = ?`, id)).meta.changes > 0;
}
export async function listAutomationRuns(env: Env, id: string | null, limit = 30): Promise<AutomationRunDto[]> {
  const rows = await all<{ id: string; automation_id: string; mode: 'live' | 'dry'; outcome: AutomationRunDto['outcome']; detail: string; task_id: string | null; at: string }>(env.DB, `SELECT * FROM automation_runs ${id ? 'WHERE automation_id = ?' : ''} ORDER BY at DESC LIMIT ?`, ...(id ? [id, limit] : [limit]));
  return rows.map((r) => ({ id: r.id, automationId: r.automation_id, mode: r.mode, outcome: r.outcome, detail: r.detail, taskId: r.task_id, at: r.at }));
}

// ---------------- 조건 평가 ----------------
export interface CondResult {
  /** null = 결측(값이 없거나 오래됨·권한 없음) */
  met: boolean | null;
  fact: string;
  /** 같은 충족을 구분하는 데이터 키(새 연속 실패·새 가격 등) */
  dataKey?: string;
}
type Ctx = { env: Env; deps: AppDeps; now: Date };
const memo = new WeakMap<Ctx, Map<string, Promise<unknown>>>();
const once = <T>(c: Ctx, k: string, f: () => Promise<T>): Promise<T> => {
  let m = memo.get(c);
  if (!m) memo.set(c, (m = new Map()));
  if (!m.has(k)) m.set(k, f());
  return m.get(k) as Promise<T>;
};
async function todaysOutings(c: Ctx) {
  return once(c, 'outings', async () => {
    const st = await calendarStatus(c.env);
    if (!st.connected) return null;
    const k = kstParts(c.now);
    const evs = await listEvents(c.env, c.deps, c.now, fromKst(k.y, k.m, k.d + 1));
    return evs.filter((e) => !e.allDay && e.location && new Date(e.start) > c.now);
  });
}

export async function evalCondition(c: Ctx, cond: AutomationCondition): Promise<CondResult> {
  switch (cond.type) {
    case 'rain_today': {
      const b = await once(c, 'brief', () => loadBrief(c.env, c.deps));
      const j = b.services.jarvis;
      if (!j?.fresh || !j.digest) return { met: null, fact: '오늘 날씨 브리핑이 아직 없거나 오래됐어요' };
      const pct = metric(j.digest, '강수확률');
      if (pct === null) return { met: null, fact: '강수확률 값이 없어요' };
      return { met: pct >= cond.minPct, fact: `강수확률 ${pct}%(기준 ${cond.minPct}%)` };
    }
    case 'has_outing_today': {
      const o = await todaysOutings(c).catch(() => null);
      if (o === null) return { met: null, fact: '캘린더를 읽을 수 없어요(연결 끊김 또는 오류)' };
      return { met: o.length > 0, fact: o.length ? `장소 있는 일정 ${o.length}개(첫: ${fmtKst(new Date(o[0]!.start))} ${o[0]!.title})` : '장소 있는 일정 없음', dataKey: kstDay(c.now) };
    }
    case 'workflow_fail_streak': {
      const keys = workflowList(c.env).map((w) => w.key);
      const targets = cond.key ? [cond.key] : keys;
      if (cond.key && !keys.includes(cond.key)) return { met: null, fact: `${cond.key} 가 허용 목록에서 빠졌어요(권한 회수)` };
      for (const k of targets) {
        const rows = await all<{ execution_id: string; status: string; updated_at: string }>(c.env.DB, `SELECT execution_id, status, updated_at FROM workflow_executions WHERE workflow_id = ? AND status IN ('completed','failed','timed_out','cancelled') ORDER BY COALESCE(completed_at, updated_at) DESC LIMIT ?`, k, cond.count);
        if (rows.length === cond.count && rows.every((r) => r.status === 'failed' || r.status === 'timed_out')) {
          // 지연된 과거 이벤트: 마지막 실패가 오래전이면 지금 알리지 않는다
          if (c.now.getTime() - new Date(rows[0]!.updated_at).getTime() > LATE_GRACE_MS) return { met: false, fact: `${k}: 연속 실패가 있었지만 ${fmtKst(new Date(rows[0]!.updated_at))} 일이라 지금 알리지 않음` };
          return { met: true, fact: `${labelsOf(c.env)[k] ?? k} 최근 ${cond.count}번 모두 실패(마지막 ${fmtKst(new Date(rows[0]!.updated_at))})`, dataKey: rows[0]!.execution_id };
        }
      }
      return { met: false, fact: `최근 ${cond.count}번 연속 실패한 자동화 없음` };
    }
    case 'fixedcost_increase': {
      const b = await once(c, 'brief', () => loadBrief(c.env, c.deps));
      const f = b.services.fixedcost;
      if (!f?.fresh || !f.digest) return { met: null, fact: '고정비 브리핑이 아직 없거나 오래됐어요' };
      const est = f.digest.metrics.find((m) => m.label === '이번 달 예상');
      const pct = metric(f.digest, '지난달 대비');
      if (!est || typeof est.value !== 'number' || est.unit !== '원' || pct === null) return { met: null, fact: '이번 달 예상(원)이나 지난달 대비 값이 없어요' };
      const prev = est.value / (1 + pct / 100);
      const inc = Math.round(est.value - prev);
      return { met: inc >= cond.minIncreaseMinor, fact: `이번 달 예상 ${Math.round(est.value).toLocaleString('ko-KR')}원, 지난달 대비 ${inc >= 0 ? '+' : ''}${inc.toLocaleString('ko-KR')}원`, dataKey: `${kstDay(c.now).slice(0, 7)}` };
    }
    case 'price_total_at_most': {
      const items = (await listPrice(c.env, c.now)).filter((p) => p.status === 'active' && (!cond.watchId || p.id === cond.watchId));
      if (!items.length) return { met: null, fact: cond.watchId ? '고른 상품이 감시 목록에 없어요' : '감시 중인 상품이 없어요' };
      const unknown: string[] = [];
      for (const p of items) {
        if (p.currency !== cond.currency) {
          unknown.push(`${p.name}: 통화 ${p.currency}`);
          continue;
        }
        if (p.stale || p.lastPriceMinor == null) {
          unknown.push(`${p.name}: 최근 가격 없음`);
          continue;
        }
        if (p.lastInStock === false) continue;
        if (p.lastInStock == null) {
          unknown.push(`${p.name}: 재고 모름`);
          continue;
        }
        if (p.lastShipMinor == null) {
          if (p.lastPriceMinor <= cond.maxMinor) unknown.push(`${p.name}: 배송비 미상 — 총액 확정 안 함`);
          continue;
        }
        const total = p.lastPriceMinor + p.lastShipMinor;
        if (total <= cond.maxMinor) return { met: true, fact: `${p.name} 재고 있음, 총액 ${total.toLocaleString('ko-KR')}원(상품 ${p.lastPriceMinor.toLocaleString('ko-KR')} + 배송 ${p.lastShipMinor.toLocaleString('ko-KR')})`, dataKey: `${p.id}:${total}` };
      }
      return unknown.length ? { met: null, fact: unknown.join(' / ') } : { met: false, fact: '조건에 맞는 상품 없음' };
    }
  }
}

// ---------------- 실행 ----------------
async function settingsOf(env: Env): Promise<SettingsDto> {
  return { ...DEFAULT_SETTINGS, ...(await getSetting<Partial<SettingsDto>>(env.DB, 'user.settings', {})) };
}
async function nextWeekText(c: Ctx): Promise<string | null> {
  const st = await calendarStatus(c.env);
  if (!st.connected) return null;
  const k = kstParts(c.now);
  const toMon = ((8 - k.dow) % 7) || 7;
  const from = fromKst(k.y, k.m, k.d + toMon);
  const evs = await listEvents(c.env, c.deps, from, new Date(from.getTime() + 7 * 86400_000));
  return evs.length ? `다음 주 일정 ${evs.length}개\n${evs.slice(0, 12).map((e) => `— ${fmtKst(new Date(e.start))} ${e.title}`).join('\n')}` : '다음 주 일정이 없어요.';
}

/** 하는 일. dry 면 무엇을 할지만 문장으로 */
async function perform(c: Ctx, a: AutomationDto, action: AutomationAction, facts: string[], dry: boolean): Promise<{ outcome: AutomationRunDto['outcome']; detail: string; taskId?: string | null }> {
  const head = `${a.name}: `;
  switch (action.type) {
    case 'notify': {
      if (dry) return { outcome: 'fired', detail: `(모의) 알림 “${action.text}”` };
      const body = `${action.text} — ${facts.join(', ')}`.slice(0, 400);
      await sendAlert(c.env, c.deps, { kind: 'automation', causeKey: `auto:${a.id}:${c.now.toISOString()}`, title: `${head}${action.text}`.slice(0, 160), detail: facts.join('\n') }, () => notifyMe(c.env, c.deps, body, '/settings'));
      return { outcome: 'fired', detail: `알림 보냄: ${action.text}` };
    }
    case 'notify_before_outing': {
      const o = await todaysOutings(c).catch(() => null);
      if (!o) return { outcome: 'skipped', detail: '캘린더를 읽을 수 없어 예약하지 않았어요(권한·연결 확인)' };
      const ev = o[0];
      if (!ev) return { outcome: 'skipped', detail: '오늘 남은 외출 일정이 없어요' };
      const at = new Date(new Date(ev.start).getTime() - action.leadMin * MIN);
      const when = at > c.now ? at : new Date(c.now.getTime() + MIN);
      if (dry) return { outcome: 'fired', detail: `(모의) ${hmKst(when)}에 “${ev.title} 가기 전 우산 챙기기” 알림 예약` };
      const id = await createTask(c.env.DB, c.now, { title: `알림: ${ev.title} 전 우산`, status: 'planned', risk: 'A1', tool: 'reminder', args: { message: `${ev.title}(${hmKst(new Date(ev.start))}) 가기 전에 우산 챙기기 — ${facts[0] ?? ''}`, eventId: ev.id, automationId: a.id }, what: `${fmtKst(when)}에 알림`, where: '나에게(웹 푸시·카톡)', reversible: '작업함에서 취소 가능', dueAt: when.toISOString() });
      const { pokeAgenda } = await import('../agenda/Agenda');
      await pokeAgenda(c.env).catch(() => undefined);
      return { outcome: 'fired', detail: `${hmKst(when)} 알림 예약(${ev.title})`, taskId: id };
    }
    case 'next_week_summary': {
      const text = await nextWeekText(c).catch(() => null);
      if (text === null) return { outcome: 'skipped', detail: '캘린더를 읽을 수 없어 요약하지 않았어요(권한·연결 확인)' };
      if (dry) return { outcome: 'fired', detail: `(모의) ${text.split('\n')[0]}` };
      // 사용자가 정한 시각의 정기 요약: 정책을 거치되(종류 끄기 존중) 그 시각에 바로 보낸다
      const sent = await deliverExplicit(c.env, c.deps, { kind: 'routine', causeKey: `auto:${a.id}:${c.now.toISOString()}`, title: `${head}${text.split('\n')[0]}`, detail: text }, text.slice(0, 600), '/');
      if (sent.muted) return { outcome: 'skipped', detail: '정기 알림 종류를 꺼 둬서 보내지 않았어요' };
      return { outcome: 'fired', detail: text.split('\n')[0]! };
    }
    case 'rerun_workflow': {
      if (!workflowList(c.env).some((w) => w.key === action.key)) return { outcome: 'skipped', detail: `${action.key} 가 허용 목록에서 빠져 실행하지 않았어요(권한 회수)` };
      if (dry) return { outcome: 'approval', detail: `(모의) ${action.key} 다시 돌리기 승인 카드를 만듦(실행은 승인 후)` };
      const { proposeApproval } = await import('../agent/loop');
      const id = await proposeApproval(c.env, c.deps, await settingsOf(c.env), 'workflow_rerun', { key: action.key });
      return id ? { outcome: 'approval', detail: `승인 카드를 만들었어요(작업함에서 승인해야 실행)`, taskId: id } : { outcome: 'failed', detail: '승인 카드를 만들지 못했어요' };
    }
  }
}

async function record(env: Env, now: Date, a: { id: string }, runKey: string, mode: 'live' | 'dry', r: { outcome: AutomationRunDto['outcome']; detail: string; taskId?: string | null }): Promise<boolean> {
  const x = await run(env.DB, `INSERT OR IGNORE INTO automation_runs (id, automation_id, run_key, mode, outcome, detail, task_id, at) VALUES (?,?,?,?,?,?,?,?)`, newId('ar'), a.id, runKey, mode, r.outcome, r.detail.slice(0, 500), r.taskId ?? null, now.toISOString());
  return x.meta.changes > 0;
}

/** 모의 실행: 지금 값으로 조건을 계산하고 무엇을 할지만 기록(외부 호출·알림·작업 생성 없음) */
export async function dryRun(env: Env, deps: AppDeps, a: AutomationDto | (AutomationDraftDto & { id?: string })): Promise<{ met: boolean | null; facts: string[]; result: string }> {
  const c: Ctx = { env, deps, now: deps.now() };
  const res = await Promise.all(a.spec.conditions.map((x) => evalCondition(c, x)));
  const met = res.some((r) => r.met === null) ? null : res.every((r) => r.met);
  const facts = res.length ? res.map((r) => r.fact) : ['조건 없음(정해진 때마다)'];
  let result = met === null ? '값이 없어 실행하지 않음' : met === false ? '조건이 맞지 않아 실행하지 않음' : '';
  if (met) result = (await perform(c, { id: a.id ?? 'draft', name: a.name, template: a.template, spec: a.spec, preview: a.preview, enabled: true, cooldownMin: a.cooldownMin, maxRuns: a.maxRuns, runCount: 0, lastMet: null, lastEvalAt: null, lastFiredAt: null, risk: riskOf(a.spec) }, a.spec.action, facts, true)).detail;
  if ('id' in a && a.id && 'runCount' in a) await record(env, c.now, { id: a.id }, `${a.id}:dry:${c.now.toISOString()}`, 'dry', { outcome: met ? 'fired' : 'skipped', detail: `${facts.join(' / ')} → ${result}` });
  return { met, facts, result };
}

/** 하나 평가·실행. 반환: 기록한 결과(없으면 null — 아직 때가 아님) */
export async function evaluateOne(env: Env, deps: AppDeps, id: string): Promise<AutomationRunDto['outcome'] | 'not_due' | 'outside' | null> {
  const now = deps.now();
  const row = await first<Row>(env.DB, `SELECT * FROM automations WHERE id = ?`, id);
  if (!row || !row.enabled) return null;
  const a = toDto(env, row);
  const spec = a.spec;
  const lastEval = new Date(row.last_eval_at ?? row.created_at);
  // 때 판단
  let periodKey: string | null = null;
  if (spec.trigger.type === 'schedule') {
    const due = nextRun(spec.trigger.schedule, lastEval);
    if (!due || due > now) return 'not_due';
    // 여러 주기를 놓쳤으면 마지막 주기만(과거 주기는 몰아서 실행하지 않음)
    let p = due;
    for (let n = nextRun(spec.trigger.schedule, p); n && n <= now; n = nextRun(spec.trigger.schedule, p)) p = n;
    periodKey = p.toISOString();
    if (now.getTime() - p.getTime() > LATE_GRACE_MS) {
      await run(env.DB, `UPDATE automations SET last_eval_at = ? WHERE id = ?`, now.toISOString(), id);
      await record(env, now, a, `${id}:${periodKey}`, 'live', { outcome: 'skipped', detail: `${fmtKst(p)} 주기를 ${Math.round((now.getTime() - p.getTime()) / 3600_000)}시간 늦게 확인해 건너뜀` });
      return 'skipped';
    }
  } else if (now.getTime() - lastEval.getTime() < spec.trigger.everyMin * MIN) return 'not_due';
  // 시간대 밖: 상태를 바꾸지 않고 다음 확인에서 다시
  if (spec.window) {
    const h = kstParts(now).h;
    if (h < spec.window.startH || h >= spec.window.endH) return 'outside';
  }
  // 재진입 차단
  const lease = await run(env.DB, `UPDATE automations SET running_until = ? WHERE id = ? AND (running_until IS NULL OR running_until < ?)`, new Date(now.getTime() + LEASE_MS).toISOString(), id, now.toISOString());
  if (!lease.meta.changes) return null;
  try {
    await run(env.DB, `UPDATE automations SET last_eval_at = ? WHERE id = ?`, now.toISOString(), id);
    const c: Ctx = { env, deps, now };
    const res = await Promise.all(spec.conditions.map((x) => evalCondition(c, x)));
    const facts = res.map((r) => r.fact);
    if (res.some((r) => r.met === null)) {
      // 결측: 실행하지 않음. 같은 이유는 하루 한 번만 기록
      await record(env, now, a, `${id}:missing:${kstDay(now)}:${facts.join('|').slice(0, 120)}`, 'live', { outcome: 'skipped', detail: `값이 없어 실행 안 함 — ${facts.join(' / ')}` });
      return 'skipped';
    }
    const met = res.every((r) => r.met);
    if (spec.trigger.type === 'watch') {
      const was = row.last_met === 1;
      await run(env.DB, `UPDATE automations SET last_met = ? WHERE id = ?`, met ? 1 : 0, id);
      if (!met || was) return null; // 가장자리가 아님(계속 맞음·계속 안 맞음)
    } else if (!met) {
      await record(env, now, a, `${id}:${periodKey}`, 'live', { outcome: 'skipped', detail: `조건 안 맞음 — ${facts.join(' / ')}` });
      return 'skipped';
    }
    // 쿨다운
    if (row.last_fired_at && now.getTime() - new Date(row.last_fired_at).getTime() < row.cooldown_min * MIN) {
      await record(env, now, a, `${id}:cooldown:${now.toISOString()}`, 'live', { outcome: 'skipped', detail: `쿨다운 중(${fmtKst(new Date(row.last_fired_at))}에 실행) — ${facts.join(' / ')}` });
      return 'skipped';
    }
    // 실행 횟수 상한
    if (row.max_runs !== null && row.run_count >= row.max_runs) {
      await run(env.DB, `UPDATE automations SET enabled = 0 WHERE id = ?`, id);
      await record(env, now, a, `${id}:max:${row.run_count}`, 'live', { outcome: 'skipped', detail: `최대 ${row.max_runs}회를 채워 껐어요` });
      return 'skipped';
    }
    // 중복 키: 같은 주기·같은 데이터면 한 번만(기록을 먼저 차지)
    const runKey = `${id}:${periodKey ?? res.map((r) => r.dataKey ?? '').join('|') + ':' + kstDay(now)}`;
    const claimed = await record(env, now, a, runKey, 'live', { outcome: 'fired', detail: '실행 중' });
    if (!claimed) return null;
    let out: Awaited<ReturnType<typeof perform>>;
    try {
      out = await perform(c, a, spec.action, facts, false);
    } catch (e) {
      out = { outcome: 'failed', detail: `실패: ${(e as Error).message.slice(0, 120)}` };
    }
    await run(env.DB, `UPDATE automation_runs SET outcome = ?, detail = ?, task_id = ? WHERE run_key = ?`, out.outcome, `${facts.join(' / ')} → ${out.detail}`.slice(0, 500), out.taskId ?? null, runKey);
    if (out.outcome === 'fired' || out.outcome === 'approval') await run(env.DB, `UPDATE automations SET run_count = run_count + 1, last_fired_at = ? WHERE id = ?`, now.toISOString(), id);
    return out.outcome;
  } finally {
    await run(env.DB, `UPDATE automations SET running_until = NULL WHERE id = ?`, id);
  }
}

export async function runAutomations(env: Env, deps: AppDeps): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const r of await all<{ id: string }>(env.DB, `SELECT id FROM automations WHERE enabled = 1 ORDER BY created_at`)) {
    const o = await evaluateOne(env, deps, r.id);
    if (o) out[o] = (out[o] ?? 0) + 1;
  }
  return out;
}

export async function nextAutomationAt(env: Env, now: Date): Promise<number> {
  let best = Infinity;
  for (const r of await all<Row>(env.DB, `SELECT * FROM automations WHERE enabled = 1`)) {
    const s = JSON.parse(r.spec_json) as AutomationSpec;
    const last = new Date(r.last_eval_at ?? r.created_at);
    const t = s.trigger.type === 'schedule' ? (nextRun(s.trigger.schedule, last)?.getTime() ?? Infinity) : last.getTime() + s.trigger.everyMin * MIN;
    best = Math.min(best, Math.max(t, now.getTime()));
  }
  return best;
}

export async function pruneAutomationRuns(env: Env, now: Date) {
  await run(env.DB, `DELETE FROM automation_runs WHERE at < ?`, new Date(now.getTime() - 90 * 86400_000).toISOString());
}
