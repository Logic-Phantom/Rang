// 변화 기록·알림 정책. 감지는 watch/detect.ts(순수 함수), 수집·비교 순서는 watch/engine.ts.
// 알림 원칙: 중요(critical)는 바로, 보통은 묶어서(최소 3시간 간격), info 는 기록만. 같은 fingerprint 는 다시 만들지 않는다.
// 확인(ack)한 항목은 상태가 바뀌어 fingerprint 가 달라질 때까지 다시 알리지 않는다. 조용한 시간·카테고리 끄기는 설정을 따른다.
import { alertsOn } from '../alerts/deliver';
import { changeToAlert, serviceMap } from '../alerts/cause';
import { raiseAlert, resolveCause } from '../alerts/store';
import type { ChangeCategory, ChangeEventDto, ChangeSeverity } from '../../../shared/types';
import type { AppDeps, Env } from '../env';
import { all, first, run, type Db } from '../lib/db';
import { getSetting, putSetting } from '../lib/kv';
import { fromKst, kstParts, newId } from '../lib/time';
import { coveredBy } from '../notify/elsewhere';
import { getNotifyPrefs, isQuietHour, notifyMe } from '../notify/notify';

export interface ChangeInput {
  source: string;
  category: ChangeCategory;
  kind: string;
  severity: ChangeSeverity;
  title: string;
  detail?: string | null;
  href?: string | null;
  ref?: string | null;
  fingerprint: string;
  previous?: unknown;
  current?: unknown;
}

/** 새 변화면 true. 같은 fingerprint 가 이미 있으면 아무것도 하지 않는다. */
export async function recordChange(db: Db, now: Date, c: ChangeInput): Promise<boolean> {
  const r = await run(
    db,
    `INSERT INTO change_events (id, source, category, kind, severity, title, detail, href, ref, fingerprint, previous_json, current_json, detected_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(fingerprint) DO NOTHING`,
    newId('chg'),
    c.source,
    c.category,
    c.kind,
    c.severity,
    c.title.slice(0, 120),
    c.detail ? c.detail.slice(0, 300) : null,
    c.href ?? null,
    c.ref ?? null,
    c.fingerprint.slice(0, 200),
    c.previous === undefined ? null : JSON.stringify(c.previous).slice(0, 2000),
    c.current === undefined ? null : JSON.stringify(c.current).slice(0, 2000),
    now.toISOString(),
  );
  return r.meta.changes > 0;
}

interface ChangeRow {
  id: string;
  source: string;
  category: ChangeCategory;
  kind: string;
  severity: ChangeSeverity;
  title: string;
  detail: string | null;
  href: string | null;
  ref: string | null;
  fingerprint: string;
  detected_at: string;
  notify_state: ChangeEventDto['notifyState'];
  notified_at: string | null;
  acknowledged_at: string | null;
}
const toDto = (r: ChangeRow): ChangeEventDto => ({ id: r.id, category: r.category, kind: r.kind, severity: r.severity, title: r.title, detail: r.detail, href: r.href, detectedAt: r.detected_at, notifyState: r.notify_state, acknowledgedAt: r.acknowledged_at, via: coveredBy(r) });

export async function listChanges(db: Db, opts: { limit?: number; unackedOnly?: boolean; sinceIso?: string } = {}): Promise<ChangeEventDto[]> {
  const where = [opts.unackedOnly ? 'acknowledged_at IS NULL' : '1=1', opts.sinceIso ? 'detected_at >= ?' : '1=1'].join(' AND ');
  const params: unknown[] = opts.sinceIso ? [opts.sinceIso] : [];
  return (await all<ChangeRow>(db, `SELECT * FROM change_events WHERE ${where} ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, detected_at DESC LIMIT ?`, ...params, opts.limit ?? 50)).map(toDto);
}

export async function ackChange(db: Db, now: Date, id: string): Promise<boolean> {
  return (await run(db, `UPDATE change_events SET acknowledged_at = COALESCE(acknowledged_at, ?) WHERE id = ?`, now.toISOString(), id)).meta.changes > 0;
}
export async function ackAllChanges(db: Db, now: Date): Promise<number> {
  return (await run(db, `UPDATE change_events SET acknowledged_at = ? WHERE acknowledged_at IS NULL`, now.toISOString())).meta.changes;
}

export async function countUnackedCritical(db: Db, sinceIso: string): Promise<{ title: string }[]> {
  return all<{ title: string }>(db, `SELECT title FROM change_events WHERE severity = 'critical' AND acknowledged_at IS NULL AND detected_at >= ? ORDER BY detected_at DESC LIMIT 5`, sinceIso);
}

const BUNDLE_KEY = 'notify.last_bundle_at';
export const BUNDLE_INTERVAL_MS = 3 * 3600_000;
const STALE_MS = 48 * 3600_000;

export interface DeliverReport {
  sent: number;
  muted: number;
  held: number;
  skipped: number;
}

/** 대기 중인 변화를 정책대로 보낸다. Agenda 알람이 부른다. */
export async function deliverPendingChanges(env: Env, deps: AppDeps): Promise<DeliverReport> {
  const now = deps.now();
  const prefs = await getNotifyPrefs(env);
  const rows = await all<ChangeRow>(env.DB, `SELECT * FROM change_events WHERE notify_state = 'pending' ORDER BY detected_at LIMIT 50`);
  const rep: DeliverReport = { sent: 0, muted: 0, held: 0, skipped: 0 };
  const mark = async (ids: string[], state: ChangeRow['notify_state']) => {
    for (const id of ids) await run(env.DB, `UPDATE change_events SET notify_state = ?, notified_at = ? WHERE id = ?`, state, state === 'sent' ? now.toISOString() : null, id);
  };
  // 랭 4.5(R45-04): 통합 알림이 켜져 있으면 변화는 알림 후보로 넘긴다(같은 원인 묶기·중요도·묶음·조용한 시간은 alerts 가 판단)
  if (await alertsOn(env).catch(() => false)) {
    const map = await serviceMap(env);
    for (const r of rows) {
      if (!prefs.categories[r.category]) {
        await mark([r.id], 'muted');
        rep.muted++;
        continue;
      }
      if (r.acknowledged_at || now.getTime() - new Date(r.detected_at).getTime() > STALE_MS) {
        await mark([r.id], 'skipped');
        rep.skipped++;
        continue;
      }
      const a = changeToAlert(r, map);
      if (a && 'resolve' in a) await resolveCause(env, now, a.resolve);
      else if (a) await raiseAlert(env, now, a.candidate);
      // 'sent' = 알림 후보로 넘김(실제 발송·수신 여부는 alert_items 에). 모닝브리핑·HQ 카톡으로 이미 온 것은 앱 안에만 남는다
      const covered = !!coveredBy(r);
      await mark([r.id], covered ? 'skipped' : 'sent');
      rep[covered ? 'skipped' : 'sent']++;
    }
    return rep;
  }
  const immediate: ChangeRow[] = [];
  const bundle: ChangeRow[] = [];
  for (const r of rows) {
    if (!prefs.categories[r.category]) {
      await mark([r.id], 'muted');
      rep.muted++;
    } else if (r.severity === 'info' || coveredBy(r) || r.acknowledged_at || now.getTime() - new Date(r.detected_at).getTime() > STALE_MS) {
      await mark([r.id], 'skipped');
      rep.skipped++;
    } else if (r.severity === 'critical' || r.category === 'workflow') immediate.push(r);
    else bundle.push(r);
  }
  const quiet = isQuietHour(now, prefs);
  const sendNow = immediate.filter((r) => !quiet || (r.severity === 'critical' && prefs.criticalAtNight));
  rep.held += immediate.length - sendNow.length;
  if (sendNow.length) {
    const head = sendNow.length === 1 ? sendNow[0]!.title : `${sendNow[0]!.title} 외 ${sendNow.length - 1}건`;
    const crit = sendNow.some((r) => r.severity === 'critical');
    const detail = sendNow.length === 1 && sendNow[0]!.detail ? ` · ${sendNow[0]!.detail}` : '';
    await notifyMe(env, deps, `${crit ? '중요: ' : ''}${head}${detail}`.slice(0, 200), '/tasks', sendNow);
    await mark(sendNow.map((r) => r.id), 'sent');
    rep.sent += sendNow.length;
  }
  if (bundle.length) {
    const last = await getSetting<string | null>(env.DB, BUNDLE_KEY, null);
    const due = !last || now.getTime() - new Date(last).getTime() >= BUNDLE_INTERVAL_MS;
    if (quiet || !due) rep.held += bundle.length;
    else {
      const titles = bundle.slice(0, 3).map((r) => r.title);
      await notifyMe(env, deps, `변화 ${bundle.length}건: ${titles.join(' / ')}${bundle.length > 3 ? ' …' : ''}`.slice(0, 200), '/tasks', bundle);
      await mark(bundle.map((r) => r.id), 'sent');
      await putSetting(env.DB, BUNDLE_KEY, now.toISOString(), now);
      rep.sent += bundle.length;
    }
  }
  return rep;
}

/** 다음에 보낼 대기 알림이 있으면 그 시각(알람 계산용). 없으면 null. 조용한 시간이면 끝나는 시각, 아니면 묶음 간격 뒤(최소 5분 뒤). */
export async function nextDeliveryAt(env: Env, now: Date): Promise<string | null> {
  const pending = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM change_events WHERE notify_state = 'pending'`);
  if (!pending?.n) return null;
  const prefs = await getNotifyPrefs(env);
  const floor = now.getTime() + 5 * 60_000;
  if (isQuietHour(now, prefs)) {
    const p = kstParts(now);
    let end = fromKst(p.y, p.m, p.d, prefs.quietEnd, 0);
    if (end.getTime() <= now.getTime()) end = fromKst(p.y, p.m, p.d + 1, prefs.quietEnd, 0);
    return new Date(Math.max(end.getTime(), floor)).toISOString();
  }
  const last = await getSetting<string | null>(env.DB, BUNDLE_KEY, null);
  const t = last ? Math.max(new Date(last).getTime() + BUNDLE_INTERVAL_MS, floor) : floor;
  return new Date(t).toISOString();
}

/** 보존: 감지 기록 30일(확인했거나 보냈거나 건너뛴 것), 대기 중인 것은 48시간 지나면 위에서 skipped 처리 */
export async function pruneChanges(db: Db, now: Date) {
  await run(db, `DELETE FROM change_events WHERE detected_at < ? AND notify_state != 'pending'`, new Date(now.getTime() - 30 * 86400_000).toISOString());
}
