// D1 저장소: 기억·작업·예산·대화 기록
import { logSafe } from '../privacy/policy';
import type { MemoryCategory, MemoryCheckDto, MemoryDto, MemoryDto2, MemoryImportance, MemoryKind, Risk, TaskDto, TaskStatus } from '../../../shared/types';
import { DUPLICATE_THRESHOLD, EXPIRY_GRACE_MS, isConflict, queryTerms, scoreMemory, similarity, suggestCategory, suggestExpiry, suggestImportance } from '../memory/memory2';
import { all, first, run, type Db } from '../lib/db';
import { kstDay, newId } from '../lib/time';
import { bindCard } from '../verify/card';

// ---------------- 기억 ----------------
interface MemoryRow {
  id: string;
  kind: MemoryKind;
  text: string;
  source: 'user_said' | 'user_confirmed';
  pinned: number;
  created_at: string;
  updated_at: string;
  category: MemoryCategory;
  importance: MemoryImportance;
  expires_at: string | null;
  last_used_at: string | null;
  use_count: number;
}
const toMemory = (r: MemoryRow): MemoryDto2 => ({
  id: r.id,
  kind: r.kind,
  text: r.text,
  source: r.source,
  pinned: r.pinned === 1,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  category: r.category ?? 'profile',
  importance: r.importance ?? 'normal',
  expiresAt: r.expires_at ?? null,
  lastUsedAt: r.last_used_at ?? null,
  useCount: r.use_count ?? 0,
});

/** 저장하지 않는 것: 계좌·카드 번호처럼 긴 숫자열, 비밀번호·인증번호 언급 */
export function memoryRejectReason(text: string): string | null {
  if (/\d[\d\s-]{9,}\d/.test(text)) return '계좌·카드·전화번호 같은 긴 번호는 기억하지 않아요.';
  if (/(비밀번호|패스워드|인증\s*번호|OTP|PIN)/i.test(text)) return '비밀번호와 인증번호는 기억하지 않아요.';
  return null;
}

export async function listMemories(db: Db): Promise<MemoryDto2[]> {
  return (await all<MemoryRow>(db, `SELECT * FROM memories ORDER BY pinned DESC, updated_at DESC LIMIT 500`)).map(toMemory);
}

export async function getMemory(db: Db, id: string): Promise<MemoryDto2 | null> {
  const row = await first<MemoryRow>(db, `SELECT * FROM memories WHERE id = ?`, id);
  return row ? toMemory(row) : null;
}

export interface MemoryMetaInput {
  category?: MemoryCategory;
  importance?: MemoryImportance;
  expiresAt?: string | null;
}

export async function createMemory(db: Db, now: Date, kind: MemoryKind, text: string, source: MemoryDto['source'], pinned = false, meta: MemoryMetaInput = {}): Promise<MemoryDto2> {
  const id = newId('mem');
  const at = now.toISOString();
  const category = meta.category ?? suggestCategory(kind, text);
  const importance = meta.importance ?? suggestImportance(category, text);
  const expiresAt = meta.expiresAt !== undefined ? meta.expiresAt : suggestExpiry(category, text, now);
  await run(
    db,
    `INSERT INTO memories (id, kind, text, source, pinned, created_at, updated_at, category, importance, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    id,
    kind,
    text,
    source,
    pinned ? 1 : 0,
    at,
    at,
    category,
    importance,
    expiresAt,
  );
  return (await getMemory(db, id))!;
}

export async function updateMemory(db: Db, now: Date, id: string, patch: { kind: MemoryKind; text: string; pinned: boolean } & MemoryMetaInput): Promise<MemoryDto2 | null> {
  const cur = await getMemory(db, id);
  if (!cur) return null;
  await run(
    db,
    `UPDATE memories SET kind=?, text=?, pinned=?, category=?, importance=?, expires_at=?, updated_at=? WHERE id=?`,
    patch.kind,
    patch.text,
    patch.pinned ? 1 : 0,
    patch.category ?? cur.category,
    patch.importance ?? cur.importance,
    patch.expiresAt !== undefined ? patch.expiresAt : cur.expiresAt,
    now.toISOString(),
    id,
  );
  return getMemory(db, id);
}

/** 삭제는 즉시 완전 삭제 */
export async function deleteMemory(db: Db, id: string): Promise<boolean> {
  return (await run(db, `DELETE FROM memories WHERE id = ?`, id)).meta.changes > 0;
}

/** 저장 전 검사: 중복(거의 같은 문장)·충돌(같은 대상, 다른 값). 만료된 기억은 비교하지 않는다. */
export async function checkMemory(db: Db, now: Date, kind: MemoryKind, text: string): Promise<MemoryCheckDto> {
  const live = (await listMemories(db)).filter((m) => !m.expiresAt || new Date(m.expiresAt) > now);
  let duplicate: MemoryDto2 | null = null;
  let best = 0;
  for (const m of live) {
    const s = similarity(m.text, text);
    if (s >= DUPLICATE_THRESHOLD && s > best) {
      best = s;
      duplicate = m;
    }
  }
  const conflict = duplicate ? null : (live.find((m) => isConflict(m.text, text)) ?? null);
  const category = suggestCategory(kind, text);
  return { duplicate, conflict, suggested: { category, importance: suggestImportance(category, text), expiresAt: suggestExpiry(category, text, now) } };
}

/** 같은 기억을 다시 말했을 때: 새로 만들지 않고 최근 사용 시각만 갱신 */
export async function touchMemories(db: Db, now: Date, ids: string[]) {
  for (const id of ids.slice(0, 10)) await run(db, `UPDATE memories SET last_used_at = ?, use_count = use_count + 1 WHERE id = ?`, now.toISOString(), id);
}

/**
 * 검색: 정규화 + 관련도 점수(단어·바이그램·중요도·고정·최근 사용). 만료된 기억은 빼고, 카테고리·중요도로 거를 수 있다.
 * 기억은 최대 500개라 Worker 안에서 점수를 매긴다(DECISIONS D-19).
 */
export async function searchMemories(db: Db, now: Date, opts: { q?: string; category?: MemoryCategory; importance?: MemoryImportance; limit?: number; includeExpired?: boolean }): Promise<(MemoryDto2 & { score: number })[]> {
  const terms = queryTerms(opts.q ?? '');
  return (await listMemories(db))
    .filter((m) => (opts.includeExpired ? true : !m.expiresAt || new Date(m.expiresAt) > now))
    .filter((m) => !opts.category || m.category === opts.category)
    .filter((m) => !opts.importance || m.importance === opts.importance)
    .map((m) => ({ ...m, score: terms.length ? scoreMemory(m, terms, now) : 0 }))
    .filter((m) => !terms.length || m.score > 0)
    .sort((a, b) => b.score - a.score || (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, opts.limit ?? 50);
}

/** 회상: 관련도 검색 + 고정 항목. 찾은 것은 최근 사용으로 기록한다. */
export async function recallMemories(db: Db, query: string, limit = 8, now = new Date()): Promise<MemoryDto2[]> {
  const hits = await searchMemories(db, now, { q: query, limit });
  const pinned = (await listMemories(db)).filter((m) => m.pinned && (!m.expiresAt || new Date(m.expiresAt) > now)).slice(0, 5);
  const seen = new Set<string>();
  const out = [...hits, ...pinned].filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true))).slice(0, limit);
  await touchMemories(db, now, out.map((m) => m.id));
  return out;
}

/** 만료 정리: 만료 후 7일 지난 것을 지운다(고정한 기억은 지우지 않고 "만료됨"으로 둔다). 삭제는 기존 정책대로 완전 삭제. */
export async function expireMemories(db: Db, now: Date): Promise<number> {
  return (await run(db, `DELETE FROM memories WHERE pinned = 0 AND expires_at IS NOT NULL AND expires_at < ?`, new Date(now.getTime() - EXPIRY_GRACE_MS).toISOString())).meta.changes;
}

// ---------------- 작업 ----------------
interface TaskRow {
  id: string;
  title: string;
  status: TaskStatus;
  risk: Risk;
  tool: string;
  plan_json: string;
  result_json: string | null;
  what: string;
  target: string;
  reversible: string;
  created_at: string;
  updated_at: string;
  due_at: string | null;
}

export async function createTask(
  db: Db,
  now: Date,
  t: { title: string; status: TaskStatus; risk: Risk; tool: string; args: unknown; what: string; where: string; reversible: string; dueAt?: string | null },
): Promise<string> {
  const id = newId('task');
  const at = now.toISOString();
  await run(
    db,
    `INSERT INTO tasks (id, title, status, risk, tool, plan_json, what, target, reversible, created_at, updated_at, due_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    t.title,
    t.status,
    t.risk,
    t.tool,
    JSON.stringify(t.args ?? {}),
    t.what,
    t.where,
    t.reversible,
    at,
    at,
    t.dueAt ?? null,
  );
  await addTaskEvent(db, now, id, 'created', t.status === 'awaiting_approval' ? '승인 요청' : t.dueAt ? '예약함' : '만듦');
  // R41-01: 승인 카드는 보인 인자 해시·대상·버전·만료로 묶는다(승인 직전 다시 확인)
  if (t.status === 'awaiting_approval') await bindCard(db, now, id, t.tool, (t.args ?? {}) as Record<string, unknown>).catch((err) => console.error('card_bind_failed', logSafe((err as Error)?.message ?? String(err))));
  return id;
}

export async function addTaskEvent(db: Db, now: Date, taskId: string, kind: string, text: string) {
  await run(db, `INSERT INTO task_events (task_id, at, kind, text) VALUES (?,?,?,?)`, taskId, now.toISOString(), kind, text.slice(0, 300));
}

export async function setTaskStatus(db: Db, now: Date, id: string, status: TaskStatus, result?: unknown) {
  await run(db, `UPDATE tasks SET status=?, result_json=COALESCE(?, result_json), updated_at=? WHERE id=?`, status, result === undefined ? null : JSON.stringify(result), now.toISOString(), id);
}

export async function getTaskRow(db: Db, id: string) {
  return first<TaskRow>(db, `SELECT * FROM tasks WHERE id = ?`, id);
}

export async function getTask(db: Db, id: string): Promise<TaskDto | null> {
  const row = await getTaskRow(db, id);
  if (!row) return null;
  const [dto] = await hydrate(db, [row]);
  return dto ?? null;
}

async function hydrate(db: Db, rows: TaskRow[]): Promise<TaskDto[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const events = await all<{ task_id: string; at: string; kind: string; text: string }>(
    db,
    `SELECT task_id, at, kind, text FROM task_events WHERE task_id IN (${ids.map(() => '?').join(',')}) ORDER BY at ASC, id ASC`,
    ...ids,
  );
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    status: r.status,
    risk: r.risk,
    what: r.what,
    where: r.target,
    reversible: r.reversible,
    dueAt: r.due_at,
    createdAt: r.created_at,
    events: events.filter((e) => e.task_id === r.id).map((e) => ({ at: e.at, kind: e.kind, text: e.text })),
  }));
}

export async function listTasks(db: Db): Promise<TaskDto[]> {
  const rows = await all<TaskRow>(db, `SELECT * FROM tasks ORDER BY CASE status WHEN 'awaiting_approval' THEN 0 WHEN 'running' THEN 1 WHEN 'planned' THEN 2 ELSE 3 END, created_at DESC LIMIT 100`);
  return hydrate(db, rows);
}

export async function countPendingApprovals(db: Db): Promise<number> {
  return (await first<{ n: number }>(db, `SELECT COUNT(*) AS n FROM tasks WHERE status = 'awaiting_approval'`))?.n ?? 0;
}

export async function dueReminders(db: Db, now: Date) {
  return all<TaskRow>(db, `SELECT * FROM tasks WHERE status = 'planned' AND tool = 'reminder' AND due_at <= ? ORDER BY due_at LIMIT 20`, now.toISOString());
}

export async function nextReminderAt(db: Db): Promise<string | null> {
  return (await first<{ due_at: string }>(db, `SELECT due_at FROM tasks WHERE status = 'planned' AND tool = 'reminder' AND due_at IS NOT NULL ORDER BY due_at LIMIT 1`))?.due_at ?? null;
}

// ---------------- 예산 ----------------
export interface Usage {
  neurons: number;
  gemini_requests: number;
  chats: number;
  fetches: number;
}

export async function usageToday(db: Db, now: Date): Promise<Usage> {
  return (await first<Usage>(db, `SELECT neurons, gemini_requests, chats, fetches FROM usage_daily WHERE day = ?`, kstDay(now))) ?? { neurons: 0, gemini_requests: 0, chats: 0, fetches: 0 };
}

export async function addUsage(db: Db, now: Date, delta: Partial<Usage>) {
  await run(
    db,
    `INSERT INTO usage_daily (day, neurons, gemini_requests, chats, fetches) VALUES (?,?,?,?,?)
     ON CONFLICT(day) DO UPDATE SET neurons = neurons + excluded.neurons, gemini_requests = gemini_requests + excluded.gemini_requests, chats = chats + excluded.chats, fetches = fetches + excluded.fetches`,
    kstDay(now),
    delta.neurons ?? 0,
    delta.gemini_requests ?? 0,
    delta.chats ?? 0,
    delta.fetches ?? 0,
  );
}

// ---------------- 대화 기록(7일 원문 → 요약) ----------------
export async function logTurn(db: Db, now: Date, role: 'user' | 'rang', text: string, intent: string | null) {
  await run(db, `INSERT INTO conversation_turns (day, role, text, intent, created_at) VALUES (?,?,?,?,?)`, kstDay(now), role, text.slice(0, 1000), intent, now.toISOString());
}

/** 7일 지난 원문을 일자별 요약(의도별 횟수)으로 접고 지운다. 요약도 원문 없이 의도 이름만 남긴다. */
export async function compactConversations(db: Db, now: Date) {
  const cutoff = kstDay(new Date(now.getTime() - 7 * 86400_000));
  const days = await all<{ day: string }>(db, `SELECT DISTINCT day FROM conversation_turns WHERE day < ?`, cutoff);
  for (const { day } of days) {
    const rows = await all<{ intent: string | null; n: number }>(db, `SELECT intent, COUNT(*) AS n FROM conversation_turns WHERE day = ? AND role = 'user' GROUP BY intent`, day);
    const turns = rows.reduce((a, r) => a + r.n, 0);
    const summary = rows.map((r) => `${r.intent ?? '기타'} ${r.n}회`).join(', ');
    await run(db, `INSERT INTO conversation_days (day, turns, summary, updated_at) VALUES (?,?,?,?) ON CONFLICT(day) DO UPDATE SET turns=excluded.turns, summary=excluded.summary, updated_at=excluded.updated_at`, day, turns, summary, now.toISOString());
    await run(db, `DELETE FROM conversation_turns WHERE day = ?`, day);
  }
}

// ---------------- 오늘의 계획용 조회 ----------------
export async function remindersBetween(db: Db, fromIso: string, toIso: string) {
  return all<{ id: string; title: string; due_at: string; plan_json: string }>(db, `SELECT id, title, due_at, plan_json FROM tasks WHERE status = 'planned' AND tool = 'reminder' AND due_at >= ? AND due_at < ? ORDER BY due_at LIMIT 30`, fromIso, toIso);
}
export async function awaitingApprovals(db: Db) {
  return all<{ id: string; title: string; risk: Risk; created_at: string; what: string }>(db, `SELECT id, title, risk, created_at, what FROM tasks WHERE status = 'awaiting_approval' ORDER BY created_at DESC LIMIT 10`);
}
