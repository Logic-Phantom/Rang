// 커넥터의 마지막 성공·실패를 남긴다(D-69). 연동 코드가 바로 부를 수 있게 다른 모듈에 기대지 않는다.
import type { Env } from '../env';
import { run } from '../lib/db';
import { logSafe } from '../privacy/policy';

/** 성공은 이 간격에 한 번만 적는다(D1 쓰기 한도, D-68). 직전에 실패가 있었으면 바로 적는다 */
export const NOTE_OK_MS = 10 * 60_000;

/** error 에는 상태 코드나 짧은 이유만 넣는다(응답 본문·토큰 금지). 기록 실패가 본래 일을 막지 않는다 */
export async function noteConnector(env: Env, now: Date, id: string, ok: boolean, error?: string): Promise<void> {
  const at = now.toISOString();
  try {
    if (ok)
      await run(
        env.DB,
        `INSERT INTO connector_state (connector_id, enabled, last_connected_at, last_checked_at, last_error, last_error_at, updated_at) VALUES (?,1,?,?,NULL,NULL,?)
         ON CONFLICT(connector_id) DO UPDATE SET last_connected_at=excluded.last_connected_at, last_checked_at=excluded.last_checked_at, last_error=NULL, last_error_at=NULL, updated_at=excluded.updated_at
         WHERE last_connected_at IS NULL OR last_connected_at < ? OR last_error_at IS NOT NULL`,
        id,
        at,
        at,
        at,
        new Date(now.getTime() - NOTE_OK_MS).toISOString(),
      );
    else
      await run(
        env.DB,
        `INSERT INTO connector_state (connector_id, enabled, last_checked_at, last_error, last_error_at, updated_at) VALUES (?,1,?,?,?,?)
         ON CONFLICT(connector_id) DO UPDATE SET last_checked_at=excluded.last_checked_at, last_error=excluded.last_error, last_error_at=excluded.last_error_at, updated_at=excluded.updated_at`,
        id,
        at,
        (error ?? '실패').slice(0, 200),
        at,
        at,
      );
  } catch (err) {
    console.error('connector_note_failed', logSafe((err as Error)?.message ?? String(err)));
  }
}
