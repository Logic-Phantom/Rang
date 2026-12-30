// 변화 감지(순수 함수). 이전 관찰값과 새 관찰값을 비교해 "의미 있는 변화"만 돌려준다. AI 를 쓰지 않는다.
// - 처음 보는 원천은 기준값만 저장하고 알리지 않는다(최초 데이터로 알림 폭탄을 만들지 않음).
// - fingerprint 는 "무엇이 어떤 상태가 됐는지"를 담는다. 같은 상태로 남아 있으면 다시 알리지 않는다.
import type { NotifyPrefsDto } from '../../../shared/types';
import type { HqSnapshot } from '../connectors/hq';
import type { BriefSnapshot, ServiceKey } from '../connectors/morningbrief';
import { metric } from '../connectors/morningbrief';
import { kstDay, kstParts } from '../lib/time';
import { TOLD_BY_BRIEF } from '../notify/elsewhere';
import type { ChangeInput } from './store';

/** 짧은 결정적 해시(FNV-1a 32비트) — 긴 문장을 fingerprint 에 넣을 때 */
export function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

export interface Detected<S> {
  snapshot: S | null;
  changes: ChangeInput[];
}

// ---------------- AutoMateHQ ----------------
export interface HqObs {
  projects: Record<string, { name: string; status: 'ok' | 'failed' | 'attention' }>;
  incidents: string[];
}
export function normStatus(s: string): 'ok' | 'failed' | 'attention' {
  const v = s.toLowerCase();
  if (/^(ok|normal|healthy|success|green)$/.test(v)) return 'ok';
  if (/(fail|down|error|red|broken)/.test(v)) return 'failed';
  return 'attention';
}
export function hqObservation(hq: HqSnapshot): HqObs {
  return {
    projects: Object.fromEntries(hq.projects.map((p) => [String(p.id), { name: p.name, status: normStatus(p.status) }])),
    incidents: hq.openIncidents.map((i) => String(i.id)),
  };
}

export function detectHq(prev: HqObs | null, hq: HqSnapshot, now: Date): Detected<HqObs> {
  if (!hq.available) {
    return {
      snapshot: null,
      changes: [{ source: 'hq', category: 'system', kind: 'integration_error', severity: 'normal', title: 'AutoMateHQ 연동 오류', detail: hq.reason, fingerprint: `hq:unavailable:${kstDay(now)}` }],
    };
  }
  const cur = hqObservation(hq);
  if (!prev) return { snapshot: cur, changes: [] };
  const changes: ChangeInput[] = [];
  for (const [id, p] of Object.entries(cur.projects)) {
    const before = prev.projects[id]?.status;
    if (!before || before === p.status) continue;
    const href = hq.projects.find((x) => String(x.id) === id)?.href ?? null;
    if (p.status === 'failed') {
      changes.push({ source: 'hq', category: 'automation', kind: before === 'ok' ? 'ok_to_failed' : 'failed', severity: 'critical', title: `${p.name} 자동화 실패 전환`, detail: before === 'ok' ? '정상이던 작업이 실패로 바뀌었어요.' : null, href, ref: id, fingerprint: `hq:project:${id}:failed:${now.toISOString().slice(0, 13)}`, previous: { status: before }, current: { status: p.status } });
    } else if (p.status === 'ok') {
      changes.push({ source: 'hq', category: 'automation', kind: 'recovered', severity: 'info', title: `${p.name} 정상 복구`, href, ref: id, fingerprint: `hq:project:${id}:ok:${now.toISOString().slice(0, 13)}`, previous: { status: before }, current: { status: p.status } });
    } else if (!hq.openIncidents.some((i) => String(i.projectId ?? '') === id)) {
      // 같은 프로젝트의 장애가 열려 있으면 장애 알림 하나로 충분하다
      changes.push({ source: 'hq', category: 'automation', kind: 'attention', severity: 'normal', title: `${p.name} 확인 필요 상태`, href, ref: id, fingerprint: `hq:project:${id}:attention:${now.toISOString().slice(0, 13)}`, previous: { status: before }, current: { status: p.status } });
    }
  }
  for (const inc of hq.openIncidents) {
    if (prev.incidents.includes(String(inc.id))) continue;
    changes.push({ source: 'hq', category: 'automation', kind: 'incident', severity: /crit|error|high|major/i.test(inc.severity) ? 'critical' : 'normal', title: `새 장애: ${inc.projectName ? `${inc.projectName} — ` : ''}${inc.title}`, href: inc.projectId ? (hq.projects.find((x) => x.id === inc.projectId)?.href ?? null) : null, ref: String(inc.projectId ?? inc.id), fingerprint: `hq:incident:${inc.id}${inc.projectId ? `:p${inc.projectId}` : ''}` });
  }
  for (const t of hq.expiringTokens) {
    changes.push({ source: 'hq', category: 'system', kind: 'token_expiring', severity: 'normal', title: `토큰 만료 임박: ${t.name}`, detail: t.expiresAt, fingerprint: `hq:token:${t.name}:${t.expiresAt}` });
  }
  return { snapshot: cur, changes };
}

// ---------------- MorningBrief 수집 누락(예정된 작업 누락) ----------------
const SERVICE_LABEL: Record<ServiceKey, string> = { jarvis: '자비스(날씨)', fixedcost: '고정비', chiply: '칩플리(증시)', cheongyak: '청약' };
/** 09:30(KST)이 지나도 오늘 데이터가 없으면 "오늘 실행 누락" */
export function detectBriefMissing(brief: BriefSnapshot, now: Date): ChangeInput[] {
  const p = kstParts(now);
  if (p.h * 60 + p.min < 9 * 60 + 30) return [];
  const day = kstDay(now);
  if (!brief.available) {
    return [{ source: 'brief', category: 'system', kind: 'integration_error', severity: 'normal', title: '아침 브리핑 연동 오류', detail: brief.reason, fingerprint: `brief:unavailable:${day}` }];
  }
  const briefed = !!brief.generatedAt && kstDay(new Date(brief.generatedAt)) === day;
  const out: ChangeInput[] = [];
  for (const key of Object.keys(SERVICE_LABEL) as ServiceKey[]) {
    const s = brief.services[key];
    if (s?.fresh) continue;
    const auth = s?.state === 'auth';
    out.push({
      source: 'brief',
      category: auth ? 'system' : 'automation',
      kind: auth ? 'auth_error' : 'missed_run',
      severity: 'normal',
      title: auth ? `${SERVICE_LABEL[key]} 인증 만료` : `${SERVICE_LABEL[key]} 오늘 실행 누락`,
      detail: s?.fetchedAt ? `마지막 수집 ${s.fetchedAt}` : '오늘 데이터가 없어요.',
      ref: briefed ? TOLD_BY_BRIEF : null,
      fingerprint: `brief:missing:${key}:${day}`,
    });
  }
  return out;
}

// ---------------- 고정비 ----------------
export interface FixedObs {
  month: string;
  upcoming: string[];
}
interface Upcoming {
  day: string;
  name: string;
  amount: string | null;
  currency: string;
  kind: string;
}
export function upcomingOf(brief: BriefSnapshot): Upcoming[] {
  const r = brief.services.fixedcost?.report as { upcoming?: Upcoming[] } | null | undefined;
  return Array.isArray(r?.upcoming) ? r.upcoming.filter((u) => u && typeof u.day === 'string' && typeof u.name === 'string') : [];
}
export function detectFixedcost(prev: FixedObs | null, brief: BriefSnapshot, now: Date, prefs: Pick<NotifyPrefsDto, 'fixedcostThreshold'>): Detected<FixedObs> {
  const d = brief.services.fixedcost?.digest;
  if (!d) return { snapshot: null, changes: [] };
  const month = kstDay(now).slice(0, 7);
  const up = upcomingOf(brief);
  const cur: FixedObs = { month, upcoming: up.map((u) => `${u.day}|${u.name}`) };
  const changes: ChangeInput[] = [];
  const change = metric(d, '지난달 대비');
  if (change !== null && Math.abs(change) >= prefs.fixedcostThreshold) {
    const bucket = Math.sign(change) * Math.floor(Math.abs(change) / prefs.fixedcostThreshold);
    changes.push({ source: 'fixedcost', category: 'fixedcost', kind: 'big_change', severity: 'normal', title: `고정비 전월 대비 ${change > 0 ? '+' : ''}${Math.round(change * 10) / 10}%`, href: d.report_url ?? null, fingerprint: `fixedcost:change:${month}:${bucket}` });
  }
  const today = kstDay(now);
  const in2 = kstDay(new Date(now.getTime() + 2 * 86400_000));
  for (const u of up) {
    if (u.day >= today && u.day <= in2) {
      changes.push({ source: 'fixedcost', category: 'fixedcost', kind: 'due_soon', severity: 'normal', title: `결제 임박: ${u.name} (${u.day.slice(5).replace('-', '/')})`, href: d.report_url ?? null, fingerprint: `fixedcost:due:${u.day}:${fnv(u.name)}` });
    }
  }
  if (prev && prev.month === month) {
    for (const u of up) {
      const k = `${u.day}|${u.name}`;
      if (prev.upcoming.includes(k) || u.day < today) continue;
      changes.push({ source: 'fixedcost', category: 'fixedcost', kind: 'new_expense', severity: 'normal', title: `새 지출 예정: ${u.name} (${u.day.slice(5).replace('-', '/')})`, href: d.report_url ?? null, fingerprint: `fixedcost:new:${fnv(k)}` });
    }
  }
  return { snapshot: cur, changes };
}

// ---------------- 시장 ----------------
export function detectMarket(brief: BriefSnapshot, prefs: Pick<NotifyPrefsDto, 'marketThreshold'>): ChangeInput[] {
  const d = brief.services.chiply?.digest;
  if (!d) return [];
  const out: ChangeInput[] = [];
  for (const label of ['SOX', '나스닥', 'S&P500']) {
    const v = metric(d, label);
    if (v === null || Math.abs(v) < prefs.marketThreshold) continue;
    out.push({ source: 'market', category: 'market', kind: 'big_move', severity: 'normal', title: `${label} ${v > 0 ? '+' : ''}${v.toFixed(2)}%`, href: d.report_url ?? null, fingerprint: `market:${label}:${d.date}` });
  }
  return out;
}

/** 보유 종목: 이전 관찰가 대비 또는 하루 기준 변동률. 종목명은 기록하지 않고 id 만 남긴다(이름은 화면에서 복호화해 붙임). */
export interface HoldingObs {
  [id: string]: { price: number; day: string };
}
export function detectHoldings(prev: HoldingObs | null, quotes: { id: string; price: number }[], now: Date, prefs: Pick<NotifyPrefsDto, 'marketThreshold'>): Detected<HoldingObs> {
  const day = kstDay(now);
  const cur: HoldingObs = {};
  const changes: ChangeInput[] = [];
  for (const q of quotes) {
    const before = prev?.[q.id];
    // 하루의 첫 관찰가를 기준으로 삼는다(같은 날 안에서 비교)
    cur[q.id] = before && before.day === day ? before : { price: q.price, day };
    if (!before || before.day !== day || before.price <= 0) continue;
    const pct = ((q.price - before.price) / before.price) * 100;
    if (Math.abs(pct) < prefs.marketThreshold) continue;
    const bucket = Math.sign(pct) * Math.floor(Math.abs(pct) / prefs.marketThreshold);
    changes.push({ source: 'holdings', category: 'market', kind: 'holding_move', severity: 'normal', title: `보유 종목 변동 ${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`, ref: q.id, href: '/settings', fingerprint: `holding:${q.id}:${day}:${bucket}` });
  }
  return { snapshot: cur, changes };
}

// ---------------- 청약 ----------------
export interface CheongyakObs {
  lines: string[];
}
/**
 * 한 줄에서 이름과 날짜를 뽑는다. 같은 공고가 날마다 "접수 12/29~12/30 D-2" → "D-1" → "접수중 ~12/30 마감 D-day"로 바뀌므로
 * D-숫자와 상태 말은 비교에서 뺀다(그대로 비교해 매일 "일정 변경"·"신규"가 갔다, 2026-12-28).
 */
export function parseCheongyakLine(line: string): { name: string; start: string | null; end: string | null; dday: number | null } {
  const name = line.replace(/\s*(?:\d+\s*건|접수|당첨|발표|계약|마감|모집|청약일|~|\d{1,2}\/\d{1,2}|D-).*$/i, '').replace(/\s+/g, ' ').trim();
  const md = [...line.matchAll(/(\d{1,2})\/(\d{1,2})/g)].map((m) => `${m[1]!.padStart(2, '0')}/${m[2]!.padStart(2, '0')}`);
  const d = /D-(day|\d+)/i.exec(line)?.[1];
  // "~12/28"처럼 끝만 적힌 줄은 시작을 모른다
  return { name: name || line, start: md.length && !/~\s*\d/.test(line.slice(0, line.indexOf('/'))) ? md[0]! : null, end: md.at(-1) ?? null, dday: d === undefined ? null : /day/i.test(d) ? 0 : Number(d) };
}
/** 오늘(KST)부터 그 날짜까지 며칠. 연말에는 이듬해로 본다 */
export function daysTo(md: string, now: Date): number {
  const today = kstDay(now);
  const at = (y: number) => Math.round((Date.parse(`${y}-${md.replace('/', '-')}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400_000);
  const n = at(Number(today.slice(0, 4)));
  return n < -180 ? at(Number(today.slice(0, 4)) + 1) : n;
}

/** 공고 하나에 알림은 하나: 날짜 변경 > 마감·시작 임박 > 신규 */
export function detectCheongyak(prev: CheongyakObs | null, brief: BriefSnapshot, now: Date, prefs: Pick<NotifyPrefsDto, 'cheongyakKeywords'>): Detected<CheongyakObs> {
  const d = brief.services.cheongyak?.digest;
  if (!d) return { snapshot: null, changes: [] };
  const lines = d.lines.map((l) => l.trim()).filter(Boolean);
  const cur: CheongyakObs = { lines };
  const changes: ChangeInput[] = [];
  const day = kstDay(now);
  const known = new Map((prev?.lines ?? []).map((l) => [parseCheongyakLine(l).name, l]));
  for (const l of lines) {
    const x = parseCheongyakLine(l);
    const base = { source: 'cheongyak', category: 'cheongyak', severity: 'normal', href: d.report_url ?? null } as const;
    const before = known.get(x.name);
    const old = before === undefined ? null : parseCheongyakLine(before);
    if (old && ((x.end && old.end && x.end !== old.end) || (x.start && old.start && x.start !== old.start))) {
      changes.push({ ...base, kind: 'schedule_changed', title: `청약 일정 변경: ${l}`.slice(0, 100), detail: `이전: ${before}`.slice(0, 200), fingerprint: `cheongyak:changed:${fnv(`${x.name}|${x.start}|${x.end}`)}` });
      continue;
    }
    const left = x.end ? daysTo(x.end, now) : x.dday;
    if (left !== null ? left >= 0 && left <= 1 : /마감/.test(l)) {
      changes.push({ ...base, kind: 'deadline', title: `청약 마감 임박: ${l}`.slice(0, 100), fingerprint: `cheongyak:deadline:${fnv(x.name)}:${day}` });
      continue;
    }
    if (x.start && daysTo(x.start, now) === 1) {
      changes.push({ ...base, kind: 'deadline', title: `청약 접수 시작: ${l}`.slice(0, 100), fingerprint: `cheongyak:open:${fnv(`${x.name}|${x.start}`)}` });
      continue;
    }
    if (!prev || old) continue;
    const interested = prefs.cheongyakKeywords.length === 0 || prefs.cheongyakKeywords.some((kw) => l.includes(kw));
    changes.push({ ...base, kind: 'new_item', severity: interested ? 'normal' : 'info', title: `청약 신규: ${l}`.slice(0, 100), fingerprint: `cheongyak:new:${fnv(x.name)}` });
  }
  return { snapshot: cur, changes };
}

// ---------------- 시스템 ----------------
export function detectSystem(input: { kakao: { connected: boolean; refreshExp: string | null; lastError: { at: string; status: number } | null }; calendar: { connected: boolean; needsReauth: boolean; lastError: { at: string } | null } }, now: Date): ChangeInput[] {
  const out: ChangeInput[] = [];
  const k = input.kakao;
  if (k.connected && k.refreshExp) {
    const left = new Date(k.refreshExp).getTime() - now.getTime();
    if (left < 7 * 86400_000) out.push({ source: 'system', category: 'system', kind: 'oauth_expiring', severity: 'normal', title: '카카오 연결 만료 임박', detail: `${k.refreshExp.slice(0, 10)}까지. 설정에서 다시 연결하세요.`, href: '/settings', fingerprint: `kakao:refresh:${k.refreshExp.slice(0, 10)}` });
  }
  if (k.lastError) out.push({ source: 'system', category: 'system', kind: 'integration_error', severity: 'normal', title: '카카오 발송 실패', detail: `HTTP ${k.lastError.status}`, href: '/settings', fingerprint: `kakao:error:${k.lastError.at}` });
  const c = input.calendar;
  if (c.needsReauth) out.push({ source: 'system', category: 'system', kind: 'oauth_reauth', severity: 'critical', title: 'Google 캘린더 다시 연결 필요', detail: '토큰이 만료됐거나 권한이 취소됐어요.', href: '/settings', fingerprint: `calendar:reauth:${c.lastError?.at ?? kstDay(now)}` });
  return out;
}

/** 오래 도는 실행: 45분 넘게 in_progress */
export function detectLongRunning(execs: { id: string; name: string; status: string; startedAt: string | null; href: string | null }[], now: Date): ChangeInput[] {
  return execs
    .filter((e) => e.status === 'in_progress' && e.startedAt && now.getTime() - new Date(e.startedAt).getTime() > 45 * 60_000)
    .map((e) => ({ source: 'workflow', category: 'automation' as const, kind: 'long_running', severity: 'normal' as const, title: `${e.name} 자동화가 45분 넘게 실행 중`, href: e.href, ref: e.id, fingerprint: `workflow:long:${e.id}` }));
}
