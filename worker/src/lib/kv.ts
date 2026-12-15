// settings 테이블 키-값 도우미
import { first, run, parseJson, type Db } from './db';

export async function getSetting<T>(db: Db, key: string, fallback: T): Promise<T> {
  const row = await first<{ value: string }>(db, `SELECT value FROM settings WHERE key = ?`, key);
  return row ? parseJson<T>(row.value, fallback) : fallback;
}

export async function putSetting(db: Db, key: string, value: unknown, now: Date): Promise<void> {
  await run(
    db,
    `INSERT INTO settings (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
    key,
    JSON.stringify(value),
    now.toISOString(),
  );
}

export async function audit(db: Db, now: Date, action: string, target: string | null, detail = ''): Promise<void> {
  await run(db, `INSERT INTO audit_log (at, action, target, detail) VALUES (?,?,?,?)`, now.toISOString(), action, target, detail.slice(0, 300));
}
