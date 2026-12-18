// R50-01 기본 규칙 8개. 원천은 요청한 규칙이 실제로 부를 때만 읽는다(Sources 의 지연 로더).
// 원칙: 오래된 값·추론만으로 확정 경고를 만들지 않는다(uncertainty 에 적고 영향을 낮춤). AI 없음.
import type { InsightAction, InsightEvidence, InsightImpact, InsightRuleId } from '../../../shared/insight';
import type { LifeRecordDto, PriceWatchDto } from '../../../shared/life';
import type { GoalDto } from '../../../shared/types';
import type { BriefSnapshot } from '../connectors/morningbrief';
import { metric, won } from '../connectors/morningbrief';
import type { CalEvent } from '../connectors/gcal';
import { fmtKst, fromKst, kstDay, kstParts } from '../lib/time';
import { freeSlots, slotsAtLeast } from '../plan/slots';

export interface Sources {
  now: Date;
  /** 앞으로 3일 일정. 연결이 없거나 실패하면 ok:false + 이유 */
  events(): Promise<{ ok: boolean; events: CalEvent[]; note: string | null }>;
  brief(): Promise<BriefSnapshot>;
  life(): Promise<LifeRecordDto[]>;
  dates(): Promise<{ id: string; label: string; personName: string | null; nextDate: string | null; daysLeft: number | null; kind: string }[]>;
  openTasks(): Promise<{ id: string; title: string; status: string; updatedAt: string; dueAt: string | null }[]>;
  prices(): Promise<PriceWatchDto[]>;
  failedRuns(): Promise<{ id: string; key: string | null; name: string; at: string }[]>;
  goals(): Promise<(GoalDto & { lastProgressAt: string | null })[]>;
  prepMinutes: number | null;
}

export interface Cand {
  ruleId: InsightRuleId;
  target: string;
  title: string;
  facts: string[];
  finding: string;
  evidence: InsightEvidence[];
  impact: InsightImpact;
  deadline: string | null;
  uncertainty: string | null;
  action: InsightAction | null;
  release: string;
}

const H = 3600_000;
const D = 86400_000;
const when = (iso: string) => fmtKst(new Date(iso));
const ev = (e: CalEvent): InsightEvidence => ({ type: 'event', id: e.id, version: e.etag ?? `${e.start}|${e.end}`, label: `${e.title} ${when(e.start)}`, asOf: null, href: e.href });
const norm = (s: string) => s.toLowerCase().replace(/[\s()[\]·._-]/g, '');

// 1. 일정·준비시간 충돌 — 겹침은 확정, 준비시간은 사용자가 넣은 값 기준
export async function scheduleConflict(s: Sources): Promise<Cand[]> {
  const r = await s.events();
  if (!r.ok) return [];
  const until = s.now.getTime() + 2 * D;
  const list = r.events.filter((e) => !e.allDay && new Date(e.end).getTime() > s.now.getTime() && new Date(e.start).getTime() < until).sort((a, b) => a.start.localeCompare(b.start));
  const out: Cand[] = [];
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i]!;
      const b = list[j]!;
      const gapMin = (new Date(b.start).getTime() - new Date(a.end).getTime()) / 60_000;
      const prep = s.prepMinutes;
      if (gapMin >= (prep ?? 0)) break;
      const overlap = gapMin < 0;
      out.push({
        ruleId: 'schedule_conflict',
        target: [a.id, b.id].sort().join('+'),
        title: overlap ? `“${a.title}”과 “${b.title}” 시간이 겹쳐요` : `“${b.title}” 앞 준비 시간이 ${Math.max(0, Math.round(gapMin))}분뿐이에요`,
        facts: [`${a.title}: ${when(a.start)}~${fmtKst(new Date(a.end)).split(' ').pop()}`, `${b.title}: ${when(b.start)}~${fmtKst(new Date(b.end)).split(' ').pop()}`],
        finding: overlap ? `${Math.round(-gapMin)}분 겹침` : `설정한 준비 시간 ${prep}분보다 ${Math.round(prep! - gapMin)}분 모자람`,
        evidence: [ev(a), ev(b), ...(overlap ? [] : [{ type: 'setting' as const, id: 'insight.prepMinutes', version: String(prep), label: `준비 시간 ${prep}분(내가 정한 값)`, asOf: null, href: '/settings' }])],
        impact: overlap ? 'high' : 'medium',
        deadline: a.start,
        uncertainty: null,
        action: { label: '다시 잡기', kind: 'chat', text: `${b.title} 일정 다른 시간으로 옮길 후보 보여줘` },
        release: overlap ? '두 일정이 더 이상 겹치지 않으면' : '두 일정 사이가 준비 시간 이상 벌어지면',
      });
    }
  return out;
}

// 2. 날씨와 외출 — 오늘 브리핑(최신)만. 오래된 브리핑이면 만들지 않는다
export async function weatherOuting(s: Sources): Promise<Cand[]> {
  const b = await s.brief();
  const j = b.services.jarvis;
  if (!j?.fresh || !j.digest) return [];
  const rain = metric(j.digest, '강수확률');
  const umbrella = /우산/.test(j.digest.headline) || (rain ?? 0) >= 60;
  if (!umbrella) return [];
  const r = await s.events();
  if (!r.ok) return [];
  const endOfToday = fromKst(kstParts(s.now).y, kstParts(s.now).m, kstParts(s.now).d + 1).getTime();
  const outs = r.events.filter((e) => !e.allDay && e.location && new Date(e.start).getTime() > s.now.getTime() && new Date(e.start).getTime() < endOfToday);
  if (!outs.length) return [];
  const first = outs[0]!;
  return [
    {
      ruleId: 'weather_outing',
      target: kstDay(s.now),
      title: `외출(${first.title}) 전에 우산 챙기기`,
      facts: [rain !== null ? `강수확률 ${rain}%` : `브리핑: ${j.digest.headline}`, ...outs.slice(0, 3).map((e) => `${when(e.start)} ${e.title} @ ${e.location}`)],
      finding: `오늘 비 예보와 장소가 있는 일정 ${outs.length}개`,
      evidence: [{ type: 'brief', id: 'jarvis', version: `${j.fetchedAt ?? ''}|${rain}`, label: '자비스 날씨', asOf: j.fetchedAt, href: null }, ...outs.slice(0, 3).map(ev)],
      impact: 'medium',
      deadline: first.start,
      uncertainty: '예보는 확률이에요. 장소는 일정에 적힌 것 기준(실제 이동 여부는 몰라요).',
      action: { label: '외출 전 알림', kind: 'chat', text: `${fmtKst(new Date(new Date(first.start).getTime() - H))}에 우산 챙기라고 알려줘` },
      release: '일정이 지나가거나 오늘 예보에서 비가 빠지면',
    },
  ];
}

// 3. 반품 기한과 빈 시간
export async function returnWindow(s: Sources): Promise<Cand[]> {
  const today = kstDay(s.now);
  const recs = (await s.life()).filter((r) => r.status === 'active' && r.dates.returnDeadline && r.dates.returnDeadline >= today);
  const out: Cand[] = [];
  for (const r of recs) {
    const dl = r.dates.returnDeadline!;
    const daysLeft = Math.round((new Date(`${dl}T00:00:00+09:00`).getTime() - new Date(`${today}T00:00:00+09:00`).getTime()) / D);
    if (daysLeft > 3) continue;
    const deadlineAt = new Date(`${dl}T23:59:59+09:00`);
    const cal = await s.events();
    let slotText: string | null = null;
    if (cal.ok) {
      const slot = slotsAtLeast(freeSlots(cal.events, s.now, deadlineAt), 30)[0];
      if (slot) slotText = `${fmtKst(slot.start)}부터 비어 있어요`;
    }
    out.push({
      ruleId: 'return_window',
      target: r.id,
      title: `${r.name} 반품 기한 ${daysLeft === 0 ? '오늘' : `${daysLeft}일 남음`}`,
      facts: [`반품 기한 ${dl}`, ...(slotText ? [slotText] : [])],
      finding: slotText ? '기한 전 빈 시간이 있어요' : cal.ok ? '기한 전 30분 이상 빈 시간이 없어요' : '빈 시간은 확인하지 못했어요',
      evidence: [{ type: 'life', id: r.id, version: r.updatedAt, label: r.name, asOf: r.updatedAt, href: '/life' }],
      impact: daysLeft <= 1 ? 'high' : 'medium',
      deadline: deadlineAt.toISOString(),
      uncertainty: cal.ok ? null : `캘린더를 읽지 못해 빈 시간은 몰라요(${cal.note ?? '미연결'}).`,
      action: { label: '생활 장부에서 보기', kind: 'open', href: '/life' },
      release: '기한이 지나거나 반품 처리·기록 종료하면',
    });
  }
  return out;
}

// 4. 기념일 준비와 미완료 작업 — 저장한 날짜만
export async function anniversaryTasks(s: Sources): Promise<Cand[]> {
  const ds = (await s.dates()).filter((d) => (d.kind === 'birthday' || d.kind === 'anniversary') && d.daysLeft != null && d.daysLeft >= 1 && d.daysLeft <= 14);
  if (!ds.length) return [];
  const tasks = await s.openTasks();
  const out: Cand[] = [];
  for (const d of ds) {
    const who = d.personName ?? '';
    const keys = [who, d.label].filter((x) => x && x.length >= 2);
    const related = tasks.filter((t) => keys.some((k) => t.title.includes(k)));
    if (!related.length && d.daysLeft! > 7) continue;
    out.push({
      ruleId: 'anniversary_tasks',
      target: `${d.id}:${d.nextDate}`,
      title: related.length ? `${who ? `${who} ` : ''}${d.label} ${d.daysLeft}일 전 · 준비 ${related.length}개 미완료` : `${who ? `${who} ` : ''}${d.label} ${d.daysLeft}일 전 · 준비 할 일 없음`,
      facts: [`날짜 ${d.nextDate}`, ...related.slice(0, 3).map((t) => `미완료: ${t.title}`)],
      finding: related.length ? '관련 작업이 아직 남았어요' : '관련 작업이 하나도 없어요',
      evidence: [{ type: 'date', id: d.id, version: d.nextDate ?? '', label: `${who} ${d.label}`.trim(), asOf: null, href: '/life' }, ...related.slice(0, 3).map((t) => ({ type: 'task' as const, id: t.id, version: t.updatedAt, label: t.title, asOf: t.updatedAt, href: '/tasks' }))],
      impact: d.daysLeft! <= 3 ? 'high' : 'medium',
      deadline: d.nextDate ? `${d.nextDate}T00:00:00+09:00` : null,
      uncertainty: related.length ? '관련 작업은 제목에 이름·기념일 이름이 있는 것만 셌어요.' : null,
      action: related.length ? { label: '작업함 보기', kind: 'open', href: '/tasks' } : { label: '준비 할 일 만들기', kind: 'chat', text: `${who} ${d.label} 준비 ${d.daysLeft! > 3 ? '사흘' : '하루'} 전에 알려줘`.trim() },
      release: '날짜가 지나거나 관련 작업을 모두 끝내면',
    });
  }
  return out;
}

// 5. 구독 갱신과 고정비 중복 — 브리핑 금액은 참조만(장부와 더하지 않음)
export async function subscriptionDup(s: Sources): Promise<Cand[]> {
  const today = kstDay(s.now);
  const week = kstDay(new Date(s.now.getTime() + 7 * D));
  const subs = (await s.life()).filter((r) => r.status === 'active' && r.kind === 'subscription' && r.nextDueDate && r.nextDueDate >= today && r.nextDueDate <= week);
  if (!subs.length) return [];
  const b = await s.brief();
  const fc = b.services.fixedcost;
  const lines = fc?.digest?.lines ?? [];
  const out: Cand[] = [];
  for (const r of subs) {
    const hit = r.fixedcostRef ? (lines.find((l) => norm(l).includes(norm(r.fixedcostRef!))) ?? r.fixedcostRef) : lines.find((l) => norm(r.name).length >= 3 && norm(l).includes(norm(r.name)));
    if (!hit) continue;
    out.push({
      ruleId: 'subscription_dup',
      target: r.id,
      title: `${r.name} 갱신(${r.nextDueDate}) — 고정비 브리핑에도 있어요`,
      facts: [`장부: ${r.name}${r.amountMinor != null ? ` ${r.currency === 'KRW' ? won(r.amountMinor) : `${r.currency} ${(r.amountMinor / 100).toFixed(2)}`}` : ''} · 다음 결제 ${r.nextDueDate}`, `고정비 브리핑: ${hit.replace(/^⏰\s*/, '')}`],
      finding: '같은 결제가 두 곳에 있어요. 합계에는 장부 금액만 한 번 셉니다(브리핑 금액은 참조).',
      evidence: [{ type: 'life', id: r.id, version: r.updatedAt, label: r.name, asOf: r.updatedAt, href: '/life' }, { type: 'brief', id: 'fixedcost', version: fc?.fetchedAt ?? '', label: '고정비 브리핑', asOf: fc?.fetchedAt ?? null, href: null }],
      impact: 'low',
      deadline: `${r.nextDueDate}T00:00:00+09:00`,
      uncertainty: r.fixedcostRef ? (fc?.fresh ? null : '고정비 브리핑이 오늘 것이 아니에요.') : '이름이 같아 같은 결제로 봤어요(연결은 장부에서 확정).',
      action: { label: '장부에서 확인', kind: 'open', href: '/life' },
      release: '결제일이 지나거나 장부 기록을 끝내면',
    });
  }
  return out;
}

// 6. 배송비 포함 목표가 — 배송비를 모르면 총액을 확정하지 않는다. 오래된 가격·품절은 제외
export async function priceTotal(s: Sources): Promise<Cand[]> {
  const out: Cand[] = [];
  for (const p of await s.prices()) {
    if (p.status !== 'active' || p.targetMinor == null || p.lastPriceMinor == null || p.stale || p.lastInStock === false) continue;
    if (p.lastPriceMinor > p.targetMinor) continue;
    const ship = p.lastShipMinor;
    const total = ship != null ? p.lastPriceMinor + ship : null;
    if (total != null && total > p.targetMinor) continue;
    const fmt = (v: number) => (p.currency === 'KRW' ? won(v) : `${p.currency} ${(v / 100).toFixed(2)}`);
    out.push({
      ruleId: 'price_total',
      target: p.id,
      title: total != null ? `${p.name} 배송비 포함 ${fmt(total)} — 목표 이하` : `${p.name} 상품가 ${fmt(p.lastPriceMinor)} — 배송비 확인 필요`,
      facts: [`상품가 ${fmt(p.lastPriceMinor)}`, ship != null ? `배송비 ${fmt(ship)}` : '배송비 모름', `목표 ${fmt(p.targetMinor)}`, `확인 ${p.lastOkAt ? fmtKst(new Date(p.lastOkAt)) : '-'}`],
      finding: total != null ? '총액이 목표 이하예요' : '상품가는 목표 이하지만 총액은 확정할 수 없어요',
      evidence: [{ type: 'price', id: p.id, version: `${p.lastOkAt}|${p.lastPriceMinor}|${ship}`, label: p.name, asOf: p.lastOkAt, href: '/life' }],
      impact: total != null ? 'medium' : 'low',
      deadline: null,
      uncertainty: total != null ? null : '배송비를 읽지 못했어요. 결제 화면 총액을 직접 확인하세요.',
      action: { label: '가격 감시 보기', kind: 'open', href: '/life' },
      release: '가격·배송비가 바뀌어 목표를 넘거나 감시를 멈추면',
    });
  }
  return out;
}

// 7. 자동화 실패와 오래된 브리핑 — 실패한 실행과 갱신 안 된 서비스가 같을 때만 묶는다
export async function automationStaleBrief(s: Sources): Promise<Cand[]> {
  const fails = await s.failedRuns();
  if (!fails.length) return [];
  const b = await s.brief();
  const out: Cand[] = [];
  for (const [key, svc] of Object.entries(b.services)) {
    if (!svc || svc.fresh) continue;
    const f = fails.find((x) => x.key === key || (x.name && svc.name && x.name.includes(svc.name)));
    if (!f) continue;
    out.push({
      ruleId: 'automation_stale_brief',
      target: key,
      title: `${svc.name} 수치가 오늘 것이 아니에요(자동화 실패)`,
      facts: [`실패: ${f.name} ${when(f.at)}`, `마지막 수집 ${svc.fetchedAt ? fmtKst(new Date(svc.fetchedAt)) : '없음'}`],
      finding: '실패한 자동화 때문에 브리핑 수치가 갱신되지 않았어요. 오늘 수치처럼 쓰지 마세요.',
      evidence: [{ type: 'workflow', id: f.id, version: f.at, label: f.name, asOf: f.at, href: '/tasks' }, { type: 'brief', id: key, version: svc.fetchedAt ?? '', label: `${svc.name} 브리핑`, asOf: svc.fetchedAt, href: null }],
      impact: 'medium',
      deadline: null,
      uncertainty: null,
      action: { label: '다시 실행(승인 필요)', kind: 'chat', text: `${svc.name} 다시 돌려줘` },
      release: '다음 실행이 성공해 브리핑이 갱신되면',
    });
  }
  return out;
}

// 8. 목표 정체와 가능한 작업 시간 — 7일 넘게 진행 없음 + 앞으로 3일 안 2시간 빈 구간
export async function goalFreeTime(s: Sources): Promise<Cand[]> {
  const goals = (await s.goals()).filter((g) => g.status === 'active' && g.progress && g.progress.done < g.progress.total);
  const out: Cand[] = [];
  for (const g of goals) {
    const last = new Date(g.lastProgressAt ?? g.createdAt).getTime();
    const idle = Math.floor((s.now.getTime() - last) / D);
    if (idle < 7) continue;
    const cal = await s.events();
    if (!cal.ok) continue;
    const slot = slotsAtLeast(freeSlots(cal.events, s.now, new Date(s.now.getTime() + 3 * D)), 120)[0];
    if (!slot) continue;
    out.push({
      ruleId: 'goal_free_time',
      target: g.id,
      title: `“${g.title}” ${idle}일째 멈춤 — ${fmtKst(slot.start)}에 2시간 비어요`,
      facts: [`진행 ${g.progress!.done}/${g.progress!.total}`, `다음 단계: ${g.nextAction ?? '정하기'}`, `빈 시간 ${fmtKst(slot.start)}~${fmtKst(slot.end).split(' ').pop()}`],
      finding: '진행이 멈춘 목표와 쓸 수 있는 시간이 겹쳐요',
      evidence: [{ type: 'goal', id: g.id, version: g.lastProgressAt ?? g.createdAt, label: g.title, asOf: g.lastProgressAt, href: '/tasks' }],
      impact: g.targetDate && new Date(`${g.targetDate}T23:59:59+09:00`).getTime() - s.now.getTime() < 7 * D ? 'high' : 'low',
      deadline: g.targetDate ? `${g.targetDate}T23:59:59+09:00` : null,
      uncertainty: '빈 시간은 캘린더 기준이에요(캘린더 밖 약속은 몰라요).',
      action: { label: '일정 잡기(승인 필요)', kind: 'chat', text: `${fmtKst(slot.start)}에 ${g.title} 2시간 일정 잡아줘` },
      release: '목표에 진행이 생기거나 그 시간이 지나면',
    });
  }
  return out;
}

export const RULES: Record<InsightRuleId, (s: Sources) => Promise<Cand[]>> = {
  schedule_conflict: scheduleConflict,
  weather_outing: weatherOuting,
  return_window: returnWindow,
  anniversary_tasks: anniversaryTasks,
  subscription_dup: subscriptionDup,
  price_total: priceTotal,
  automation_stale_brief: automationStaleBrief,
  goal_free_time: goalFreeTime,
};
