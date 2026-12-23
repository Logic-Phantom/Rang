// R41-04 백업과 복구(서버 쪽). 암호화·복호화는 사용자 기기에서 한다(shared/backupCrypto.ts) → 복구 암호는 서버로 오지 않는다.
// - 내보내기: 고른 범위의 행을 읽고, 서버 키로 잠긴 칸(payload_enc 등)은 풀어서 담는다(원래 서버 키 없이 새 DB 에서 복원 가능)
// - 인증 비밀·세션·OAuth 토큰·승인 권한(자동 허용 목록·승인 대기 카드)·기기 구독·감사 기록은 내보내지 않는다
// - 복원: 무결성(체크섬)·형식 버전 확인 → 미리보기(새로/같음/충돌) → 충돌마다 건너뛰기·바꾸기 → 한 번의 batch(트랜잭션)로 적용
//   실패하면 아무것도 바뀌지 않는다. 복원된 루틴은 멈춤, 작업은 일시정지(재검토 전 외부 동작 재생 안 함). 잠긴 칸은 지금 서버 키로 다시 잠근다
// - 삭제: 범위별·전체, 확인 문구가 맞을 때만, 한 번의 batch
import type { Env } from '../env';
import { all, first, stmt, type Db, type DbStatement } from '../lib/db';
import { canonical, sha256hex } from '../lib/hash';
import { decryptSecret, encryptSecret, type KeyRing } from '../security/crypto';

export const BACKUP_FORMAT = 'rang-backup';
export const BACKUP_VERSION = 1;

export const SCOPES = {
  memories: { label: '기억', tables: ['memories'] },
  conversation: { label: '대화 요약·기록', tables: ['conversation_days', 'conversation_turns'] },
  holdings: { label: '보유 종목', tables: ['holdings'] },
  life: { label: '생활 기록(Inbox·장부·사람·기념일·가격 감시)', tables: ['inbox_items', 'life_records', 'people', 'important_dates', 'price_watch_items', 'price_observations', 'life_alerts'] },
  tasks: { label: '작업', tables: ['agent_tasks', 'agent_task_steps'] },
  goals: { label: '목표', tables: ['goals', 'goal_steps', 'goal_step_meta'] },
  routines: { label: '루틴', tables: ['routines'] },
  projects: { label: '프로젝트·관계', tables: ['projects', 'project_events', 'relations'] },
  ops: { label: '결정과 약속', tables: ['decisions', 'commitments', 'record_history'] },
  reports: { label: '보고서 월별 집계', tables: ['monthly_rollups'] },
  settings: { label: '설정(비밀 제외)', tables: ['settings'] },
} as const;
export type Scope = keyof typeof SCOPES;
export const SCOPE_ORDER = Object.keys(SCOPES) as Scope[];

/** 서버 키로 잠긴 칸 → 내보낼 때 풀고, 복원할 때 지금 키로 다시 잠근다 */
const SEALED: Record<string, { col: string; aad: string }> = {
  holdings: { col: 'payload', aad: 'rang-holding' },
  inbox_items: { col: 'payload_enc', aad: 'rang-inbox' },
  life_records: { col: 'payload_enc', aad: 'rang-life' },
  people: { col: 'payload_enc', aad: 'rang-person' },
  important_dates: { col: 'payload_enc', aad: 'rang-date' },
  price_watch_items: { col: 'payload_enc', aad: 'rang-price' },
  monthly_rollups: { col: 'payload_enc', aad: 'rang-rollup' },
  decisions: { col: 'payload_enc', aad: 'rang-record' },
  commitments: { col: 'payload_enc', aad: 'rang-record' },
  record_history: { col: 'payload_enc', aad: 'rang-record' },
};
const PLAIN = '__plain';

/** 설정 중 내보내지 않는 키: 토큰·OAuth 상태·비밀·세션·러너·내부 상태·승인 권한(자동 허용) */
const SECRET_SETTING = /(token|oauth|state|secret|session|password|credential|runner|_seen|last_error|needs_reauth|demo_|^agenda\.|^agent\.autoAllowed$|cache)/i;

export const DELETE_CONFIRM_ALL = '전체 삭제';
export const deleteConfirmFor = (scope: Scope | 'all') => (scope === 'all' ? DELETE_CONFIRM_ALL : `${SCOPES[scope].label.split('(')[0]} 삭제`);

export interface BackupPayload {
  format: typeof BACKUP_FORMAT;
  version: number;
  createdAt: string;
  scopes: Scope[];
  tables: Record<string, Record<string, unknown>[]>;
  counts: Record<string, number>;
  checksum: string;
}

export class BackupError extends Error {
  constructor(
    public code: 'format' | 'version' | 'tampered' | 'scope' | 'confirm' | 'key' | 'failed',
    message: string,
  ) {
    super(message);
  }
}

const ring = (env: Env): KeyRing => ({ current: env.RANG_ENCRYPTION_KEY, previous: env.RANG_ENCRYPTION_KEY_PREVIOUS });

async function tableExists(db: Db, t: string): Promise<boolean> {
  return !!(await first<{ name: string }>(db, `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`, t));
}
interface Col {
  name: string;
  pk: number;
}
async function columns(db: Db, t: string): Promise<Col[]> {
  return all<Col>(db, `SELECT name, pk FROM pragma_table_info(?)`, t);
}
const pkOf = (cols: Col[]) => cols.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk)[0]?.name ?? 'id';
const ident = (s: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new BackupError('format', `잘못된 이름: ${s}`);
  return s;
};

function rowFilter(table: string, r: Record<string, unknown>): boolean {
  if (table === 'settings') return !SECRET_SETTING.test(String(r.key));
  return true;
}

export async function scopeCounts(db: Db): Promise<Record<Scope, number>> {
  const out = {} as Record<Scope, number>;
  for (const s of SCOPE_ORDER) {
    let n = 0;
    for (const t of SCOPES[s].tables) {
      if (!(await tableExists(db, t))) continue;
      if (t === 'settings') n += (await all<{ key: string }>(db, `SELECT key FROM settings`)).filter((r) => !SECRET_SETTING.test(r.key)).length;
      else n += (await first<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${ident(t)}`))?.n ?? 0;
    }
    out[s] = n;
  }
  return out;
}

/** 고른 범위를 평문 JSON 으로(기기에서 암호화한다). 잠긴 칸은 풀어서 __plain 에 */
export async function exportBackup(env: Env, now: Date, scopes: Scope[]): Promise<BackupPayload> {
  const picked = SCOPE_ORDER.filter((s) => scopes.includes(s));
  if (!picked.length) throw new BackupError('scope', '내보낼 범위를 하나 이상 고르세요.');
  const tables: BackupPayload['tables'] = {};
  for (const s of picked) {
    for (const t of SCOPES[s].tables) {
      if (!(await tableExists(env.DB, t))) continue;
      const rows = (await all<Record<string, unknown>>(env.DB, `SELECT * FROM ${ident(t)}`)).filter((r) => rowFilter(t, r));
      const seal = SEALED[t];
      if (seal) {
        for (const r of rows) {
          const enc = r[seal.col];
          if (typeof enc === 'string') {
            try {
              r[PLAIN] = await decryptSecret(ring(env), enc, seal.aad);
            } catch {
              throw new BackupError('key', '서버 키로 잠긴 항목을 풀 수 없어 내보내지 못했어요(키 교체 중이면 이전 키를 설정하세요).');
            }
          }
          delete r[seal.col];
        }
      }
      tables[t] = rows;
    }
  }
  const counts = Object.fromEntries(Object.entries(tables).map(([t, r]) => [t, r.length]));
  return { format: BACKUP_FORMAT, version: BACKUP_VERSION, createdAt: now.toISOString(), scopes: picked, tables, counts, checksum: await sha256hex(canonical(tables), 32) };
}

/** 형식·버전·무결성 검사 */
export async function validatePayload(p: unknown): Promise<BackupPayload> {
  const b = p as BackupPayload;
  if (!b || b.format !== BACKUP_FORMAT || typeof b.tables !== 'object' || !Array.isArray(b.scopes)) throw new BackupError('format', '랭 백업 파일이 아니에요.');
  if (b.version !== BACKUP_VERSION) throw new BackupError('version', `지원하지 않는 백업 형식(v${b.version})이에요. 이 랭은 v${BACKUP_VERSION} 을 읽어요.`);
  if ((await sha256hex(canonical(b.tables), 32)) !== b.checksum) throw new BackupError('tampered', '백업 내용이 바뀌었거나 손상됐어요. 복원하지 않았어요.');
  const allowed = new Set<string>(SCOPE_ORDER.flatMap((s) => [...SCOPES[s].tables]));
  for (const t of Object.keys(b.tables)) if (!allowed.has(t)) throw new BackupError('format', `알 수 없는 표(${t})가 있어 복원하지 않았어요.`);
  return b;
}

export interface Conflict {
  table: string;
  id: string;
  label: string;
}
export interface RestorePreview {
  createdAt: string;
  version: number;
  scopes: Scope[];
  perTable: Record<string, { add: number; same: number; conflict: number }>;
  conflicts: Conflict[];
}

function labelOf(r: Record<string, unknown>): string {
  const plain = typeof r[PLAIN] === 'string' ? (JSON.parse(r[PLAIN] as string) as Record<string, unknown>) : {};
  const v = r.title ?? r.text ?? r.summary ?? r.key ?? r.day ?? plain.name ?? plain.title ?? plain.label ?? plain.displayName ?? r.id;
  return `${String(v ?? '').slice(0, 60)}`;
}

/** 같은 행인가(잠긴 칸은 평문으로 비교) */
async function sameRow(env: Env, table: string, cur: Record<string, unknown>, inc: Record<string, unknown>): Promise<boolean> {
  const seal = SEALED[table];
  const a = { ...cur };
  if (seal && typeof a[seal.col] === 'string') {
    a[PLAIN] = await decryptSecret(ring(env), a[seal.col] as string, seal.aad).catch(() => null);
    delete a[seal.col];
  }
  return canonical(a) === canonical(inc);
}

export async function previewRestore(env: Env, raw: unknown): Promise<RestorePreview> {
  const b = await validatePayload(raw);
  const perTable: RestorePreview['perTable'] = {};
  const conflicts: Conflict[] = [];
  for (const [t, rows] of Object.entries(b.tables)) {
    if (!(await tableExists(env.DB, t))) continue;
    const pk = pkOf(await columns(env.DB, t));
    const stat = { add: 0, same: 0, conflict: 0 };
    for (const r of rows) {
      const cur = await first<Record<string, unknown>>(env.DB, `SELECT * FROM ${ident(t)} WHERE ${ident(pk)} = ?`, r[pk]);
      if (!cur) stat.add++;
      else if (await sameRow(env, t, cur, r)) stat.same++;
      else {
        stat.conflict++;
        if (conflicts.length < 500) conflicts.push({ table: t, id: String(r[pk]), label: labelOf(r) });
      }
    }
    perTable[t] = stat;
  }
  return { createdAt: b.createdAt, version: b.version, scopes: b.scopes, perTable, conflicts };
}

/** 재검토 전 외부 동작을 재생하지 않게 */
function neutralize(table: string, r: Record<string, unknown>): Record<string, unknown> {
  const out = { ...r };
  if (table === 'routines') {
    out.paused = 1;
    out.next_run_at = null;
  }
  if (table === 'agent_tasks') {
    if (['planning', 'pending_approval', 'queued', 'running', 'waiting_user'].includes(String(out.status))) out.status = 'paused';
    if ('lease_until' in out) out.lease_until = null;
  }
  if (table === 'agent_task_steps') {
    if (['running', 'waiting_approval', 'waiting_user'].includes(String(out.status))) out.status = 'pending';
    // 승인 카드(tasks)는 내보내지 않으므로 연결을 끊는다(승인 권한을 옮기지 않음)
    if ('approval_task_id' in out) out.approval_task_id = null;
  }
  return out;
}

export interface RestoreResult {
  applied: Record<string, number>;
  skipped: number;
}

/**
 * 복원. choices: `${table}:${id}` → 'replace' | 'skip'. 충돌 기본은 건너뛰기(지금 데이터 유지).
 * 모든 쓰기를 한 batch 로 → 중간에 실패하면 아무것도 바뀌지 않는다.
 */
export async function applyRestore(env: Env, raw: unknown, choices: Record<string, 'replace' | 'skip'> = {}, onlyScopes?: Scope[]): Promise<RestoreResult> {
  const b = await validatePayload(raw);
  const wanted = new Set<string>(SCOPE_ORDER.filter((s) => b.scopes.includes(s) && (!onlyScopes || onlyScopes.includes(s))).flatMap((s) => [...SCOPES[s].tables]));
  const statements: DbStatement[] = [];
  const applied: Record<string, number> = {};
  let skipped = 0;
  // 부모 → 자식 순서(SCOPES 의 표 순서)
  const order = SCOPE_ORDER.flatMap((s) => [...SCOPES[s].tables]).filter((t) => wanted.has(t) && b.tables[t]);
  const present = new Map<string, Set<string>>();
  const idsIn = async (t: string): Promise<Set<string>> => {
    if (!present.has(t)) {
      const s = new Set<string>((await tableExists(env.DB, t)) ? (await all<{ id: string }>(env.DB, `SELECT id FROM ${ident(t)}`)).map((r) => r.id) : []);
      for (const r of b.tables[t] && wanted.has(t) ? b.tables[t]! : []) s.add(String(r.id));
      present.set(t, s);
    }
    return present.get(t)!;
  };
  for (const t of order) {
    if (!(await tableExists(env.DB, t))) continue;
    const cols = await columns(env.DB, t);
    const names = new Set(cols.map((c) => c.name));
    const pk = pkOf(cols);
    const seal = SEALED[t];
    let n = 0;
    for (const src of b.tables[t]!) {
      if (!rowFilter(t, src)) continue;
      const key = `${t}:${String(src[pk])}`;
      const cur = await first<Record<string, unknown>>(env.DB, `SELECT * FROM ${ident(t)} WHERE ${ident(pk)} = ?`, src[pk]);
      if (cur && ((await sameRow(env, t, cur, src)) || choices[key] !== 'replace')) {
        skipped++;
        continue;
      }
      let r = neutralize(t, src);
      if (seal) {
        if (typeof r[PLAIN] !== 'string') throw new BackupError('format', `${t} 항목에 내용이 없어요.`);
        r = { ...r, [seal.col]: await encryptSecret(ring(env), r[PLAIN] as string, seal.aad) };
      }
      delete r[PLAIN];
      // 다른 범위를 가리키는 연결이 없으면 끊는다(외래 키)
      if (t === 'goal_steps' && r.task_id && !(await idsIn('agent_tasks')).has(String(r.task_id))) r.task_id = null;
      if (t === 'agent_tasks' && r.parent_task_id && !(await idsIn('agent_tasks')).has(String(r.parent_task_id))) r.parent_task_id = null;
      if (t === 'important_dates' && r.person_id && !(await idsIn('people')).has(String(r.person_id))) continue;
      const keys = Object.keys(r).filter((k) => names.has(k));
      const ph = keys.map(() => '?').join(',');
      const upd = keys.filter((k) => k !== pk).map((k) => `${ident(k)} = excluded.${ident(k)}`);
      statements.push(
        stmt(
          env.DB,
          `INSERT INTO ${ident(t)} (${keys.map(ident).join(',')}) VALUES (${ph}) ON CONFLICT(${ident(pk)}) DO ${upd.length ? `UPDATE SET ${upd.join(', ')}` : 'NOTHING'}`,
          ...keys.map((k) => r[k] ?? null),
        ),
      );
      n++;
    }
    applied[t] = n;
  }
  if (statements.length) {
    try {
      await env.DB.batch(statements);
    } catch {
      // batch 는 트랜잭션이라 한 줄이라도 실패하면 전부 되돌아간다
      throw new BackupError('failed', '복원 중 맞지 않는 항목이 있어 멈췄어요. 지금 데이터는 하나도 바뀌지 않았어요.');
    }
  }
  return { applied, skipped };
}

/** 범위별·전체 삭제(확인 문구 필수, 한 batch). 인증·세션·연결 토큰은 지우지 않는다(로그인이 끊기지 않게) */
export async function deleteScope(env: Env, scope: Scope | 'all', confirm: string): Promise<Record<string, number>> {
  if (scope !== 'all' && !(scope in SCOPES)) throw new BackupError('scope', '알 수 없는 범위예요.');
  if (confirm.trim() !== deleteConfirmFor(scope)) throw new BackupError('confirm', `확인 문구가 달라요. "${deleteConfirmFor(scope)}" 라고 적어 주세요.`);
  const scopes = scope === 'all' ? SCOPE_ORDER : [scope];
  const tables = scopes.flatMap((s) => [...SCOPES[s].tables]).reverse();
  const counts: Record<string, number> = {};
  const statements: DbStatement[] = [];
  for (const t of tables) {
    if (!(await tableExists(env.DB, t))) continue;
    if (t === 'settings') {
      const keys = (await all<{ key: string }>(env.DB, `SELECT key FROM settings`)).map((r) => r.key).filter((k) => !SECRET_SETTING.test(k));
      counts[t] = keys.length;
      for (const k of keys) statements.push(stmt(env.DB, `DELETE FROM settings WHERE key = ?`, k));
      continue;
    }
    counts[t] = (await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM ${ident(t)}`))?.n ?? 0;
    statements.push(stmt(env.DB, `DELETE FROM ${ident(t)}`));
  }
  // 결정·약속을 지우면 그 제목이 적힌 인박스 카드도 함께 지운다(D-67)
  if (tables.includes('decisions') && (await tableExists(env.DB, 'alert_items'))) statements.push(stmt(env.DB, `DELETE FROM alert_items WHERE kind IN ('commitment','decision')`));
  if (statements.length) await env.DB.batch(statements);
  return counts;
}
