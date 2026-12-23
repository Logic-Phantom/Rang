// HQ 의 현재 상태와 랭에 남은 HQ 알림을 맞춘다. 전환(복구) 이벤트를 놓쳐도 지난 장애가 알림·오늘 계획에 남지 않게 한다.
// HQ 를 읽지 못했을 때는 아무것도 닫지 않는다(모름 ≠ 해결).
import type { HqSnapshot } from '../connectors/hq';
import type { Env } from '../env';
import { all, run } from '../lib/db';
import { tableExists } from '../lib/features';
import { normStatus } from './detect';

/** 스냅샷이 장애를 최대 이만큼만 줄 수 있다. 꽉 찼으면 목록에 없다고 해결로 보지 않는다 */
export const HQ_INCIDENT_PAGE = 10;
const HQ_KINDS = new Set(['hq_incident', 'automation_failed', 'change']);

/** 이 원인(cause_key·fingerprint)이 HQ 에서 이미 끝났는가. HQ 원인이 아니면 false */
export function hqCleared(key: string, hq: HqSnapshot): boolean {
  if (!hq.available) return false;
  const full = hq.openIncidents.length >= HQ_INCIDENT_PAGE;
  const inc = /^(?:chg:)?hq:incident:(\d+)/.exec(key);
  if (inc) return !full && !hq.openIncidents.some((i) => String(i.id) === inc[1]);
  const prj = /^(?:chg:)?hq:project:(\d+)/.exec(key);
  if (!prj) return false;
  const p = hq.projects.find((x) => String(x.id) === prj[1]);
  return !full && (!p || normStatus(p.status) === 'ok') && !hq.openIncidents.some((i) => String(i.projectId ?? '') === prj[1]);
}

export async function reconcileHq(env: Env, now: Date, hq: HqSnapshot): Promise<number> {
  if (!hq.available) return 0;
  let closed = 0;
  if (await tableExists(env.DB, 'alert_items')) {
    const rows = await all<{ id: string; cause_key: string; source_refs: string }>(env.DB, `SELECT id, cause_key, source_refs FROM alert_items WHERE status IN ('open','snoozed') AND (cause_key LIKE 'hq:%' OR cause_key LIKE 'chg:hq:%' OR cause_key LIKE 'svc:%')`);
    for (const r of rows) {
      let done = hqCleared(r.cause_key, hq);
      if (r.cause_key.startsWith('svc:')) {
        // 다른 원본(GitHub 실행·브리핑)이 섞인 사건은 그쪽 복구를 따른다
        const src = JSON.parse(r.source_refs) as { kind: string; ref: string | null }[];
        done = src.length > 0 && src.every((s) => HQ_KINDS.has(s.kind) && !!s.ref && hqCleared(`hq:project:${s.ref}`, hq));
      }
      if (!done) continue;
      await run(env.DB, `UPDATE alert_items SET status = 'resolved', last_at = ? WHERE id = ?`, now.toISOString(), r.id);
      closed++;
    }
  }
  // 끝난 장애가 “오늘 할 일”의 가장 중요한 일로 다시 올라오지 않게 한다
  const changes = await all<{ id: string; fingerprint: string }>(env.DB, `SELECT id, fingerprint FROM change_events WHERE source = 'hq' AND acknowledged_at IS NULL AND kind IN ('incident','attention','ok_to_failed','failed')`);
  for (const c of changes) if (hqCleared(c.fingerprint, hq)) await run(env.DB, `UPDATE change_events SET acknowledged_at = ? WHERE id = ?`, now.toISOString(), c.id);
  return closed;
}
