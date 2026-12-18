// R45-03 대화 상태 저장: 로그인 세션(해시)마다 한 줄. version 으로 동시 수정(화면·음성 두 곳)을 막는다.
import { DIALOG_TTL_MS, type DialogStateDto } from '../../../shared/dialog';
import type { Db } from '../lib/db';
import { first, run } from '../lib/db';

interface Row {
  session_key: string;
  list_json: string;
  selected_ref: string | null;
  draft_json: string | null;
  pending_json: string | null;
  version: number;
  expires_at: string;
}

export type Loaded = { state: DialogStateDto; expired: boolean } | null;

export async function loadDialog(db: Db, key: string, now: Date): Promise<Loaded> {
  const r = await first<Row>(db, `SELECT * FROM dialog_drafts WHERE session_key = ?`, key);
  if (!r) return null;
  const state: DialogStateDto = {
    list: JSON.parse(r.list_json),
    selectedRef: r.selected_ref,
    draft: r.draft_json ? JSON.parse(r.draft_json) : null,
    pending: r.pending_json ? JSON.parse(r.pending_json) : null,
    version: r.version,
    expiresAt: r.expires_at,
  };
  return { state, expired: new Date(r.expires_at) <= now };
}

export class DialogConflict extends Error {}

/** 읽은 version 과 같을 때만 저장한다(다른 화면이 먼저 바꿨으면 DialogConflict). 저장하면 만료가 다시 10분 */
export async function saveDialog(db: Db, key: string, now: Date, next: Omit<DialogStateDto, 'version' | 'expiresAt'>, readVersion: number | null): Promise<DialogStateDto> {
  const expiresAt = new Date(now.getTime() + DIALOG_TTL_MS).toISOString();
  const vals = [JSON.stringify(next.list), next.selectedRef, next.draft ? JSON.stringify(next.draft) : null, next.pending ? JSON.stringify(next.pending) : null, expiresAt, now.toISOString()];
  if (readVersion === null) {
    // 새 줄(이미 있으면 덮어쓴다: 만료된 줄 등)
    const cur = await first<{ version: number }>(db, `SELECT version FROM dialog_drafts WHERE session_key = ?`, key);
    const v = (cur?.version ?? 0) + 1;
    await run(db, `INSERT INTO dialog_drafts (session_key, list_json, selected_ref, draft_json, pending_json, version, expires_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_key) DO UPDATE SET list_json = excluded.list_json, selected_ref = excluded.selected_ref, draft_json = excluded.draft_json, pending_json = excluded.pending_json, version = excluded.version, expires_at = excluded.expires_at, updated_at = excluded.updated_at`, key, ...vals.slice(0, 4), v, ...vals.slice(4));
    return { ...next, version: v, expiresAt };
  }
  const res = await run(db, `UPDATE dialog_drafts SET list_json = ?, selected_ref = ?, draft_json = ?, pending_json = ?, expires_at = ?, updated_at = ?, version = version + 1 WHERE session_key = ? AND version = ?`, ...vals, key, readVersion);
  if (!res.meta?.changes) throw new DialogConflict('dialog changed');
  return { ...next, version: readVersion + 1, expiresAt };
}

export async function clearDialog(db: Db, key: string): Promise<void> {
  await run(db, `DELETE FROM dialog_drafts WHERE session_key = ?`, key);
}
