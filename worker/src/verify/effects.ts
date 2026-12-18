// R41-01 외부 효과 장부: 외부 쓰기마다 effect_key 1행. 응답이 끊기면 다시 보내지 않고 조회로 먼저 대조한다.
// 조회로도 확인할 수 없으면 "확인 불가"로 남기고 재실행하지 않는다(사용자가 직접 확인 → 건너뛰기/다시 시도).
import type { Env } from '../env';
import { first, run } from '../lib/db';
import { featureOn } from '../lib/features';
import { redact } from '../security/redact';

export type EffectStatus = 'requested' | 'confirmed' | 'absent' | 'unknown' | 'failed';
export interface EffectRow {
  effect_key: string;
  tool: string;
  card_id: string | null;
  step_id: string | null;
  target_ref: string | null;
  status: EffectStatus;
  external_id: string | null;
  detail: string | null;
  requested_at: string;
  resolved_at: string | null;
}

export const getEffect = (env: Env, key: string) => first<EffectRow>(env.DB, `SELECT * FROM external_effects WHERE effect_key = ?`, key);

export async function setEffect(env: Env, now: Date, key: string, status: EffectStatus, patch: { externalId?: string | null; detail?: string | null } = {}) {
  await run(env.DB, `UPDATE external_effects SET status = ?, external_id = COALESCE(?, external_id), detail = ?, resolved_at = ? WHERE effect_key = ?`, status, patch.externalId ?? null, patch.detail ? redact(patch.detail, 200) : null, now.toISOString(), key);
}

export type EffectResult<T> =
  | { kind: 'done'; value: T; reconciled: boolean }
  /** 조회했더니 외부에 이미 있다(앞선 요청이 실제로 처리됨) */
  | { kind: 'already'; externalId: string }
  /** 앞선 요청 결과를 확인할 수 없다 → 재실행 금지 */
  | { kind: 'unknown'; detail: string };

/**
 * 외부 쓰기 한 번. 같은 키로 이미 요청한 적이 있으면 먼저 조회해 대조하고, 없을 때만 다시 보낸다.
 * attempt: 실제 쓰기. reconcile: 키로 외부를 조회(있으면 id, 없으면 null, 조회 실패는 throw)
 */
export async function withEffect<T extends { id: string }>(
  env: Env,
  now: () => Date,
  meta: { key: string; tool: string; cardId?: string | null; stepId?: string | null; targetRef?: string | null },
  attempt: () => Promise<T>,
  reconcile: () => Promise<{ id: string } | null>,
): Promise<EffectResult<T>> {
  if (!(await featureOn(env.DB, 'verify'))) return { kind: 'done', value: await attempt(), reconciled: false };
  const prev = await getEffect(env, meta.key);
  if (prev && prev.status === 'confirmed' && prev.external_id) return { kind: 'already', externalId: prev.external_id };
  if (prev && (prev.status === 'requested' || prev.status === 'unknown')) {
    // 앞선 요청의 결과를 모른다 → 조회로 먼저 대조
    try {
      const hit = await reconcile();
      if (hit) {
        await setEffect(env, now(), meta.key, 'confirmed', { externalId: hit.id, detail: '앞선 요청이 실제로 처리된 것을 조회로 확인' });
        return { kind: 'already', externalId: hit.id };
      }
      await setEffect(env, now(), meta.key, 'absent', { detail: '조회 결과 없음 → 다시 요청' });
    } catch (err) {
      await setEffect(env, now(), meta.key, 'unknown', { detail: (err as Error).message });
      return { kind: 'unknown', detail: '앞선 요청이 처리됐는지 확인할 수 없어 다시 실행하지 않았어요.' };
    }
  }
  if (!prev) {
    await run(
      env.DB,
      `INSERT INTO external_effects (effect_key, tool, card_id, step_id, target_ref, status, requested_at) VALUES (?,?,?,?,?, 'requested', ?) ON CONFLICT(effect_key) DO NOTHING`,
      meta.key,
      meta.tool,
      meta.cardId ?? null,
      meta.stepId ?? null,
      meta.targetRef ?? null,
      now().toISOString(),
    );
  } else {
    await run(env.DB, `UPDATE external_effects SET status = 'requested', requested_at = ? WHERE effect_key = ?`, now().toISOString(), meta.key);
  }
  try {
    const value = await attempt();
    await setEffect(env, now(), meta.key, 'confirmed', { externalId: value.id });
    return { kind: 'done', value, reconciled: false };
  } catch (err) {
    const msg = (err as Error).message ?? String(err);
    // 명확한 거절 응답(HTTP 4xx)은 처리되지 않은 것으로 본다
    if (/HTTP 4\d\d/.test(msg)) {
      await setEffect(env, now(), meta.key, 'failed', { detail: msg });
      throw err;
    }
    // 연결 끊김·시간 초과·5xx: 실제로 처리됐을 수 있다 → 조회로 대조
    try {
      const hit = await reconcile();
      if (hit) {
        await setEffect(env, now(), meta.key, 'confirmed', { externalId: hit.id, detail: `응답이 끊겼지만 조회로 처리 확인(${msg})` });
        return { kind: 'already', externalId: hit.id };
      }
      await setEffect(env, now(), meta.key, 'absent', { detail: `응답이 끊겼고 조회 결과 없음(${msg})` });
      throw err;
    } catch (e2) {
      if (e2 === err) throw err;
      await setEffect(env, now(), meta.key, 'unknown', { detail: `응답이 끊겼고 조회도 실패(${(e2 as Error).message})` });
      return { kind: 'unknown', detail: '외부 응답이 끊겨 실제로 처리됐는지 확인할 수 없어요. 다시 실행하지 않았어요. 캘린더에서 직접 확인해 주세요.' };
    }
  }
}
