// D1 저장소: 기억·작업·예산·대화 기록
import type { MemoryDto, MemoryKind, Risk, TaskDto, TaskStatus } from '../../../shared/types';
import { all, first, run, type Db } from '../lib/db';
import { kstDay, newId } from '../lib/time';

// ---------------- 기억 ----------------
interface MemoryRow {
  id: string;
  kind: MemoryKind;
  text: string;
  source: 'user_said' | 'user_confirmed';
  pinned: number;
  created_at: string;
  updated_at: string;
}
const toMemory = (r: MemoryRow): MemoryDto => ({ id: r.id, kind: r.kind, text: r.text, source: r.source, pinned: r.pinned === 1, createdAt: r.created_at, updatedAt: r.updated_at });

/** 저장하지 않는 것: 계좌·카드 번호처럼 긴 숫자열, 비밀번호·인증번호 언급 */
export function memoryRejectReason(text: string): string | null {
  if (/\d[\d\s-]{9,}\d/.test(text)) return '계좌·카드·전화번호 같은 긴 번호는 기억하지 않아요.';
  if (/(비밀번호|패스워드|인증\s*번호|OTP|PIN)/i.test(text)) return '비밀번호와 인증번호는 기억하지 않아요.';
  return null;
}

export async function listMemories(db: Db): Promise<MemoryDto[]> {
  return (await all<MemoryRow>(db, `SELECT * FROM memories ORDER BY pinned DESC, updated_at DESC LIMIT 500`)).map(toMemory);
}

export async function createMemory(db: Db, now: Date, kind: MemoryKind, text: string, source: MemoryDto['source'], pinned = false): Promise<MemoryDto> {
  const id = newId('mem');
  const at = now.toISOString();
  await run(db, `INSERT INTO memories (id, kind, text, source, pinned, created_at, updated_at) VALUES (?,?,?,?,?,?,?)`, id, kind, text, source, pinned ? 1 : 0, at, at);
  return { id, kind, text, source, pinned, createdAt: at, updatedAt: at };
}

export async function updateMemory(db: Db, now: Date, id: string, patch: { kind: MemoryKind; text: string; pinned: boolean }): Promise<MemoryDto | null> {
  await run(db, `UPDATE memories SET kind=?, text=?, pinned=?, updated_at=? WHERE id=?`, patch.kind, patch.text, patch.pinned ? 1 : 0, now.toISOString(), id);
  const row = await first<MemoryRow>(db, `SELECT * FROM memories WHERE id = ?`, id);
  return row ? toMemory(row) : null;
}

/** 삭제는 즉시 완전 삭제 */
export async function deleteMemory(db: Db, id: string): Promise<boolean> {
  return (await run(db, `DELETE FROM memories WHERE id = ?`, id)).meta.changes > 0;
}

/** 회상: 키워드 LIKE 검색 + 고정 항목. 200개를 넘으면 임베딩 검색을 검토한다(DECISIONS D-09). */
export async function recallMemories(db: Db, query: string, limit = 8): Promise<MemoryDto[]> {
  const words = query
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !['기억', '뭐라고', '내가', '했지', '했어', '알려줘'].includes(w))
    .slice(0, 5);
  const pinned = await all<MemoryRow>(db, `SELECT * FROM memories WHERE pinned = 1 ORDER BY updated_at DESC LIMIT 5`);
  let hits: MemoryRow[] = [];
  if (words.length) {
    const where = words.map(() => `text LIKE ?`).join(' OR ');
    hits = await all<MemoryRow>(db, `SELECT * FROM memories WHERE ${where} ORDER BY updated_at DESC LIMIT ?`, ...words.map((w) => `%${w}%`), limit);
  }
  const seen = new Set<string>();
  return [...hits, ...pinned].filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true))).slice(0, limit).map(toMemory);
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
