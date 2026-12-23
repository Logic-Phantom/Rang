// 통합 액션 인박스(D-67). 새 표를 만들지 않고 통합 알림(alert_items)을 확인·보류·완료할 수 있는 작업함으로 보여 준다.
// - 내용은 서버에서 가린 뒤 내보낸다. 생활·가격·고정비는 내용을 빼고 원래 화면 링크만 준다.
// - 중요도는 아래 규칙과 사용자가 정한 값으로만 정한다(AI 점수 없음). 이유를 함께 준다.
// - 사용자가 누르지 않은 것을 완료로 바꾸지 않는다. 시스템이 닫은 것은 "자동 종료"로 구분한다.
import type { AlertSourceRef, AlertStatus } from '../../../shared/alerts';
import type { Importance, InboxAction, InboxItemView, InboxSource, InboxState, InboxTab, InboxView } from '../../../shared/ops';
import { KIND_LABEL } from '../alerts/policy';
import { AlertActionError, logTransition } from '../alerts/store';
import type { AppDeps, Env } from '../env';
import { all, first, run } from '../lib/db';
import { audit } from '../lib/kv';
import { benefitLineOk, clean } from '../privacy/shareable';
import { safeLink } from './links';

interface Row {
  id: string;
  cause_key: string;
  kind: string;
  priority: string;
  title: string;
  detail: string | null;
  source_refs: string;
  due_at: string | null;
  status: AlertStatus;
  snooze_until: string | null;
  first_at: string;
  last_at: string;
  occurrences: number;
  read_at: string | null;
  started_at: string | null;
  user_importance: Importance | null;
  sensitivity: 'normal' | 'private' | null;
}

const DAY = 86_400_000;
/** 이만큼 새 소식이 없으면 "오래됨"으로 표시한다(닫지는 않는다) */
export const OLD_AFTER_MS = 14 * DAY;
const DONE_LIMIT = 60;

/** 개인 생활·돈 자료가 그대로 담기는 종류 */
const PRIVATE_KINDS = new Set(['life_due', 'price', 'fixedcost']);
const FAILURE_KINDS = new Set(['incident', 'automation_failed', 'workflow_failed', 'brief_missing', 'hq_incident', 'integration_error', 'auth_error', 'oauth', 'task_failed', 'health']);
const HREF: [RegExp, string][] = [
  [/^(life_due|price)$/, '/life'],
  [/^(claude|task_|reminder)/, '/tasks'],
  [/^health$/, '/ops#health'],
  [/^(commitment|decision)$/, '/ops#records'],
];

export function stateOf(status: AlertStatus, startedAt: string | null): InboxState {
  if (status === 'open') return startedAt ? 'in_progress' : 'new';
  return ({ snoozed: 'snoozed', handled: 'completed', dismissed: 'dismissed', resolved: 'closed' } as const)[status];
}

/** 설명할 수 있는 규칙만 쓴다. 사용자가 정했으면 그 값 */
export function importanceOf(r: Pick<Row, 'priority' | 'kind' | 'due_at' | 'occurrences' | 'user_importance' | 'source_refs'>, now: Date): { level: Importance; why: string[] } {
  if (r.user_importance) return { level: r.user_importance, why: ['직접 정한 중요도'] };
  const rank: Importance[] = ['urgent', 'high', 'normal', 'low'];
  let level: Importance = r.priority === 'P0' ? 'urgent' : r.priority === 'P1' ? 'high' : r.priority === 'P2' ? 'normal' : 'low';
  const why = [`${KIND_LABEL[r.kind] ?? r.kind} 기본값`];
  const atLeast = (v: Importance, reason: string) => {
    if (rank.indexOf(v) < rank.indexOf(level)) level = v;
    why.push(reason);
  };
  if (r.due_at) {
    const left = Date.parse(r.due_at) - now.getTime();
    if (left < 0) atLeast('urgent', '기한이 지남');
    else if (left <= DAY) atLeast('high', '24시간 안에 마감');
  }
  const failing = FAILURE_KINDS.has(r.kind);
  if (failing && (r.occurrences >= 3 || r.source_refs.includes('"failed_repeat"'))) atLeast('high', '실패가 반복됨');
  else if (r.kind === 'health' && /"(failed|missed)"/.test(r.source_refs)) atLeast('normal', '자동화 실패나 누락');
  return { level, why };
}

/** 화면이 아니라 응답 단계에서 가린다 */
export function boardText(r: Pick<Row, 'kind' | 'title' | 'detail' | 'sensitivity' | 'source_refs'>): { title: string; summary: string | null; private: boolean } {
  const label = KIND_LABEL[r.kind] ?? r.kind;
  const kinds = sourcesOf(r).map((s) => s.kind);
  // 약속·결정 카드는 저장할 때 이미 비공개 제목을 뺐다
  if (r.kind === 'commitment' || r.kind === 'decision') return { title: clean(r.title, 160), summary: r.detail && clean(r.detail), private: r.sensitivity === 'private' };
  if (PRIVATE_KINDS.has(r.kind) || kinds.some((k) => PRIVATE_KINDS.has(k)) || (r.kind === 'market' && /보유/.test(r.title))) return { title: `${label} 알림`, summary: '내용은 원래 화면에서 확인하세요.', private: true };
  if (r.kind === 'cheongyak' && ![r.title, r.detail ?? ''].every(benefitLineOk)) return { title: '청약·혜택 변화', summary: '이름과 조건은 원본에서 확인하세요.', private: true };
  return { title: clean(r.title, 160), summary: r.detail && clean(r.detail), private: false };
}

function sourcesOf(r: Pick<Row, 'source_refs'>): AlertSourceRef[] {
  try {
    const v = JSON.parse(r.source_refs) as AlertSourceRef[];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

const marks = (n: number) => Array(n).fill('?').join(',');
/** 있는 id 만 돌려준다. D1 은 한 문장에 값 100개까지 받는다 */
async function existing(env: Env, table: 'claude_jobs' | 'agent_tasks' | 'commitments' | 'decisions', ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    for (const r of await all<{ id: string }>(env.DB, `SELECT id FROM ${table} WHERE id IN (${marks(part.length)})`, ...part)) out.add(r.id);
  }
  return out;
}

const ORIGIN = { claude: 'claude_jobs', task: 'agent_tasks', cmt: 'commitments', dec: 'decisions' } as const;
const originOf = (cause: string) => /^(claude|task|cmt|dec):([^:]+)/.exec(cause) as [string, keyof typeof ORIGIN, string] | null;

async function toViews(env: Env, now: Date, rows: Row[]): Promise<InboxItemView[]> {
  const found = {} as Record<keyof typeof ORIGIN, Set<string>>;
  for (const k of Object.keys(ORIGIN) as (keyof typeof ORIGIN)[]) {
    const ids = rows.map((r) => originOf(r.cause_key)).filter((m) => m?.[1] === k).map((m) => m![2]);
    found[k] = ids.length ? await existing(env, ORIGIN[k], ids) : new Set();
  }
  // 실행 기록에 연결된 GitHub 주소
  const refs = [...new Set(rows.flatMap((r) => sourcesOf(r).map((s) => s.ref)).filter((x): x is string => !!x))];
  const urls = new Map<string, string | null>();
  const history = new Map<string, InboxItemView['history']>();
  for (let i = 0; i < refs.length; i += 90) {
    const part = refs.slice(i, i + 90);
    for (const e of await all<{ id: string; url: string | null }>(env.DB, `SELECT execution_id AS id, github_run_url AS url FROM workflow_executions WHERE execution_id IN (${marks(part.length)})`, ...part)) urls.set(e.id, e.url);
  }
  const stored = (s: string): InboxState => (s === 'in_progress' ? 'in_progress' : stateOf(s as AlertStatus, null));
  for (let i = 0; i < rows.length; i += 90) {
    const part = rows.slice(i, i + 90).map((r) => r.id);
    for (const h of await all<{ alert_id: string; at: string; actor: 'user' | 'system'; from_state: string; to_state: string }>(env.DB, `SELECT * FROM alert_history WHERE alert_id IN (${marks(part.length)}) ORDER BY at, rowid`, ...part))
      history.set(h.alert_id, [...(history.get(h.alert_id) ?? []), { at: h.at, actor: h.actor, from: stored(h.from_state), to: stored(h.to_state) }]);
  }
  return rows.map((r) => {
    const text = boardText(r);
    const imp = importanceOf(r, now);
    const state = stateOf(r.status, r.started_at);
    const active = state === 'new' || state === 'in_progress' || state === 'snoozed';
    const origin = originOf(r.cause_key);
    const gone = !!origin && !found[origin[1]].has(origin[2]);
    return {
      id: r.id,
      kindLabel: KIND_LABEL[r.kind] ?? r.kind,
      title: text.title,
      summary: text.summary,
      state,
      unread: active && !r.read_at,
      importance: imp.level,
      importanceWhy: imp.why,
      importanceSet: !!r.user_importance,
      detectedAt: r.first_at,
      lastAt: r.last_at,
      dueAt: r.due_at,
      overdue: active && !!r.due_at && Date.parse(r.due_at) < now.getTime(),
      snoozeUntil: r.snooze_until,
      occurrences: r.occurrences,
      sensitivity: text.private || r.sensitivity === 'private' ? 'private' : 'normal',
      stale: gone ? 'source_gone' : active && now.getTime() - Date.parse(r.last_at) > OLD_AFTER_MS ? 'old' : null,
      href: HREF.find(([re]) => re.test(r.kind))?.[1] ?? '/today',
      sourceUrl: sourcesOf(r).map((s) => safeLink(s.ref && (urls.get(s.ref) ?? s.ref))).find(Boolean) ?? null,
      history: history.get(r.id) ?? [],
    };
  });
}

const WHERE: Record<InboxTab, string> = {
  unread: `status IN ('open','snoozed') AND read_at IS NULL`,
  action: `status = 'open'`,
  snoozed: `status = 'snoozed'`,
  done: `status IN ('handled','dismissed','resolved')`,
};
const RANK: Record<Importance, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

export async function listInbox(env: Env, now: Date, tab: InboxTab): Promise<InboxView> {
  // P4 는 "기록만"이라 다른 화면과 같이 뺀다. 여는 순간 다시 보낼 필요가 없는 리마인더·루틴은 닫힌 채로 저장된다
  const rows = await all<Row>(env.DB, `SELECT * FROM alert_items WHERE priority != 'P4' AND ${WHERE[tab]} ORDER BY last_at DESC LIMIT ?`, tab === 'done' ? DONE_LIMIT : 200);
  const items = await toViews(env, now, rows);
  if (tab !== 'done') items.sort((a, b) => RANK[a.importance] - RANK[b.importance] || (a.dueAt ?? '9').localeCompare(b.dueAt ?? '9') || b.lastAt.localeCompare(a.lastAt));
  const n = await first<Record<InboxTab, number>>(env.DB, `SELECT ${(Object.keys(WHERE) as InboxTab[]).map((t) => `COALESCE(SUM(${WHERE[t]}), 0) AS "${t}"`).join(', ')} FROM alert_items WHERE priority != 'P4'`);
  const waiting = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM claude_jobs WHERE origin = 'capture' AND executor = 'pc' AND status = 'queued'`);
  return { tab, items, counts: n!, waitingCaptures: waiting?.n ?? 0, sources: await sources(env) };
}

/** 어디에서 모으는지와 끊긴 곳. 확인하지 못한 것을 연결됨으로 적지 않는다 */
async function sources(env: Env): Promise<InboxSource[]> {
  const down = new Map((await all<{ cause_key: string; detail: string | null }>(env.DB, `SELECT cause_key, detail FROM alert_items WHERE cause_key IN ('hq:unavailable','brief:unavailable') AND status IN ('open','snoozed')`)).map((r) => [r.cause_key, r.detail]));
  const link = (key: string, label: string, set: boolean, cause: string, off: string): InboxSource => (!set ? { key, label, state: 'unlinked', detail: off } : down.has(cause) ? { key, label, state: 'broken', detail: down.get(cause) ? clean(down.get(cause)!, 160) : '마지막 확인에서 읽지 못했어요.' } : { key, label, state: 'linked', detail: null });
  const demo = env.APP_MODE === 'demo';
  return [
    { key: 'rang', label: '랭 작업과 Claude 결과', state: 'linked', detail: null },
    { key: 'records', label: '결정과 약속', state: 'linked', detail: null },
    link('brief', '청약과 아침 브리핑', demo || !!env.RANG_READ_TOKEN, 'brief:unavailable', '아침 브리핑 읽기 토큰이 없어요.'),
    link('hq', 'HQ 자동화', demo || !!(env.HQ && env.RANG_LINK_SECRET), 'hq:unavailable', 'HQ 연결이 설정되지 않았어요.'),
    { key: 'run_summary', label: '공통 실행 요약', state: 'unlinked', detail: '랭이 읽을 수 있는 경로가 아직 없어요.' },
  ];
}

/** 카드 동작. 닫힌 카드는 다시 열기만 할 수 있다. 다른 기기에서 먼저 바꿨으면 거절한다 */
export async function actOnInbox(env: Env, deps: AppDeps, id: string, a: { action: InboxAction; until?: string; importance?: Importance | null }): Promise<InboxItemView> {
  const now = deps.now();
  const iso = now.toISOString();
  const r = await first<Row>(env.DB, `SELECT * FROM alert_items WHERE id = ?`, id);
  if (!r) throw new AlertActionError('항목을 찾지 못했어요.');
  const open = r.status === 'open' || r.status === 'snoozed';
  const move = async (to: AlertStatus | 'in_progress', set: string, ...params: unknown[]) => {
    const done = await run(env.DB, `UPDATE alert_items SET ${set}, read_at = COALESCE(read_at, ?) WHERE id = ? AND status = ?`, ...params, iso, id, r.status);
    if (!done.meta.changes) throw new AlertActionError('그사이 상태가 바뀌었어요. 새로 고친 뒤 다시 해 주세요.');
    await logTransition(env, now, id, r.status === 'open' && r.started_at ? 'in_progress' : r.status, to, 'user');
  };
  if (!open && !['reopen', 'read', 'importance'].includes(a.action)) throw new AlertActionError('이미 닫힌 항목이에요. 다시 열고 진행해 주세요.');
  switch (a.action) {
    case 'read':
      await run(env.DB, `UPDATE alert_items SET read_at = COALESCE(read_at, ?) WHERE id = ?`, iso, id);
      break;
    case 'start':
      if (r.status !== 'open' || !r.started_at) await move('in_progress', `status = 'open', snooze_until = NULL, started_at = COALESCE(started_at, ?), delivered_at = COALESCE(delivered_at, ?)`, iso, iso);
      break;
    case 'snooze': {
      const until = a.until ? Date.parse(a.until) : NaN;
      if (!(until > now.getTime()) || until > now.getTime() + 366 * DAY) throw new AlertActionError('다시 볼 시각은 지금부터 1년 안으로 골라 주세요.');
      await move('snoozed', `status = 'snoozed', snooze_until = ?, delivered_at = NULL`, new Date(until).toISOString());
      await audit(env.DB, now, 'alert.snooze', r.kind, 'inbox');
      break;
    }
    case 'complete':
    case 'dismiss': {
      const to = a.action === 'complete' ? 'handled' : 'dismissed';
      await move(to, `status = '${to}', snooze_until = NULL, last_at = ?`, iso);
      break;
    }
    case 'reopen': {
      if (open) throw new AlertActionError('이미 열려 있어요.');
      if (await first(env.DB, `SELECT 1 AS x FROM alert_items WHERE cause_key = ? AND status IN ('open','snoozed')`, r.cause_key)) throw new AlertActionError('같은 원인의 항목이 이미 열려 있어요.');
      // 다시 연 것을 새 알림처럼 또 보내지 않는다
      await move('open', `status = 'open', started_at = NULL, snooze_until = NULL, last_at = ?, delivered_at = COALESCE(delivered_at, ?)`, iso, iso);
      break;
    }
    case 'importance':
      await run(env.DB, `UPDATE alert_items SET user_importance = ? WHERE id = ?`, a.importance ?? null, id);
      break;
  }
  return (await toViews(env, now, await all<Row>(env.DB, `SELECT * FROM alert_items WHERE id = ?`, id)))[0]!;
}
