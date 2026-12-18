// 생활 알림·다가오는 일(랭 4.0 §3-3·§11). 스케줄러를 새로 만들지 않는다:
// Agenda 알람이 "생활 점검 시각"(하루 1회, 기본 08시 KST)과 "가장 이른 가격 확인 시각"에 깨어나 여기 함수를 부른다.
// 알림 시점은 종류별 기본값(DEFAULT_OFFSETS) 또는 항목별 설정. 지문(life:{id}:{milestone}:{date}:{offset})으로 한 번만 보낸다.
// 카카오 문구는 기본적으로 상세 없이 "앱에서 확인"만(이름·금액을 카카오 서버로 보내지 않음). 웹 푸시는 페이로드 없음 → 앱이 상세를 가져간다.
import { alertsOn, deliverAlerts } from '../alerts/deliver';
import { raiseAlert } from '../alerts/store';
import { FRESH_POLICY } from '../../../shared/freshness';
import { DEFAULT_OFFSETS, DUE_LABEL, DATE_KIND_LABEL, LIFE_KIND_LABEL, type LifeOverviewDto, type UpcomingDto } from '../../../shared/life';
import { sendPushAll } from '../agenda/webpush';
import { sendKakaoToMe } from '../connectors/kakao';
import type { AppDeps, Env } from '../env';
import { all, first, run } from '../lib/db';
import { getSetting, putSetting } from '../lib/kv';
import { fromKst, kstParts, newId } from '../lib/time';
import { getNotifyPrefs, isQuietHour } from '../notify/notify';
import { diffDays, todayKst } from './dates';
import { formatMoney } from './money';
import { nextPriceCheckAt, runPriceChecks } from './price';
import { claimAlert, getLifePrefs, listDates, listLife, listPrice, markAlertsSent, pruneAlerts, pruneInbox, refreshDueDates, type PriceRow } from './store';
import { decryptSecret } from '../security/crypto';

export const LIFE_SCAN_KEY = 'life.last_scan_day';

export interface DueCandidate {
  fingerprint: string;
  kind: 'life' | 'date';
  refId: string;
  date: string;
  daysLeft: number;
  title: string;
  /** 카카오용 짧은 분류(상세 없이) */
  category: string;
}

/** 순수 함수: 오늘이 알림 시점인 항목. offsets 에 daysLeft 가 있으면 그날 알린다(당일 0) */
export function dueCandidates(
  today: string,
  life: { id: string; kind: string; name: string; nextDueDate: string | null; nextDueLabel: string | null; alertOffsets: number[] | null; amountMinor?: number | null; currency?: string }[],
  dates: { id: string; kind: string; label: string; personName: string | null; nextDate: string | null; alertOffsets: number[] | null }[],
): DueCandidate[] {
  const out: DueCandidate[] = [];
  for (const r of life) {
    if (!r.nextDueDate || !r.nextDueLabel) continue;
    const left = diffDays(today, r.nextDueDate);
    const offsets = r.alertOffsets ?? DEFAULT_OFFSETS[r.nextDueLabel] ?? [1];
    if (!offsets.includes(left)) continue;
    const when = left === 0 ? '오늘' : left === 1 ? '내일' : `${left}일 뒤`;
    const amt = r.amountMinor != null && r.nextDueLabel === 'payment' ? ` ${formatMoney(r.amountMinor, r.currency)}` : '';
    out.push({ fingerprint: `life:${r.id}:${r.nextDueLabel}:${r.nextDueDate}:${left}`, kind: 'life', refId: r.id, date: r.nextDueDate, daysLeft: left, title: `${when} ${r.name} ${DUE_LABEL[r.nextDueLabel] ?? '마감'}${amt}`, category: LIFE_KIND_LABEL[r.kind as keyof typeof LIFE_KIND_LABEL] ?? '생활' });
  }
  for (const d of dates) {
    if (!d.nextDate) continue;
    const left = diffDays(today, d.nextDate);
    const offsets = d.alertOffsets ?? DEFAULT_OFFSETS[d.kind] ?? [1];
    if (!offsets.includes(left)) continue;
    const when = left === 0 ? '오늘' : left === 1 ? '내일' : `${left}일 뒤`;
    const what = d.label || DATE_KIND_LABEL[d.kind as keyof typeof DATE_KIND_LABEL] || '중요한 날';
    out.push({ fingerprint: `date:${d.id}:${d.nextDate}:${left}`, kind: 'date', refId: d.id, date: d.nextDate, daysLeft: left, title: `${when} ${d.personName ? `${d.personName} ` : ''}${what}`, category: '기념일' });
  }
  return out.sort((a, b) => a.daysLeft - b.daysLeft);
}

/** 다음 생활 점검 시각: 오늘 점검을 안 했고 점검 시각이 지났으면 지금, 아니면 다음 점검 시각 */
export async function nextLifeScanAt(env: Env, now: Date): Promise<number> {
  // 생활 데이터가 하나도 없으면 깨어날 이유가 없다
  const any = await first<{ n: number }>(env.DB, `SELECT (SELECT COUNT(*) FROM life_records) + (SELECT COUNT(*) FROM important_dates) + (SELECT COUNT(*) FROM price_watch_items) + (SELECT COUNT(*) FROM inbox_items) AS n`);
  if (!any?.n) return Infinity;
  const prefs = await getLifePrefs(env);
  const last = await getSetting<string | null>(env.DB, LIFE_SCAN_KEY, null);
  const today = todayKst(now);
  const p = kstParts(now);
  const todayAt = fromKst(p.y, p.m, p.d, prefs.scanHour, 0).getTime();
  const scanTime = last === today ? fromKst(p.y, p.m, p.d + 1, prefs.scanHour, 0).getTime() : Math.max(todayAt, now.getTime());
  const price = await nextPriceCheckAt(env).catch(() => null);
  return Math.min(scanTime, price ? Math.max(new Date(price).getTime(), now.getTime()) : Infinity);
}

/** 알람 한 번: (점검 시각이면) 날짜 갱신·알림 계산 → 가격 확인(기한 된 것만) → 묶어서 한 번 보내기 → 정리 */
export async function runLifeTick(env: Env, deps: AppDeps): Promise<Record<string, unknown>> {
  const now = deps.now();
  const prefs = await getLifePrefs(env);
  const today = todayKst(now);
  const p = kstParts(now);
  const last = await getSetting<string | null>(env.DB, LIFE_SCAN_KEY, null);
  const scanDue = last !== today && p.h >= prefs.scanHour;
  const lines: string[] = [];
  const fps: string[] = [];
  const categories = new Set<string>();
  const out: Record<string, unknown> = {};
  const dueFound: ReturnType<typeof dueCandidates> = [];
  const priceFound: { title: string; fingerprint: string }[] = [];

  if (scanDue) {
    out.refreshed = await refreshDueDates(env, now);
    const cands = dueCandidates(today, await listLife(env), await listDates(env, now));
    for (const c of cands) {
      if (await claimAlert(env.DB, now, { fingerprint: c.fingerprint, kind: c.kind, refId: c.refId, dueDate: c.date })) {
        dueFound.push(c);
        lines.push(c.title);
        fps.push(c.fingerprint);
        categories.add(c.category);
      }
    }
    await putSetting(env.DB, LIFE_SCAN_KEY, today, now);
    await pruneInbox(env, now).catch(() => undefined);
    await pruneAlerts(env.DB, now).catch(() => undefined);
    out.due = lines.length;
  }

  const ring = { current: env.RANG_ENCRYPTION_KEY, previous: env.RANG_ENCRYPTION_KEY_PREVIOUS };
  const name = async (r: PriceRow) => {
    try {
      return (JSON.parse(await decryptSecret(ring, r.payload_enc, 'rang-price')) as { name: string }).name;
    } catch {
      return r.domain;
    }
  };
  if (env.APP_MODE !== 'demo') {
    const price = await runPriceChecks(env, deps, name);
    out.priceChecked = price.checked;
    for (const a of price.alerts) {
      priceFound.push(a);
      lines.push(a.title);
      fps.push(a.fingerprint);
      categories.add('가격 감시');
    }
  }

  // 랭 4.5(R45-04): 통합 알림이 켜져 있으면 마감 하나하나를 알림 후보로(마감일을 함께 저장 → 다시 알리기 전 마감 재확인)
  if (lines.length && (await alertsOn(env).catch(() => false))) {
    for (const c of dueFound) await raiseAlert(env, now, { kind: 'life_due', causeKey: `life:${c.fingerprint}`, title: c.title, dueAt: c.date ? fromKst(Number(c.date.slice(0, 4)), Number(c.date.slice(5, 7)), Number(c.date.slice(8, 10)) + 1).toISOString() : null, ref: c.refId ?? null });
    for (const a of priceFound) await raiseAlert(env, now, { kind: 'price', causeKey: `price:${a.fingerprint}`, title: a.title });
    await markAlertsSent(env.DB, now, fps);
    out.queued = lines.length;
    // 방금 넣은 마감을 정책대로 바로 보낸다(조용한 시간·묶음이면 Agenda 가 나중에)
    out.delivery = await deliverAlerts(env, deps);
    return out;
  }
  if (lines.length) {
    const notify = await getNotifyPrefs(env);
    if (isQuietHour(now, notify)) {
      // 조용한 시간이면 보내지 않고 지문을 풀어 다음 점검 때 다시 계산되게 한다
      for (const f of fps) await run(env.DB, `DELETE FROM life_alerts WHERE fingerprint = ?`, f);
      await run(env.DB, `DELETE FROM settings WHERE key = ?`, LIFE_SCAN_KEY);
      out.held = lines.length;
      return out;
    }
    const detail = lines.length === 1 ? lines[0]! : `생활 정보 ${lines.length}건: ${lines.slice(0, 3).join(' / ')}${lines.length > 3 ? ' …' : ''}`;
    await run(env.DB, `INSERT INTO notifications (id, body, url, created_at) VALUES (?,?,?,?)`, newId('ntf'), detail.slice(0, 500), '/life', now.toISOString());
    const pushed = await sendPushAll(env, deps).catch(() => 0);
    const kakaoBody = prefs.kakaoDetail ? detail.slice(0, 200) : `확인할 생활 정보 ${lines.length}건(${[...categories].join('·')}) — 앱에서 확인`;
    const kakao = await sendKakaoToMe(env, deps, kakaoBody, env.PUBLIC_BASE_URL ? `${env.PUBLIC_BASE_URL}/life` : null).catch(() => false);
    await markAlertsSent(env.DB, now, fps);
    out.sent = { lines: lines.length, pushed, kakao };
  }
  return out;
}

/** 다가오는 일(화면·대화·계획 공용). days 안의 장부 날짜·사람 날짜, 목표 가격 도달 상품 */
export async function upcoming(env: Env, now: Date, days = 30): Promise<UpcomingDto[]> {
  const today = todayKst(now);
  const out: UpcomingDto[] = [];
  for (const r of await listLife(env)) {
    if (!r.nextDueDate || !r.nextDueLabel) continue;
    const left = diffDays(today, r.nextDueDate);
    if (left < 0 || left > days) continue;
    out.push({ ref: r.id, type: 'life', kind: r.kind, title: r.name, date: r.nextDueDate, daysLeft: left, label: DUE_LABEL[r.nextDueLabel] ?? '마감', href: '/life' });
  }
  for (const d of await listDates(env, now)) {
    if (d.calendarType === 'lunar' && !d.nextDate) {
      out.push({ ref: d.id, type: 'date', kind: d.kind, title: `${d.personName ? `${d.personName} ` : ''}${d.label || DATE_KIND_LABEL[d.kind]}`, date: null, daysLeft: null, label: `음력 ${d.month}/${d.day} — 올해 양력 날짜 입력 필요`, href: '/life' });
      continue;
    }
    if (d.daysLeft == null || d.daysLeft > days) continue;
    out.push({ ref: d.id, type: 'date', kind: d.kind, title: `${d.personName ? `${d.personName} ` : ''}${d.label || DATE_KIND_LABEL[d.kind]}`, date: d.nextDate, daysLeft: d.daysLeft, label: d.calendarType === 'lunar' ? '음력' : d.repeatYearly ? '매년' : DATE_KIND_LABEL[d.kind], href: '/life' });
  }
  for (const pw of await listPrice(env, now)) {
    if (pw.targetReached && !pw.stale) out.push({ ref: pw.id, type: 'price', kind: 'price', title: pw.name, date: null, daysLeft: null, label: `목표 가격 도달 ${formatMoney(pw.lastPriceMinor, pw.currency)}`, href: '/life' });
  }
  return out.sort((a, b) => (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999));
}

export async function lifeOverview(env: Env, now: Date): Promise<LifeOverviewDto> {
  const counts = await all<{ status: string; n: number }>(env.DB, `SELECT status, COUNT(*) AS n FROM inbox_items WHERE status IN ('new','classified','needs_confirmation') GROUP BY status`);
  const n = (s: string) => counts.find((c) => c.status === s)?.n ?? 0;
  const up = await upcoming(env, now, 7);
  const priceReached = (await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM price_watch_items WHERE status = 'active' AND target_minor IS NOT NULL AND last_price_minor IS NOT NULL AND last_price_minor <= target_minor AND last_ok_at IS NOT NULL AND last_ok_at >= ?`, new Date(now.getTime() - FRESH_POLICY.price!.freshMs).toISOString()))?.n ?? 0;
  return {
    inboxNew: n('new') + n('classified'),
    inboxNeedsConfirm: n('needs_confirmation'),
    today: up.filter((u) => u.daysLeft === 0 || u.daysLeft === 1 || (u.type === 'price' && u.daysLeft == null)),
    soon: up.filter((u) => u.daysLeft != null && u.daysLeft > 1),
    priceReached,
  };
}
