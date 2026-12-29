// R45-04 알림 보내기: Agenda 알람이 deliverAlerts 를 부르고, 바로 보내야 하는 쪽(작업 결과·루틴·Claude)은 sendAlert 를 부른다.
// 실제 채널은 기존 notifyMe(웹 푸시·카카오 나에게) 하나. 롤백 플래그가 꺼지면 예전 경로(legacy)를 그대로 탄다.
import { holds, modePolicy } from '../personal/modes';
import type { AppDeps, Env } from '../env';
import { all, first, run } from '../lib/db';
import { featureOn } from '../lib/features';
import { getSetting, putSetting } from '../lib/kv';
import { fromKst, kstParts } from '../lib/time';
import { lifeForKakao } from '../life/kakaoDetail';
import type { AlertSourceRef } from '../../../shared/alerts';
import type { KakaoItem } from '../notify/kakaoText';
import { getNotifyPrefs, isQuietHour, notifyMe } from '../notify/notify';
import { APP_ONLY_KINDS, BUNDLE_INTERVAL_MS, decide, SENDABLE_SQL } from './policy';
import { closeStaleAlerts, EXPLICIT_KINDS, getAlertRow, kindPref, logTransition, raiseAlert, type AlertCandidate } from './store';

const BUNDLE_KEY = 'alerts.last_bundle_at';

type Row = NonNullable<Awaited<ReturnType<typeof getAlertRow>>>;

export const alertsOn = (env: Env) => featureOn(env.DB, 'alerts');

function dayStart(now: Date): Date {
  const k = kstParts(now);
  return fromKst(k.y, k.m, k.d);
}

/** 조용한 시간이 끝나는 다음 시각 */
export function quietEndAt(now: Date, endHour: number): Date {
  const k = kstParts(now);
  const t = fromKst(k.y, k.m, k.d, endHour, 0);
  return t > now ? t : fromKst(k.y, k.m, k.d + 1, endHour, 0);
}

async function sentToday(env: Env, now: Date): Promise<number> {
  const r = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM alert_items WHERE delivered_at >= ? AND delivery_error IS NULL`, dayStart(now).toISOString());
  return r?.n ?? 0;
}

/** 문장 그대로 보내는 종류(사용자가 정한 문구·답변). 나머지는 "무슨 일 · 할 일"로 풀어 보낸다 */
const TEXT_KINDS = new Set(['reminder', 'routine', 'evening_review', 'claude', 'automation']);
const kakaoItem = (r: Row): KakaoItem => ({ title: r.title, detail: r.detail, causes: (JSON.parse(r.source_refs) as AlertSourceRef[]).map((s) => ({ title: s.title, detail: s.detail })) });
const kakaoList = async (env: Env, rows: Row[]): Promise<KakaoItem[]> => (await lifeForKakao(env, rows)).map(kakaoItem);
const kakaoOne = async (env: Env, r: Row): Promise<string | KakaoItem[]> => (TEXT_KINDS.has(r.kind) ? [r.title, ...(r.detail?.split('\n') ?? [])].join(' · ') : kakaoList(env, [r]));

async function deliverOne(env: Env, deps: AppDeps, r: Row, path: string): Promise<void> {
  const now = deps.now();
  const body = r.detail && !r.detail.includes('\n') ? `${r.title} · ${r.detail}` : r.title;
  const d = await notifyMe(env, deps, body.slice(0, 200), path, await kakaoOne(env, r));
  await markDelivered(env, now, [r], d);
}

/** 여러 건을 한 통으로 보낸다 */
async function deliverMany(env: Env, deps: AppDeps, rows: Row[], label: string, path: string): Promise<void> {
  const now = deps.now();
  const titles = rows.slice(0, 3).map((r) => r.title);
  const d = await notifyMe(env, deps, `${label} ${rows.length}건: ${titles.join(' / ')}${rows.length > 3 ? ' …' : ''}`.slice(0, 200), path, await kakaoList(env, rows));
  await markDelivered(env, now, rows, d);
}

/** 발송 실패(어느 채널도 받지 않음)는 사용자가 무시한 것과 다르게 남긴다 */
async function markDelivered(env: Env, now: Date, rows: Row[], d: { pushed: number; kakao: boolean }): Promise<void> {
  const err = d.pushed === 0 && !d.kakao ? '어느 채널도 받지 않았어요(앱 안 알림만 남음)' : null;
  for (const r of rows) await run(env.DB, `UPDATE alert_items SET delivered_at = ?, delivery_error = ? WHERE id = ?`, now.toISOString(), err, r.id);
}

const PATH: Record<string, string> = { life_due: '/life', price: '/life', evening_review: '/today' };

/** 다시 알리기 전에: 이미 해결됐거나 마감이 지났으면 닫는다 */
export async function recheck(env: Env, now: Date, r: Row): Promise<'open' | 'resolved' | 'expired'> {
  // 약속·결정은 기한이 지난 뒤가 더 중요하므로 닫지 않는다(D-67)
  if (r.due_at && new Date(r.due_at) < now && !APP_ONLY_KINDS.has(r.kind)) return 'expired';
  const m = /^(?:svc|wf):(.+)$/.exec(r.cause_key);
  if (m) {
    const ok = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM change_events WHERE source = ? AND kind = 'run_completed' AND detected_at > ?`, `workflow:${m[1]}`, r.last_at);
    if ((ok?.n ?? 0) > 0) return 'resolved';
  }
  return 'open';
}

export interface AlertDeliveryReport {
  sent: number;
  bundled: number;
  held: number;
  reopened: number;
  closed: number;
}

export async function deliverAlerts(env: Env, deps: AppDeps): Promise<AlertDeliveryReport> {
  const now = deps.now();
  const rep: AlertDeliveryReport = { sent: 0, bundled: 0, held: 0, reopened: 0, closed: 0 };
  // 날짜가 지난 것부터 닫는다. 미룬 알림을 다시 열기 전에 해야 사용자가 정한 시각에 한 번은 다시 보인다
  rep.closed += await closeStaleAlerts(env, now);
  // ① 미룬 시각이 된 것: 해결·마감 재확인 후 다시 연다
  for (const r of await all<Row>(env.DB, `SELECT * FROM alert_items WHERE status = 'snoozed' AND snooze_until <= ?`, now.toISOString())) {
    const st = await recheck(env, now, r);
    if (st !== 'open') {
      await run(env.DB, `UPDATE alert_items SET status = 'resolved', last_at = ? WHERE id = ?`, now.toISOString(), r.id);
      await logTransition(env, now, r.id, 'snoozed', 'resolved', 'system', st === 'expired' ? '마감이 지남' : '원인이 해결됨');
      rep.closed++;
    } else {
      // 사용자가 다시 알려 달라고 한 것이므로 모닝브리핑·HQ 에서 온 내용이어도 이번에는 보낸다
      const sources = (JSON.parse(r.source_refs) as AlertSourceRef[]).map((s) => ({ ...s, via: undefined }));
      await run(env.DB, `UPDATE alert_items SET status = 'open', snooze_until = NULL, delivered_at = NULL, source_refs = ? WHERE id = ?`, JSON.stringify(sources), r.id);
      await logTransition(env, now, r.id, 'snoozed', 'open', 'system', '다시 볼 시각');
      if (await featureOn(env.DB, 'ops').catch(() => false)) await run(env.DB, `UPDATE alert_items SET read_at = NULL WHERE id = ?`, r.id);
      rep.reopened++;
    }
  }
  // ② 아직 안 보낸 것
  const prefs = await getNotifyPrefs(env);
  const quiet = isQuietHour(now, prefs);
  const bundle: Row[] = [];
  // 같은 때 나가는 생활 마감은 한 통으로(D-45). 상세를 가리면 똑같은 카톡이 여러 번 가게 된다
  const life: Row[] = [];
  let count = await sentToday(env, now);
  // 랭 5.0(R50-04): 집중·수면·회의·업무 모드 동안 보류(끝날 때 유효한 것만 요약)
  const policy = await modePolicy(env, now);
  for (const r of await all<Row>(env.DB, `SELECT * FROM alert_items WHERE status = 'open' AND delivered_at IS NULL AND ${SENDABLE_SQL} ORDER BY priority, first_at LIMIT 50`)) {
    if (APP_ONLY_KINDS.has(r.kind)) continue;
    if (holds(policy, r.priority, EXPLICIT_KINDS.has(r.kind))) {
      rep.held++;
      continue;
    }
    const pref = await kindPref(env, r.kind);
    const d = decide({ priority: r.priority, explicit: EXPLICIT_KINDS.has(r.kind), muted: pref.muted, snoozedUntil: null, now, quiet, p0AtNight: prefs.criticalAtNight, sentToday: count });
    if (d === 'send') {
      if ((await recheck(env, now, r)) !== 'open') {
        await run(env.DB, `UPDATE alert_items SET status = 'resolved', last_at = ? WHERE id = ?`, now.toISOString(), r.id);
        await logTransition(env, now, r.id, 'open', 'resolved', 'system', '보내기 전에 해결되거나 마감이 지남');
        rep.closed++;
        continue;
      }
      if (r.kind === 'life_due') life.push(r);
      else await deliverOne(env, deps, r, PATH[r.kind] ?? '/today');
      count++;
      rep.sent++;
    } else if (d === 'bundle') bundle.push(r);
    else if (d === 'hold_quiet') rep.held++;
  }
  if (life.length === 1) await deliverOne(env, deps, life[0]!, PATH.life_due!);
  else if (life.length) await deliverMany(env, deps, life, '생활 정보', PATH.life_due!);
  // ③ 묶음: 3시간에 한 번, 조용한 시간 밖에서
  if (bundle.length) {
    const last = await getSetting<string | null>(env.DB, BUNDLE_KEY, null);
    const due = !last || now.getTime() - new Date(last).getTime() >= BUNDLE_INTERVAL_MS;
    if (!due || quiet) rep.held += bundle.length;
    else {
      await deliverMany(env, deps, bundle, '알림', '/today');
      await putSetting(env.DB, BUNDLE_KEY, now.toISOString(), now);
      rep.bundled += bundle.length;
    }
  }
  return rep;
}

/** 다음에 깨어날 시각(Agenda): 미룬 알림, 보낼 것이 있으면 지금·조용한 시간 끝·다음 묶음 시각 */
export async function nextAlertAt(env: Env, now: Date): Promise<number> {
  if (!(await alertsOn(env).catch(() => false))) return Infinity;
  const snooze = await first<{ t: string | null }>(env.DB, `SELECT MIN(snooze_until) AS t FROM alert_items WHERE status = 'snoozed'`);
  let t = snooze?.t ? new Date(snooze.t).getTime() : Infinity;
  const policy = await modePolicy(env, now);
  const pending = (await all<{ priority: string; kind: string }>(env.DB, `SELECT priority, kind FROM alert_items WHERE status = 'open' AND delivered_at IS NULL AND priority IN ('P0','P1','P2') AND ${SENDABLE_SQL} LIMIT 50`)).filter((p) => !APP_ONLY_KINDS.has(p.kind) && !holds(policy, p.priority, EXPLICIT_KINDS.has(p.kind)));
  if (pending.length) {
    const prefs = await getNotifyPrefs(env);
    if (isQuietHour(now, prefs) && !pending.some((p) => EXPLICIT_KINDS.has(p.kind) || (p.priority === 'P0' && prefs.criticalAtNight))) t = Math.min(t, quietEndAt(now, prefs.quietEnd).getTime());
    else if (pending.every((p) => p.priority === 'P2')) {
      const last = await getSetting<string | null>(env.DB, BUNDLE_KEY, null);
      t = Math.min(t, last ? Math.max(now.getTime(), new Date(last).getTime() + BUNDLE_INTERVAL_MS) : now.getTime());
    } else t = Math.min(t, now.getTime());
  }
  return t;
}

/**
 * 바로 보내야 하는 쪽(작업 결과·루틴·Claude 결과)이 부른다. 정책상 지금 보낼 것이면 지금, 아니면 Agenda 가 나중에.
 * 기능이 꺼져 있으면 legacy(예전 경로)를 그대로 부른다.
 */
export async function sendAlert(env: Env, deps: AppDeps, c: AlertCandidate, legacy: () => Promise<unknown>): Promise<'sent' | 'queued' | 'legacy'> {
  if (!(await alertsOn(env).catch(() => false))) {
    await legacy();
    return 'legacy';
  }
  const r = await raiseAlert(env, deps.now(), c);
  if (!r.needsDelivery) return 'queued';
  const row = await getAlertRow(env, r.id);
  if (!row) return 'queued';
  const now = deps.now();
  const prefs = await getNotifyPrefs(env);
  const pref = await kindPref(env, row.kind);
  if (holds(await modePolicy(env, now), row.priority, EXPLICIT_KINDS.has(row.kind))) return 'queued';
  const d = decide({ priority: row.priority, explicit: EXPLICIT_KINDS.has(row.kind), muted: pref.muted, snoozedUntil: null, now, quiet: isQuietHour(now, prefs), p0AtNight: prefs.criticalAtNight, sentToday: await sentToday(env, now) });
  if (d === 'send') {
    await deliverOne(env, deps, row, PATH[row.kind] ?? '/today');
    return 'sent';
  }
  const { pokeAgenda } = await import('../agenda/Agenda');
  await pokeAgenda(env).catch(() => undefined);
  return 'queued';
}

/**
 * 사용자가 시각을 정한 한 번짜리 발송(리마인더·루틴): 정책을 거치되(종류를 껐으면 보내지 않음) 그 시각에 바로 보낸다.
 * 채널 결과를 돌려주고, 알림 기록은 보낸 뒤 닫는다(같은 원인 ID 로 다시 오지 않는 일회성).
 */
export async function deliverExplicit(env: Env, deps: AppDeps, c: AlertCandidate, body: string, path: string, send: () => Promise<{ pushed: number; kakao: boolean }> = () => notifyMe(env, deps, body, path)): Promise<{ pushed: number; kakao: boolean; muted: boolean }> {
  if (!(await alertsOn(env).catch(() => false))) return { ...(await send()), muted: false };
  const now = deps.now();
  if ((await kindPref(env, c.kind)).muted) {
    const r = await raiseAlert(env, now, c);
    await run(env.DB, `UPDATE alert_items SET status = 'dismissed' WHERE id = ?`, r.id);
    return { pushed: 0, kakao: false, muted: true };
  }
  const r = await raiseAlert(env, now, c);
  const d = await send();
  const err = d.pushed === 0 && !d.kakao ? '어느 채널도 받지 않았어요(앱 안 알림만 남음)' : null;
  await run(env.DB, `UPDATE alert_items SET delivered_at = ?, delivery_error = ?, status = 'resolved' WHERE id = ?`, now.toISOString(), err, r.id);
  return { ...d, muted: false };
}
