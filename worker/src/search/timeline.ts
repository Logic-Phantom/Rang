// R45-02 통합 타임라인: 일정·작업·구매·마감·승인·실행·변화를 날짜순으로.
// - 원본 표를 그때그때 읽는다(별도 복제·평문 색인 없음). 암호화된 장부는 이 요청 안에서만 풀어 쓴다
// - 같은 사건(같은 작업의 활동 기록 여러 줄, 승인 카드가 만든 일정 등)은 한 줄로 접는다
// - 예정과 실제 완료를 phase 로 구분한다
import type { TimelineCategory, TimelineEntryDto, TimelinePageDto, TimelinePhase } from '../../../shared/timeline';
import type { AppDeps, Env } from '../env';
import { all } from '../lib/db';
import { addDays, todayKst } from '../life/dates';
import { listLife } from '../life/store';
import { calendarStatus, listEvents } from '../connectors/gcal';

export interface TimelineQuery {
  from?: string;
  to?: string;
  categories?: TimelineCategory[];
  phases?: TimelinePhase[];
  cursor?: string | null;
  limit?: number;
}

const kstStart = (day: string) => new Date(`${day}T00:00:00+09:00`).toISOString();
const DEADLINE_LABEL: Record<string, string> = {
  returnDeadline: '반품 기한',
  warrantyEndDate: '보증 종료',
  expiryDate: '만료',
  renewalDate: '갱신',
  nextPaymentDate: '결제 예정',
  trialEndDate: '체험 종료',
  endDate: '종료',
  inspectionDate: '정기 검사',
  deliveryDate: '도착 예정',
};
const PHASE_RANK: Record<TimelinePhase, number> = { info: 0, planned: 1, cancelled: 2, failed: 3, done: 4 };

function taskPhase(status: string): TimelinePhase {
  if (status === 'done' || status === 'completed') return 'done';
  if (status === 'failed' || status === 'timed_out' || status === 'expired') return 'failed';
  if (status === 'cancelled' || status === 'rejected') return 'cancelled';
  return 'planned';
}

/** 원본별로 모은다(기간 안). 실패한 출처는 notes 에 이유를 남기고 나머지는 보여 준다 */
export async function collectTimeline(env: Env, deps: AppDeps, from: string, to: string): Promise<{ items: TimelineEntryDto[]; notes: string[] }> {
  const now = deps.now();
  const today = todayKst(now);
  const lo = kstStart(from);
  const hi = kstStart(addDays(to, 1));
  const out: TimelineEntryDto[] = [];
  const notes: string[] = [];
  const push = (e: Omit<TimelineEntryDto, 'folded' | 'date'> & { date?: string | null }) => {
    if (e.at >= lo && e.at < hi) out.push({ ...e, date: e.date ?? null, folded: 0 });
  };

  // 1) 작업함(승인 카드·알림·도구 실행)
  const tasks = await all<{ id: string; title: string; status: string; risk: string; tool: string; result_json: string | null; created_at: string; updated_at: string; due_at: string | null }>(
    env.DB,
    `SELECT id, title, status, risk, tool, result_json, created_at, updated_at, due_at FROM tasks WHERE (updated_at >= ? AND updated_at < ?) OR (due_at >= ? AND due_at < ?) OR (created_at >= ? AND created_at < ?) LIMIT 1000`,
    lo,
    hi,
    lo,
    hi,
    lo,
    hi,
  );
  for (const t of tasks) {
    const phase = taskPhase(t.status);
    const approval = t.risk === 'A2' || t.risk === 'A3';
    const eventId = t.result_json ? /"eventId":"([^"]+)"/.exec(t.result_json)?.[1] : undefined;
    const cat: TimelineCategory = t.tool === 'reminder' ? 'task' : t.tool.startsWith('calendar') && phase === 'done' ? 'schedule' : approval ? 'approval' : 'task';
    const at = phase === 'planned' ? (t.due_at ?? t.created_at) : t.updated_at;
    push({ key: eventId ? `cal:${eventId}` : `task:${t.id}`, at, category: cat, phase: t.status === 'awaiting_approval' ? 'planned' : phase, status: t.status, title: t.title, source: '작업함', ref: { type: 'task', id: t.id }, href: '/tasks' });
  }

  // 2) 여러 단계 작업·GitHub 실행
  const agents = await all<{ id: string; title: string; status: string; updated_at: string; completed_at: string | null; created_at: string }>(
    env.DB,
    `SELECT id, title, status, updated_at, completed_at, created_at FROM agent_tasks WHERE COALESCE(completed_at, updated_at) >= ? AND COALESCE(completed_at, updated_at) < ? LIMIT 500`,
    lo,
    hi,
  );
  for (const a of agents) push({ key: `agent:${a.id}`, at: a.completed_at ?? a.updated_at, category: 'run', phase: taskPhase(a.status), status: a.status, title: a.title, source: '여러 단계 작업', ref: { type: 'agent_task', id: a.id }, href: '/tasks' });
  const execs = await all<{ execution_id: string; task_id: string | null; workflow_name: string; status: string; requested_at: string; completed_at: string | null; github_run_url: string | null }>(
    env.DB,
    `SELECT execution_id, task_id, workflow_name, status, requested_at, completed_at, github_run_url FROM workflow_executions WHERE COALESCE(completed_at, requested_at) >= ? AND COALESCE(completed_at, requested_at) < ? LIMIT 500`,
    lo,
    hi,
  );
  for (const x of execs)
    push({ key: x.task_id ? `task:${x.task_id}` : `exec:${x.execution_id}`, at: x.completed_at ?? x.requested_at, category: 'run', phase: x.status === 'pending_approval' ? 'planned' : taskPhase(x.status === 'completed' ? 'done' : x.status), status: x.status, title: `${x.workflow_name} 실행`, source: 'GitHub', ref: { type: 'execution', id: x.execution_id }, href: x.github_run_url ?? '/tasks' });

  // 3) 생활 장부: 구매일과 마감(날짜 전용 → 현지 날짜 그대로)
  try {
    for (const r of await listLife(env, { includeEnded: true })) {
      const d = r.dates;
      if (d.date && (r.kind === 'purchase' || r.kind === 'delivery')) push({ key: `life:${r.id}:date`, at: kstStart(d.date), date: d.date, category: 'purchase', phase: 'done', status: r.status, title: r.vendor ? `${r.name} · ${r.vendor}` : r.name, source: '생활 장부', ref: { type: 'life', id: r.id }, href: '/life' });
      if (d.returnedDate) push({ key: `life:${r.id}:returned`, at: kstStart(d.returnedDate), date: d.returnedDate, category: 'purchase', phase: 'done', status: r.recordState, title: `${r.name} 반품 정리(내가 표시)`, source: '생활 장부', ref: { type: 'life', id: r.id }, href: '/life' });
      for (const [k, label] of Object.entries(DEADLINE_LABEL)) {
        const v = d[k];
        if (!v || r.status === 'archived') continue;
        push({ key: `life:${r.id}:${k}`, at: kstStart(v), date: v, category: 'deadline', phase: v >= today && r.status === 'active' ? 'planned' : 'info', status: r.status, title: `${r.name} ${label}`, source: '생활 장부', ref: { type: 'life', id: r.id }, href: '/life' });
      }
    }
  } catch {
    notes.push('생활 장부를 열지 못했어요(암호화 키 확인).');
  }

  // 4) 활동 기록(승인·실행·복원 등) — 같은 작업이면 위의 작업 줄로 접힌다
  const acts = await all<{ id: number; at: string; kind: string; task_id: string | null; summary: string }>(env.DB, `SELECT id, at, kind, task_id, summary FROM activity_log WHERE at >= ? AND at < ? ORDER BY at DESC LIMIT 1000`, lo, hi);
  for (const a of acts) {
    const cat: TimelineCategory = /approv/.test(a.kind) ? 'approval' : /^(task|step)_/.test(a.kind) ? 'run' : 'change';
    const phase: TimelinePhase = /fail|error/.test(a.kind) ? 'failed' : /completed|done|approved/.test(a.kind) ? 'done' : /cancel|reject/.test(a.kind) ? 'cancelled' : 'info';
    push({ key: a.task_id ? `agent:${a.task_id}` : `act:${a.id}`, at: a.at, category: cat, phase, status: a.kind, title: a.summary, source: '활동 기록', ref: { type: 'activity', id: String(a.id) }, href: '/tasks' });
  }

  // 5) 변화 감지
  const changes = await all<{ id: string; title: string; severity: string; detected_at: string; href: string | null; acknowledged_at: string | null }>(env.DB, `SELECT id, title, severity, detected_at, href, acknowledged_at FROM change_events WHERE detected_at >= ? AND detected_at < ? LIMIT 500`, lo, hi);
  for (const c of changes) push({ key: `change:${c.id}`, at: c.detected_at, category: 'change', phase: 'info', status: c.acknowledged_at ? 'acknowledged' : c.severity, title: c.title, source: '변화 감지', ref: { type: 'change', id: c.id }, href: c.href && c.href.startsWith('/') ? c.href : '/tasks' });

  // 6) 캘린더(연결돼 있을 때만, 최대 62일 창)
  try {
    const st = await calendarStatus(env);
    if (st.connected) {
      const span = (new Date(hi).getTime() - new Date(lo).getTime()) / 86400_000;
      if (span > 62) notes.push('캘린더는 62일 이하 기간에서만 함께 보여요.');
      else
        for (const e of await listEvents(env, deps, new Date(lo), new Date(hi)))
          push({ key: `cal:${e.id}`, at: e.start, date: e.allDay ? todayKst(new Date(e.start)) : null, category: 'schedule', phase: new Date(e.end) > now ? 'planned' : 'info', status: e.recurring ? 'recurring' : 'event', title: e.title, source: 'Google 캘린더', ref: { type: 'calendar', id: e.id }, href: e.href });
    }
  } catch {
    notes.push('캘린더를 읽지 못했어요. 나머지만 보여요.');
  }
  return { items: fold(out), notes };
}

/** 같은 키는 한 줄로: 가장 확정된 상태(완료 > 실패 > 취소 > 예정 > 기록)와 원본 줄을 남기고, 접힌 수를 센다 */
export function fold(items: TimelineEntryDto[]): TimelineEntryDto[] {
  const by = new Map<string, TimelineEntryDto>();
  const sourcePriority = (e: TimelineEntryDto) => (e.ref.type === 'activity' ? 0 : 1);
  for (const e of items) {
    const cur = by.get(e.key);
    if (!cur) {
      by.set(e.key, e);
      continue;
    }
    const better = sourcePriority(e) > sourcePriority(cur) || (sourcePriority(e) === sourcePriority(cur) && PHASE_RANK[e.phase] > PHASE_RANK[cur.phase]);
    const keep = better ? e : cur;
    const phase = PHASE_RANK[e.phase] > PHASE_RANK[cur.phase] ? e.phase : cur.phase;
    by.set(e.key, { ...keep, phase, folded: cur.folded + 1 });
  }
  return [...by.values()];
}

const enc = (at: string, key: string) => btoa(unescape(encodeURIComponent(`${at}\u0000${key}`))).replace(/=+$/, '');
const dec = (c: string): [string, string] | null => {
  try {
    const [at, key] = decodeURIComponent(escape(atob(c))).split('\u0000');
    return at && key ? [at, key] : null;
  } catch {
    return null;
  }
};
const desc = (a: TimelineEntryDto, b: TimelineEntryDto) => (a.at === b.at ? (a.key < b.key ? 1 : -1) : a.at < b.at ? 1 : -1);

export async function timelinePage(env: Env, deps: AppDeps, q: TimelineQuery): Promise<TimelinePageDto> {
  const today = todayKst(deps.now());
  const from = q.from ?? addDays(today, -30);
  const to = q.to ?? addDays(today, 14);
  const { items, notes } = await collectTimeline(env, deps, from, to);
  let list = items.filter((e) => (!q.categories?.length || q.categories.includes(e.category)) && (!q.phases?.length || q.phases.includes(e.phase))).sort(desc);
  const c = q.cursor ? dec(q.cursor) : null;
  if (c) list = list.filter((e) => e.at < c[0] || (e.at === c[0] && e.key < c[1]));
  const limit = Math.min(Math.max(q.limit ?? 30, 1), 100);
  const page = list.slice(0, limit);
  const last = page[page.length - 1];
  return { items: page, nextCursor: list.length > limit && last ? enc(last.at, last.key) : null, range: { from, to }, notes };
}
