// 오늘의 실행 계획: 이미 있는 데이터(MorningBrief·HQ·실행 기록·변화·리마인더·승인 대기·캘린더·루틴·기억)를 모아
// 일반 코드로 점수를 매기고 정렬한다. AI 를 부르지 않는다(필요하면 대화의 LLM 경로가 이 결과를 근거로 문장만 다듬는다).
// - 데이터가 없으면 "없음", 오늘 것이 아니면 마지막 갱신 시각을 적는다. 확인 못 한 일정·금액을 만들지 않는다.
// - 우선순위 가중치는 PLAN_RULES 에 모아 두고 settings 'plan.rules' 로 덮어쓸 수 있다.
// - MorningBrief 와 HQ 의 카톡을 다시 보내지 않는다. 그쪽에서 온 항목은 via 로 표시하고, 루틴 카톡에서는 뺀다(D-84).
import type { DailyPlanDto, PlanItemDto, PlanSection } from '../../../shared/types';
import type { Via } from '../../../shared/alerts';
import type { UpcomingDto } from '../../../shared/life';
import { upcoming } from '../life/due';
import { awaitingApprovals, remindersBetween, searchMemories } from '../agent/repo';
import { CalendarNotConnected, calendarStatus, listEvents, notConnectedText, type CalEvent } from '../connectors/gcal';
import { loadHq } from '../connectors/hq';
import { loadBrief, needsUmbrella, type BriefSnapshot } from '../connectors/morningbrief';
import type { AppDeps, Env } from '../env';
import { all } from '../lib/db';
import { getSetting } from '../lib/kv';
import { fromKst, kstDay, kstParts } from '../lib/time';
import { coveredBy } from '../notify/elsewhere';
import { listRoutines } from '../routines/engine';
import { daysTo, parseCheongyakLine, upcomingOf } from '../watch/detect';
import { listChanges } from '../watch/store';
import { workflowList } from '../workflows/tracker';

export const PLAN_RULES = {
  workflowFailed: 90,
  criticalChange: 85,
  eventWithin2h: 80,
  paymentDueSoon: 75,
  approvalPending: 70,
  memoryCritical: 65,
  eventToday: 60,
  reminderToday: 55,
  cheongyakDeadline: 50,
  cheongyakOpen: 40,
  paymentThisWeek: 45,
  memoryHigh: 40,
  workflowRunning: 38,
  normalChange: 35,
  missingData: 30,
  eventLater: 25,
  routineToday: 20,
  /** 랭 4.0: 생활 장부 마감(오늘·내일), 기념일·약속(오늘·내일), 목표 가격 도달 */
  lifeDueSoon: 72,
  lifeDateSoon: 58,
  lifeThisWeek: 42,
  priceReached: 22,
  /** 가장 중요한 일에 올릴 개수 */
  topCount: 3,
};
export type PlanRules = typeof PLAN_RULES;
export const PLAN_RULES_KEY = 'plan.rules';

const hhmm = (iso: string) => {
  const p = kstParts(new Date(iso));
  return `${String(p.h).padStart(2, '0')}:${String(p.min).padStart(2, '0')}`;
};
const md = (iso: string) => {
  const p = kstParts(new Date(iso));
  return `${p.m}/${p.d}(${'일월화수목금토'[p.dow]})`;
};

export function planRange(range: 'today' | 'week', now: Date) {
  const p = kstParts(now);
  const start = fromKst(p.y, p.m, p.d, 0, 0);
  const end = fromKst(p.y, p.m, p.d + (range === 'today' ? 1 : 7), 0, 0);
  return { start, end };
}

interface Collected {
  brief: BriefSnapshot | null;
  hqIncidents: { title: string; projectName?: string | null }[] | null;
  hqAt: string | null;
  executions: { id: string; name: string; status: string; at: string; href: string | null; error: string | null; key: string }[];
  changes: { id: string; title: string; severity: string; detail: string | null; href: string | null; at: string; category: string; via?: Via | null }[];
  reminders: { id: string; title: string; due_at: string }[];
  approvals: { id: string; title: string; risk: string; created_at: string }[];
  events: CalEvent[] | null;
  calendarNote: string | null;
  routines: { title: string; next: string }[];
  memories: { id: string; text: string; importance: string; expiresAt: string | null; category: string }[];
  /** 랭 4.0 생활 정보(없으면 생략) */
  life?: UpcomingDto[];
}

/** 순수 함수: 모은 데이터 → 점수 매긴 항목·요약(테스트 대상) */
export function buildPlan(c: Collected, range: 'today' | 'week', now: Date, rules: PlanRules = PLAN_RULES): DailyPlanDto {
  const { start, end } = planRange(range, now);
  const items: PlanItemDto[] = [];
  const add = (section: PlanSection, kind: string, title: string, score: number, extra: Partial<PlanItemDto> = {}) =>
    items.push({ id: `${kind}:${items.length}`, section, kind, title, detail: null, at: null, href: null, score, ...extra });

  // 실행 실패·진행 중(최근 24시간)
  const allowed = new Set(c.executions.map((e) => e.key));
  for (const e of c.executions) {
    if (['failed', 'timed_out', 'unknown', 'cancelled'].includes(e.status)) {
      add('check', 'workflow_failed', `${e.name} 자동화 ${e.status === 'failed' ? '실행 실패' : '결과 확인 필요'} (${hhmm(e.at)})`, rules.workflowFailed, { detail: e.error, href: e.href, at: e.at });
      if (allowed.has(e.key)) add('optional', 'rerun', `“${e.name} 다시 실행해 줘”라고 하면 승인 카드로 다시 돌릴 수 있어요`, 10, { href: '/tasks' });
    } else add('check', 'workflow_running', `${e.name} 자동화 실행 중`, rules.workflowRunning, { href: e.href, at: e.at });
  }
  // 변화 감지(확인 안 한 것)
  for (const ch of c.changes) {
    if (ch.category === 'workflow') continue; // 실행 결과는 위에서 한 번만
    add(ch.severity === 'critical' ? 'check' : 'easy_to_miss', 'change', ch.title, ch.severity === 'critical' ? rules.criticalChange : rules.normalChange, { detail: ch.detail, href: ch.href, at: ch.at, via: ch.via });
  }
  // 승인 대기
  for (const a of c.approvals) add('check', 'approval', `승인 대기: ${a.title} (${a.risk})`, rules.approvalPending, { href: '/tasks', at: a.created_at });
  // 일정
  const nowMs = now.getTime();
  const evs = (c.events ?? []).filter((e) => new Date(e.end) > start && new Date(e.start) < end);
  for (const e of evs) {
    const s = new Date(e.start).getTime();
    const today = kstDay(new Date(e.start)) === kstDay(now);
    const score = !e.allDay && s >= nowMs && s - nowMs <= 2 * 3600_000 ? rules.eventWithin2h : today ? rules.eventToday : rules.eventLater;
    const when = e.allDay ? `${range === 'week' ? md(e.start) + ' ' : ''}종일` : `${range === 'week' ? md(e.start) + ' ' : ''}${hhmm(e.start)}~${hhmm(e.end)}`;
    add('schedule', 'event', `${when} ${e.title}${e.recurring ? ' (반복)' : ''}`, score, { href: e.href, at: e.start });
  }
  // 겹치는 일정
  const timed = evs.filter((e) => !e.allDay).sort((a, b) => a.start.localeCompare(b.start));
  for (let i = 1; i < timed.length; i++) {
    if (new Date(timed[i]!.start) < new Date(timed[i - 1]!.end)) add('check', 'conflict', `일정 겹침: ${timed[i - 1]!.title} · ${timed[i]!.title}`, rules.eventToday + 5, { at: timed[i]!.start });
  }
  // 리마인더
  for (const r of c.reminders) add('easy_to_miss', 'reminder', `${range === 'week' ? md(r.due_at) + ' ' : ''}${hhmm(r.due_at)} ${r.title.replace(/^알림:\s*/, '')}`, kstDay(new Date(r.due_at)) === kstDay(now) ? rules.reminderToday : rules.reminderToday - 15, { href: '/tasks', at: r.due_at });
  // 결제 예정(고정비 보고서에 있을 때만, 금액은 지어내지 않는다)
  if (c.brief?.services.fixedcost?.digest) {
    const today = kstDay(now);
    const tomorrow = kstDay(new Date(nowMs + 86400_000));
    const last = kstDay(new Date(end.getTime() - 1));
    for (const u of upcomingOf(c.brief)) {
      if (u.day < today || u.day > last) continue;
      const soon = u.day <= tomorrow;
      const label = u.kind === 'TRIAL_END' ? '체험 종료' : u.kind === 'CARD_DUE' ? '카드 결제일' : '결제 예정';
      add('easy_to_miss', 'payment', `${u.day === today ? '오늘' : u.day === tomorrow ? '내일' : u.day.slice(5).replace('-', '/')} ${u.name} ${label}`, soon ? rules.paymentDueSoon : rules.paymentThisWeek, { href: c.brief.services.fixedcost.digest.report_url ?? null, via: 'brief' });
    }
  }
  // 날씨: 우산(오늘 계획일 때만, 오늘 데이터일 때만)
  const jd = c.brief?.services.jarvis;
  if (range === 'today' && jd?.fresh && jd.digest && needsUmbrella(jd)) add('easy_to_miss', 'weather', '우산 챙기기(오늘 비 예보)', rules.paymentThisWeek, { href: jd.digest.report_url ?? null, via: 'brief' });
  // 청약 마감·접수 시작. "마감"이나 "D-1"이라는 글자만 보지 않는다: "접수 12/31~01/06 D-1"은 마감이 아니라 접수 시작 하루 전이고, "마감 D-21"은 아직 멀었다
  for (const l of c.brief?.services.cheongyak?.digest?.lines ?? []) {
    const x = parseCheongyakLine(l);
    const within = range === 'today' ? 1 : 6;
    const left = x.end ? daysTo(x.end, now) : x.dday;
    const opens = x.start ? daysTo(x.start, now) : null;
    const extra = { href: c.brief?.services.cheongyak?.digest?.report_url ?? null, via: 'brief' as const };
    if (left !== null ? left >= 0 && left <= within : /마감/.test(l)) add('easy_to_miss', 'cheongyak', `청약: ${l}`, rules.cheongyakDeadline, extra);
    else if (opens !== null && opens >= 1 && opens <= within) add('easy_to_miss', 'cheongyak', `${opens === 1 ? '청약 접수 시작' : '청약 접수 예정'}: ${l}`, rules.cheongyakOpen, extra);
  }
  // 중요한 기억(매우 중요·중요, 일정 기억은 기간 안 날짜만)
  for (const m of c.memories) {
    if (m.category === 'schedule' && m.expiresAt && (new Date(m.expiresAt) < start || new Date(m.expiresAt).getTime() - 86400_000 > end.getTime())) continue;
    if (m.importance === 'critical') add('easy_to_miss', 'memory', `기억: ${m.text}`, rules.memoryCritical, { href: '/memory' });
    else if (m.importance === 'high' && (m.category === 'schedule' || m.category === 'project')) add('easy_to_miss', 'memory', `기억: ${m.text}`, rules.memoryHigh, { href: '/memory' });
  }
  // HQ 열린 장애(변화로 이미 잡히지 않았을 때)
  for (const i of c.hqIncidents ?? []) if (!items.some((x) => x.title.includes(i.title))) add('check', 'hq_incident', `HQ 장애: ${i.projectName ? `${i.projectName} — ` : ''}${i.title}`, rules.criticalChange - 5, { via: coveredBy({ source: 'hq', kind: 'incident', title: i.title }) });
  // 데이터 누락
  const sources: DailyPlanDto['sources'] = [];
  const LABEL = { jarvis: '날씨', fixedcost: '고정비', chiply: '증시', cheongyak: '청약' } as const;
  if (!c.brief || !c.brief.available) {
    sources.push({ key: 'brief', label: '아침 브리핑', state: 'missing', updatedAt: null, note: c.brief?.reason ?? null });
    add('check', 'missing', '아침 브리핑을 읽지 못했어요', rules.missingData, { detail: c.brief?.reason ?? null });
  } else {
    for (const k of Object.keys(LABEL) as (keyof typeof LABEL)[]) {
      const s = c.brief.services[k];
      sources.push({ key: k, label: LABEL[k], state: s?.fresh && !s.digestEmpty ? 'ok' : s ? 'stale' : 'missing', updatedAt: s?.fetchedAt ?? c.brief.generatedAt, note: !s?.fresh ? '오늘 데이터 없음' : s.digestEmpty ? EMPTY_NOTE : null });
    }
    // 자료가 없어서 빠진 것을 "챙길 일 없음"으로 읽히지 않게 한다
    const late = sources.filter((s) => s.state !== 'ok').map((s) => s.label);
    if (late.length) add('check', 'missing', `오늘 자료가 없거나 비어 있어요: ${late.join('·')}`, rules.missingData);
  }
  sources.push({ key: 'hq', label: 'HQ', state: c.hqIncidents ? 'ok' : 'missing', updatedAt: c.hqAt, note: null });
  sources.push({ key: 'calendar', label: '캘린더', state: c.events ? 'ok' : 'disconnected', updatedAt: c.events ? now.toISOString() : null, note: c.calendarNote });
  // 생활 정보: 오늘 실제로 처리할 것만(마감 오늘·내일, 기념일 오늘·내일, 목표 가격 도달). 이번 주 계획이면 7일 안
  for (const u of c.life ?? []) {
    if (u.type === 'price') {
      add('optional', 'price', `가격 감시: ${u.title} ${u.label}`, rules.priceReached, { href: u.href });
      continue;
    }
    if (u.daysLeft == null) continue;
    const soon = u.daysLeft <= 1;
    if (range === 'today' && !soon) continue;
    const when = u.daysLeft === 0 ? '오늘' : u.daysLeft === 1 ? '내일' : `${u.daysLeft}일 뒤`;
    const score = soon ? (u.type === 'date' ? rules.lifeDateSoon : rules.lifeDueSoon) : rules.lifeThisWeek;
    add(u.type === 'date' ? 'schedule' : 'easy_to_miss', u.type === 'date' ? 'life_date' : 'life_due', `${when} ${u.title} ${u.label}`, score, { href: u.href, at: u.date ? `${u.date}T00:00:00+09:00` : null });
  }
  // 루틴(선택)
  for (const r of c.routines) add('optional', 'routine', `${hhmm(r.next)} 루틴: ${r.title}`, rules.routineToday, { href: '/settings', at: r.next });

  // 가장 중요한 일: 일정 외에서 점수 상위 N개를 top 으로 옮긴다
  const ranked = items.filter((i) => i.section !== 'optional').sort((a, b) => b.score - a.score);
  for (const it of ranked.slice(0, rules.topCount)) if (it.score >= rules.normalChange) it.section = 'top';
  items.sort((a, b) => b.score - a.score || (a.at ?? '').localeCompare(b.at ?? ''));

  const n = (s: PlanSection) => items.filter((i) => i.section === s).length;
  const evCount = items.filter((i) => i.kind === 'event').length;
  const checkCount = items.filter((i) => i.section === 'check' || (i.section === 'top' && i.kind !== 'event')).length;
  const summary =
    items.length === 0
      ? range === 'today'
        ? '오늘 따로 챙길 일은 찾지 못했어요.'
        : '이번 주 따로 챙길 일은 찾지 못했어요.'
      : `${range === 'today' ? '오늘' : '이번 주'} 확인할 일 ${checkCount}개, 일정 ${evCount}개, 놓치기 쉬운 일 ${n('easy_to_miss')}개.`;
  return { range, generatedAt: now.toISOString(), summary, items, sources };
}

/** 데이터 모으기. 원천 하나가 실패해도 계획은 나온다. */
export async function collectPlan(env: Env, deps: AppDeps, range: 'today' | 'week'): Promise<Collected> {
  const now = deps.now();
  const { start, end } = planRange(range, now);
  const safe = async <T>(p: Promise<T>, fallback: T): Promise<T> => p.catch(() => fallback);
  const since = new Date(now.getTime() - 24 * 3600_000).toISOString();
  const [brief, hq, execRows, changes, reminders, approvals, routines, memories] = await Promise.all([
    safe(loadBrief(env, deps), null),
    safe(loadHq(env, deps), null),
    safe(
      all<{ id: string; name: string; status: string; at: string; href: string | null; error: string | null; key: string; retried: number }>(
        env.DB,
        `SELECT e.execution_id AS id, e.workflow_name AS name, e.status, COALESCE(e.completed_at, e.requested_at) AS at, e.github_run_url AS href, e.error_message AS error, e.workflow_id AS key,
                (SELECT COUNT(*) FROM workflow_executions r WHERE r.retry_of = e.execution_id) AS retried
           FROM workflow_executions e
          WHERE e.requested_at >= ? AND e.status IN ('failed','timed_out','unknown','cancelled','dispatching','accepted','queued','in_progress')
          ORDER BY e.requested_at DESC LIMIT 10`,
        since,
      ),
      [],
    ),
    safe(listChanges(env.DB, { unackedOnly: true, sinceIso: new Date(now.getTime() - 48 * 3600_000).toISOString(), limit: 20 }), []),
    safe(remindersBetween(env.DB, now.toISOString(), end.toISOString()), []),
    safe(awaitingApprovals(env.DB), []),
    safe(listRoutines(env.DB), []),
    safe(searchMemories(env.DB, now, { limit: 100 }), []),
  ]);
  const life = await safe(upcoming(env, now, range === 'today' ? 1 : 7), [] as UpcomingDto[]);
  // 같은 워크플로는 가장 최근 것만(재실행했으면 이전 실패는 빼기)
  const seen = new Set<string>();
  const executions = execRows.filter((e) => e.retried === 0 && !seen.has(e.key) && (seen.add(e.key), true));
  const allowed = new Set(workflowList(env).map((w) => w.key));
  let events: CalEvent[] | null = null;
  let calendarNote: string | null = null;
  const cal = await safe(calendarStatus(env), null);
  if (cal?.connected) {
    try {
      events = await listEvents(env, deps, start, end);
    } catch (err) {
      calendarNote = err instanceof CalendarNotConnected ? notConnectedText(err.reason) : '캘린더를 읽지 못했어요.';
    }
  } else calendarNote = cal?.needsReauth ? notConnectedText('reauth') : cal?.configured ? notConnectedText('not_connected') : notConnectedText('not_configured');
  return {
    brief,
    hqIncidents: hq?.available ? hq.openIncidents : null,
    hqAt: hq?.generatedAt ?? null,
    executions: executions.map((e) => ({ ...e, key: allowed.has(e.key) ? e.key : `_${e.key}` })),
    // 복구 소식은 할 일이 아니다
    changes: changes.filter((c) => c.kind !== 'recovered').map((c) => ({ id: c.id, title: c.title, severity: c.severity, detail: c.detail, href: c.href, at: c.detectedAt, category: c.category, via: c.via })),
    reminders,
    approvals,
    events,
    calendarNote,
    routines: routines.filter((r) => !r.paused && r.nextRunAt && new Date(r.nextRunAt) >= now && new Date(r.nextRunAt) < end).map((r) => ({ title: r.title, next: r.nextRunAt! })),
    memories: memories.map((m) => ({ id: m.id, text: m.text, importance: m.importance, expiresAt: m.expiresAt, category: m.category })),
    life,
  };
}

export async function dailyPlan(env: Env, deps: AppDeps, range: 'today' | 'week'): Promise<DailyPlanDto> {
  const rules = { ...PLAN_RULES, ...(await getSetting<Partial<PlanRules>>(env.DB, PLAN_RULES_KEY, {})) };
  return buildPlan(await collectPlan(env, deps, range), range, deps.now(), rules);
}

const SECTION_TITLE: Record<PlanSection, string> = { top: '가장 중요한 일', schedule: '일정', easy_to_miss: '놓치기 쉬운 일', check: '확인이 필요한 항목', optional: '선택해서 할 수 있는 일' };

const EMPTY_NOTE = '오늘 자료가 비어 있음';
/** 캘린더 일정이 없는 이유: 연결 전, 연결 만료, 잠깐 못 읽음은 할 일이 다르다 */
function calendarWhy(plan: DailyPlanDto): string {
  const note = plan.sources.find((x) => x.key === 'calendar')?.note ?? '';
  return /만료/.test(note) ? '캘린더 연결 만료' : /읽지 못/.test(note) ? '캘린더를 읽지 못함' : '캘린더 연결 안 됨';
}

/** 대화·루틴용 문장. 섹션이 비면 "없음"을 적는다. 데이터 상태(마지막 갱신)는 맨 끝에. */
export function planText(plan: DailyPlanDto): string {
  const lines: string[] = [plan.summary];
  for (const s of ['top', 'schedule', 'easy_to_miss', 'check', 'optional'] as PlanSection[]) {
    const its = plan.items.filter((i) => i.section === s);
    if (s === 'optional' && its.length === 0) continue;
    lines.push('', `[${SECTION_TITLE[s]}]`);
    if (!its.length) {
      // 일정이 모두 [가장 중요한 일]로 올라갔으면 "없음" 대신 그렇다고 적는다(요약의 일정 수와 어긋나 보이지 않게)
      const promoted = s === 'schedule' && plan.items.some((i) => i.section === 'top' && i.kind === 'event');
      lines.push(s === 'schedule' ? (promoted ? '— 위 [가장 중요한 일]에 포함' : plan.sources.find((x) => x.key === 'calendar')?.state === 'disconnected' ? `— ${calendarWhy(plan)}` : '— 없음') : '— 없음');
    }
    its.slice(0, s === 'schedule' ? 8 : 6).forEach((i, n) => lines.push(`${s === 'top' ? `${n + 1}.` : '—'} ${i.title}${i.detail && s !== 'schedule' ? ` · ${i.detail}` : ''}`));
  }
  const stale = plan.sources.filter((s) => s.state !== 'ok');
  if (stale.length) {
    lines.push('', '[데이터 상태]');
    for (const s of stale) lines.push(`— ${s.label}: ${s.state === 'disconnected' ? calendarWhy(plan).replace(/^캘린더(를)?\s*/, '') : s.note === EMPTY_NOTE ? EMPTY_NOTE : s.state === 'stale' ? `오늘 것 아님${s.updatedAt ? ` · 마지막 갱신 ${md(s.updatedAt)} ${hhmm(s.updatedAt)}` : ''}` : '없음'}`);
  }
  return lines.join('\n');
}
