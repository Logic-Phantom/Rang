// 변화 감지 실행: 이미 있는 데이터(MorningBrief 내보내기·HQ 스냅샷·실행 기록·연동 상태)만 읽어 비교한다.
// 외부 호출을 늘리지 않으려고 30분에 한 번만 돈다(Agenda 알람이 부른다). 보유 종목 시세만 평일 장중 1시간에 한 번 읽는다.
import { logSafe } from '../privacy/policy';
import { listHoldings } from '../agent/holdings';
import { calendarStatus } from '../connectors/gcal';
import { loadHq } from '../connectors/hq';
import { kakaoConnected } from '../connectors/kakao';
import { loadBrief } from '../connectors/morningbrief';
import { quoteKrx } from '../connectors/quotes';
import type { AppDeps, Env } from '../env';
import { all, first, run } from '../lib/db';
import { getSetting, putSetting } from '../lib/kv';
import { kstParts } from '../lib/time';
import { getNotifyPrefs } from '../notify/notify';
import { detectBriefMissing, detectCheongyak, detectFixedcost, detectHoldings, detectHq, detectLongRunning, detectMarket, detectSystem, fnv, type CheongyakObs, type FixedObs, type HoldingObs, type HqObs } from './detect';
import { reconcileHq } from './hqReconcile';
import { recordChange, type ChangeInput } from './store';

const LAST_RUN_KEY = 'watch.last_run_at';
const LAST_QUOTES_KEY = 'watch.last_quotes_at';
export const WATCH_INTERVAL_MS = 30 * 60_000;
const QUOTE_INTERVAL_MS = 60 * 60_000;

async function snapshot<T>(env: Env, source: string): Promise<T | null> {
  const row = await first<{ data_json: string }>(env.DB, `SELECT data_json FROM change_snapshots WHERE source = ?`, source);
  if (!row) return null;
  try {
    return JSON.parse(row.data_json) as T;
  } catch {
    return null;
  }
}
async function saveSnapshot(env: Env, now: Date, source: string, data: unknown) {
  const json = JSON.stringify(data);
  await run(
    env.DB,
    `INSERT INTO change_snapshots (source, data_json, fingerprint, compared_at, updated_at) VALUES (?,?,?,?,?)
     ON CONFLICT(source) DO UPDATE SET data_json = excluded.data_json, fingerprint = excluded.fingerprint, compared_at = excluded.compared_at,
       updated_at = CASE WHEN change_snapshots.fingerprint = excluded.fingerprint THEN change_snapshots.updated_at ELSE excluded.updated_at END`,
    source,
    json,
    fnv(json),
    now.toISOString(),
    now.toISOString(),
  );
}

const krxOpen = (now: Date) => {
  const p = kstParts(now);
  const m = p.h * 60 + p.min;
  return p.dow >= 1 && p.dow <= 5 && m >= 9 * 60 && m <= 15 * 60 + 40;
};

export interface WatchReport {
  ran: boolean;
  created: number;
  errors: string[];
}

/** force=false 면 30분 간격을 지킨다. 원천 하나가 실패해도 나머지는 계속한다. */
export async function runDetection(env: Env, deps: AppDeps, opts: { force?: boolean } = {}): Promise<WatchReport> {
  const now = deps.now();
  const last = await getSetting<string | null>(env.DB, LAST_RUN_KEY, null);
  if (!opts.force && last && now.getTime() - new Date(last).getTime() < WATCH_INTERVAL_MS) return { ran: false, created: 0, errors: [] };
  await putSetting(env.DB, LAST_RUN_KEY, now.toISOString(), now);
  const prefs = await getNotifyPrefs(env);
  const changes: ChangeInput[] = [];
  const errors: string[] = [];
  const step = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      errors.push(name);
      console.error('watch_step_failed', name, logSafe((err as Error)?.message ?? String(err)));
    }
  };

  const brief = await loadBrief(env, deps).catch(() => null);
  await step('hq', async () => {
    const hq = await loadHq(env, deps);
    await reconcileHq(env, now, hq);
    const r = detectHq(await snapshot<HqObs>(env, 'hq'), hq, now);
    changes.push(...r.changes);
    if (r.snapshot) await saveSnapshot(env, now, 'hq', r.snapshot);
  });
  if (brief) {
    await step('brief', async () => void changes.push(...detectBriefMissing(brief, now)));
    await step('fixedcost', async () => {
      const r = detectFixedcost(await snapshot<FixedObs>(env, 'fixedcost'), brief, now, prefs);
      changes.push(...r.changes);
      if (r.snapshot) await saveSnapshot(env, now, 'fixedcost', r.snapshot);
    });
    await step('market', async () => void changes.push(...detectMarket(brief, prefs)));
    await step('cheongyak', async () => {
      const r = detectCheongyak(await snapshot<CheongyakObs>(env, 'cheongyak'), brief, now, prefs);
      changes.push(...r.changes);
      if (r.snapshot) await saveSnapshot(env, now, 'cheongyak', r.snapshot);
    });
  }
  await step('holdings', async () => {
    if (!krxOpen(now)) return;
    const lastQ = await getSetting<string | null>(env.DB, LAST_QUOTES_KEY, null);
    if (lastQ && now.getTime() - new Date(lastQ).getTime() < QUOTE_INTERVAL_MS) return;
    const list = (await listHoldings(env)).slice(0, 5);
    if (!list.length) return;
    await putSetting(env.DB, LAST_QUOTES_KEY, now.toISOString(), now);
    const quotes: { id: string; price: number }[] = [];
    for (const h of list) {
      const q = await quoteKrx(h.code, env, deps);
      if (q) quotes.push({ id: h.id, price: q.price });
    }
    const r = detectHoldings(await snapshot<HoldingObs>(env, 'holdings'), quotes, now, prefs);
    changes.push(...r.changes);
    if (r.snapshot) await saveSnapshot(env, now, 'holdings', r.snapshot);
  });
  await step('system', async () => {
    const [kakao, cal] = await Promise.all([kakaoConnected(env), calendarStatus(env)]);
    changes.push(...detectSystem({ kakao, calendar: cal }, now));
  });
  await step('long_running', async () => {
    const rows = await all<{ id: string; name: string; status: string; startedAt: string | null; href: string | null }>(
      env.DB,
      `SELECT execution_id AS id, workflow_name AS name, status, started_at AS startedAt, github_run_url AS href FROM workflow_executions WHERE status = 'in_progress'`,
    );
    changes.push(...detectLongRunning(rows, now));
  });

  let created = 0;
  for (const c of changes) if (await recordChange(env.DB, now, c)) created++;
  return { ran: true, created, errors };
}

export async function nextDetectionAt(env: Env, now: Date): Promise<number> {
  const last = await getSetting<string | null>(env.DB, LAST_RUN_KEY, null);
  return last ? Math.max(new Date(last).getTime() + WATCH_INTERVAL_MS, now.getTime() + 60_000) : now.getTime() + 60_000;
}
