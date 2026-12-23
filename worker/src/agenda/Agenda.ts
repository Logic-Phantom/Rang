// 예약 알림용 Durable Object. Cloudflare Cron(무료 5개, 이미 다 씀)을 쓰지 않고 알람 하나로 가장 이른 예약 시각에 깨어난다.
// HQ SchedulerAlarm 과 같은 방식: 실패해도 다음 알람은 반드시 다시 건다.
// Rang 2.0: 같은 알람 하나가 예약 알림·반복 루틴·워크플로 실행 확인·변화 감지(30분)·변화 알림 전달·정리(6시간)를 모두 맡는다.
// 각 단계는 따로 감싸서 하나가 실패해도 나머지는 돈다. 루틴마다·실행마다 DO 나 Cron 을 만들지 않는다.
import { expireModes, modePolicy, nextModeEndAt } from '../personal/modes';
import { pruneObservations } from '../personal/observe';
import { pruneRelations } from '../relations/graph';
import { nextAutomationAt, pruneAutomationRuns, runAutomations } from '../automation/engine';
import { computeInsights, pruneInsights } from '../insight/engine';
import { alertsOn, deliverAlerts, deliverExplicit, nextAlertAt, sendAlert } from '../alerts/deliver';
import { pruneAlertItems } from '../alerts/store';
import { generateEvening, nextEveningAt } from '../evening/review';
import { featureOn } from '../lib/features';
import { healthDue, runHealthCheck } from '../ops/health';
import { scanRecords } from '../ops/records';
import { reportTick } from '../report/rollup';
import { logSafe } from '../privacy/policy';
import { prunePairings } from '../routes/pair';
import { defaultDeps, type AppDeps, type Env } from '../env';
import { run } from '../lib/db';
import { getSetting, putSetting } from '../lib/kv';
import { newId } from '../lib/time';
import { addTaskEvent, compactConversations, dueReminders, expireMemories, nextReminderAt, setTaskStatus } from '../agent/repo';
import { sendKakaoToMe } from '../connectors/kakao';
import { executeRoutine } from '../routines/actions';
import { nextRoutineAt, pruneRoutineRuns, runDueRoutines } from '../routines/engine';
import { nextDetectionAt, runDetection } from '../watch/engine';
import { deliverPendingChanges, nextDeliveryAt, pruneChanges } from '../watch/store';
import { nextExecutionCheckAt, pollExecutions, pruneExecutions } from '../workflows/tracker';
import { expireJobs, nextJobDeadline, pruneJobs } from '../claude/jobs';
import { nextKnowledgeAt, syncKnowledge } from '../knowledge/knowledge';
import { sendPushAll } from './webpush';
import { expireStaleTasks, nextAgentTaskAt, runDueAgentTasks } from '../taskengine/runner';
import { pruneAgentTasks } from '../taskengine/store';
import { generateSuggestions, nextProactiveAt, pruneSuggestions } from '../proactive/suggestions';
import { nextDiagnosticsAt, runDiagnostics } from '../diag/selfcheck';
import { pruneActivity, recordActivity } from '../activity/log';
import { nextLifeScanAt, runLifeTick } from '../life/due';
import { blockedJobs, nextJobRetryAt, runJob } from '../schedule/jobs';
import { pruneWatch, runWatch, type WatchResult, type WatchSource } from '../schedule/watch';

interface AlarmStateLike {
  storage: {
    getAlarm(): Promise<number | null>;
    setAlarm(t: number): Promise<void>;
    deleteAlarm(): Promise<void>;
    get?<T>(key: string): Promise<T | undefined>;
    put?<T>(key: string, value: T): Promise<void>;
  };
}

/** 하루 한 번은 깨어나 오래된 대화 원문을 접는다 */
const HOUSEKEEPING_MS = 6 * 3600_000;
const HOUSEKEEPING_KEY = 'agenda.last_housekeeping';

/** 알람이 이보다 짧은 간격으로 이만큼 연달아 울리면 헛도는 것으로 보고 간격을 늘린다(여러 단계 작업은 5초 간격이라 여유를 둔다) */
export const QUICK_WAKE_MS = 30_000;
export const QUICK_WAKE_LIMIT = 20;
export const SPIN_MAX_DELAY_MS = 5 * 60_000;
const SPIN_KEY = 'quickWakes';
/** 연속 n번째 짧은 알람에 둘 최소 간격(0 이면 그대로) */
export function spinDelayMs(n: number): number {
  return n <= QUICK_WAKE_LIMIT ? 0 : Math.min(60_000 * 2 ** (n - QUICK_WAKE_LIMIT - 1), SPIN_MAX_DELAY_MS);
}

/** 다음에 깨어날 시각: 각 일정 중 가장 이른 것. 과거면 1초 뒤 */
export async function nextWakeAt(env: Env, now: Date): Promise<number> {
  const nowMs = now.getTime();
  const [reminder, routine, exec, delivery, detect, claudeJob, knowledge] = await Promise.all([
    nextReminderAt(env.DB),
    nextRoutineAt(env.DB),
    nextExecutionCheckAt(env),
    nextDeliveryAt(env, now),
    env.APP_MODE === 'demo' ? Promise.resolve(Infinity) : nextDetectionAt(env, now),
    nextJobDeadline(env),
    env.APP_MODE === 'demo' ? Promise.resolve(Infinity) : nextKnowledgeAt(env),
  ]);
  // 랭 3.0: 작업 이어 하기·선제적 제안·정기 진단. 마이그레이션 0006 전이면(테이블 없음) 건너뛴다(기존 알람을 막지 않게)
  const [agentTask, proactive, diag] = await Promise.all([
    nextAgentTaskAt(env).catch(() => null),
    env.APP_MODE === 'demo' ? Promise.resolve(Infinity) : nextProactiveAt(env).catch(() => Infinity),
    env.APP_MODE === 'demo' ? Promise.resolve(Infinity) : nextDiagnosticsAt(env).catch(() => Infinity),
  ]);
  // 랭 4.0: 생활 점검(하루 1회)·가격 확인. 마이그레이션 0008 전이면 건너뛴다
  const life = await nextLifeScanAt(env, now).catch(() => Infinity);
  // 랭 4.1: 실패한 일의 재시도 시각
  const jobRetry = await nextJobRetryAt(env, now).catch(() => null);
  // 랭 4.5: 통합 알림(미룸·조용한 시간 끝·묶음)·저녁 정리 시각
  const alertsAt = await nextAlertAt(env, now).catch(() => Infinity);
  const autoNext = (await featureOn(env.DB, 'automation').catch(() => false)) ? await nextAutomationAt(env, now).catch(() => Infinity) : Infinity;
  const eveningNext = (await featureOn(env.DB, 'evening').catch(() => false)) ? await nextEveningAt(env, now).catch(() => Infinity) : Infinity;
  const modeEnd = await nextModeEndAt(env, now).catch(() => Infinity);
  const ms = (iso: string | null) => (iso ? new Date(iso).getTime() : Infinity);
  // 격리·백오프·잠금 중인 일은 풀리는 시각까지 알람을 깨우지 않는다
  const blocked = await blockedJobs(env, now).catch(() => new Map<string, number>());
  const own: [string, number][] = [
    ['alerts', alertsAt],
    ['evening', eveningNext],
    ['automations', autoNext],
    ['modes', modeEnd],
    ['reminders', ms(reminder)],
    ['routines', ms(routine)],
    ['executions', ms(exec)],
    ['delivery', ms(delivery)],
    ['detection', detect],
    ['claudeJobs', claudeJob],
    ['knowledge', knowledge],
    ['agentTasks', ms(agentTask)],
    ['proactive', proactive],
    ['diagnostics', diag],
    ['life', life],
  ];
  const target = Math.min(...own.map(([job, t]) => Math.max(t, blocked.get(job) ?? 0)), ms(jobRetry), nowMs + HOUSEKEEPING_MS);
  return Math.max(target, nowMs + 1000);
}

/** 알람 한 번에 할 일. 단계마다 따로 감싼다(한 단계 실패가 다른 단계를 막지 않음) */
export async function runAgendaTick(env: Env, deps: AppDeps): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  // 랭 4.1: 일마다 시간 제한·잠금·재시도 백오프·반복 실패 격리(schedule/jobs.ts). 한 일의 실패가 다음 일을 막지 않는다
  const stepRun = async (name: string, fn: () => Promise<unknown>) => {
    try {
      const r = await runJob(env, deps.now, name, fn);
      out[name] = 'value' in r ? r.value : 'error' in r ? 'error' : `skip:${r.skipped}`;
    } catch (err) {
      out[name] = 'error';
      console.error(`agenda_${name}_failed`, logSafe((err as Error)?.message ?? String(err)));
    }
  };
  await stepRun('reminders', () => fireDueReminders(env, deps));
  await stepRun('routines', () => runDueRoutines(env, deps, executeRoutine));
  await stepRun('executions', () => pollExecutions(env, deps));
  if (env.APP_MODE !== 'demo') await stepRun('detection', () => runDetection(env, deps));
  await stepRun('delivery', () => deliverPendingChanges(env, deps));
  await stepRun('claudeJobs', () => expireJobs(env, deps));
  if (env.APP_MODE !== 'demo' && (await nextKnowledgeAt(env)) <= deps.now().getTime()) await stepRun('knowledge', () => syncKnowledge(env, deps));
  // 랭 3.0: 기다리던 작업 단계 이어 하기(한 번에 최대 3개 작업, 작업마다 최대 4단계)
  const dueTask = await nextAgentTaskAt(env).catch(() => null);
  if (dueTask && new Date(dueTask).getTime() <= deps.now().getTime()) await stepRun('agentTasks', () => runDueAgentTasks(env, deps));
  if (env.APP_MODE !== 'demo' && (await nextProactiveAt(env).catch(() => Infinity)) <= deps.now().getTime()) await stepRun('proactive', () => generateSuggestions(env, deps));
  if (env.APP_MODE !== 'demo' && (await nextDiagnosticsAt(env).catch(() => Infinity)) <= deps.now().getTime()) await stepRun('diagnostics', async () => (await runDiagnostics(env, deps, 'quick')).overall);
  // 랭 4.0: 생활 점검·가격 확인(기한이 됐을 때만)
  if ((await nextLifeScanAt(env, deps.now()).catch(() => Infinity)) <= deps.now().getTime()) await stepRun('life', () => runLifeTick(env, deps));
  // 랭 4.5(R45-04): 저녁 정리 → 통합 알림 발송(앞 단계들이 넣은 후보까지)(기능이 꺼져 있거나 표가 없으면 건너뜀)
  if ((await featureOn(env.DB, 'evening').catch(() => false)) && (await nextEveningAt(env, deps.now())) <= deps.now().getTime()) await stepRun('evening', () => runEvening(env, deps));
  // 랭 5.0(R50-03): 조건부 자동화(때가 된 것만 평가)
  if (await featureOn(env.DB, 'automation').catch(() => false)) await stepRun('automations', () => runAutomations(env, deps));
  // 랭 5.0(R50-01): 상황 판단은 한 시간에 한 번 다시 계산(화면을 열면 그때도 계산). 알림은 보내지 않는다(제안은 화면·대화에서만)
  // 랭 5.0(R50-04): 끝 시각이 지난 모드를 닫고 유효한 보류 알림만 요약
  if ((await nextModeEndAt(env, deps.now()).catch(() => Infinity)) <= deps.now().getTime()) await stepRun('modes', () => expireModes(env, deps));
  if ((await featureOn(env.DB, 'insight').catch(() => false)) && (await modePolicy(env, deps.now())).background && deps.now().getTime() - new Date(await getSetting<string>(env.DB, 'insight.last_tick', '1970-01-01T00:00:00Z')).getTime() >= 3600_000) {
    await stepRun('insight', async () => {
      const r = await computeInsights(env, deps);
      await putSetting(env.DB, 'insight.last_tick', deps.now().toISOString(), deps.now());
      return { created: r.created, updated: r.updated, released: r.released };
    });
  }
  // D-67: 기한이 된 결정·약속을 인박스에 올리고, 3시간에 한 번 자동화를 점검한다. 알람은 다른 일로 깨어난 것을 함께 쓴다
  if (await featureOn(env.DB, 'ops').catch(() => false)) {
    await stepRun('records', () => scanRecords(env, deps.now()));
    if (env.APP_MODE !== 'demo' && (await healthDue(env, deps.now()).catch(() => false))) await stepRun('health', async () => (await runHealthCheck(env, deps)).checkedAt);
  }
  if (await alertsOn(env).catch(() => false)) await stepRun('alerts', () => deliverAlerts(env, deps));
  // 랭 6.0(R60-01): 월별 최소 집계(하루 한 번). 아래 원문 정리보다 먼저
  if (await featureOn(env.DB, 'reports').catch(() => false)) await stepRun('reports', () => reportTick(env, deps));
  await stepRun('housekeeping', async () => {
    const now = deps.now();
    const last = await getSetting<string | null>(env.DB, HOUSEKEEPING_KEY, null);
    if (last && now.getTime() - new Date(last).getTime() < HOUSEKEEPING_MS - 60_000) return 'skip';
    await compactConversations(env.DB, now);
    const expired = await expireMemories(env.DB, now);
    await pruneExecutions(env, now);
    await pruneChanges(env.DB, now);
    await pruneRoutineRuns(env.DB, now);
    await pruneJobs(env, now);
    // 랭 3.0 정리(테이블이 없으면 조용히 건너뛴다)
    await expireStaleTasks(env, deps).catch(() => 0);
    await pruneAgentTasks(env.DB, now).catch(() => 0);
    await pruneSuggestions(env.DB, now).catch(() => 0);
    await pruneActivity(env.DB, now).catch(() => 0);
    await prunePairings(env.DB, now).catch(() => 0);
    await pruneWatch(env, now).catch(() => 0);
    await pruneAlertItems(env, now).catch(() => undefined);
    await pruneInsights(env, now).catch(() => undefined);
    await pruneAutomationRuns(env, now).catch(() => undefined);
    await pruneObservations(env, now).catch(() => undefined);
    await pruneRelations(env, deps).catch(() => undefined);
    await putSetting(env.DB, HOUSEKEEPING_KEY, now.toISOString(), now);
    return { expiredMemories: expired };
  });
  return out;
}

export async function fireDueReminders(env: Env, deps: AppDeps): Promise<number> {
  const now = deps.now();
  const due = await dueReminders(env.DB, now);
  let fired = 0;
  for (const t of due) {
    const args = JSON.parse(t.plan_json) as { message?: string };
    const body = args.message ?? t.title;
    // 랭 4.1: 한 번만 차지(알람·감시가 겹쳐 돌아도 같은 마감 알림을 두 번 보내지 않음)
    const claimed = await run(env.DB, `UPDATE tasks SET status = 'running', updated_at = ? WHERE id = ? AND status = 'planned'`, now.toISOString(), t.id);
    if (claimed.meta.changes === 0) continue;
    fired++;
    // R45-04: 공통 정책을 거친다(사용자가 정한 시각이라 조용한 시간에도 보냄, 종류를 껐으면 보내지 않음)
    const { pushed, kakao, muted } = await deliverExplicit(env, deps, { kind: 'reminder', causeKey: `reminder:${t.id}`, title: body.slice(0, 160) }, body, '/tasks', async () => {
      await run(env.DB, `INSERT INTO notifications (id, body, url, created_at) VALUES (?,?,?,?)`, newId('ntf'), body, '/tasks', now.toISOString());
      const pushed = await sendPushAll(env, deps);
      const kakao = await sendKakaoToMe(env, deps, body, env.PUBLIC_BASE_URL ? `${env.PUBLIC_BASE_URL}/tasks` : null, '리마인더');
      return { pushed, kakao };
    });
    if (muted) {
      await addTaskEvent(env.DB, now, t.id, 'fired', '리마인더 알림 종류를 꺼 둬서 보내지 않음');
      await setTaskStatus(env.DB, now, t.id, 'done', { pushed: 0, kakao: false, muted: true });
      continue;
    }
    await addTaskEvent(env.DB, now, t.id, 'fired', `알림 보냄(웹 푸시 ${pushed}대${kakao ? ', 카톡' : ''})`);
    await setTaskStatus(env.DB, now, t.id, pushed > 0 || kakao ? 'done' : 'failed', { pushed, kakao });
  }
  return fired;
}

export class Agenda {
  constructor(
    private readonly state: AlarmStateLike,
    private readonly env: Env,
    private readonly deps: AppDeps = defaultDeps,
  ) {}

  private async reschedule() {
    let target: number;
    try {
      target = await nextWakeAt(this.env, this.deps.now());
    } catch (err) {
      console.error('agenda_reschedule_failed', logSafe((err as Error)?.message ?? String(err)));
      target = this.deps.now().getTime() + 15 * 60_000;
    }
    await this.state.storage.setAlarm(target);
    return target;
  }

  /**
   * 예약을 만들거나 지울 때 Worker 가 부른다.
   * /ensure 는 알람이 없거나 필요한 시각보다 늦게 걸려 있을 때만 다시 건다
   * (배포 직후: 이전 코드가 건 알람이 몇 시간 뒤라 새 할 일(변화 감지 등)이 늦어지는 경우).
   */
  async fetch(request?: Request): Promise<Response> {
    const path = request ? new URL(request.url).pathname : '';
    if (request && path === '/watch') {
      // 랭 4.1 감시: DO 안에서 돌려 알람 틱과 직렬화한다
      const source = (new URL(request.url).searchParams.get('source') ?? 'ensure') as WatchSource;
      let result: WatchResult;
      try {
        result = await runWatch(this.env, this.deps, source, () => runAgendaTick(this.env, this.deps));
      } finally {
        await this.reschedule();
      }
      return Response.json(result);
    }
    if (request && path === '/ensure') {
      const cur = await this.state.storage.getAlarm();
      if (cur != null) {
        const want = await nextWakeAt(this.env, this.deps.now()).catch(() => cur);
        if (cur <= want) return Response.json({ nextAlarmAt: new Date(cur).toISOString(), kept: true });
      }
    }
    const at = await this.reschedule();
    return Response.json({ nextAlarmAt: new Date(at).toISOString() });
  }

  async alarm(): Promise<void> {
    try {
      await runAgendaTick(this.env, this.deps);
    } catch (err) {
      console.error('agenda_alarm_failed', logSafe((err as Error)?.message ?? String(err)));
    } finally {
      await this.guardSpin(await this.reschedule());
    }
  }

  /**
   * 마지막 안전장치: 원인이 무엇이든(다음 시각 계산 오류, D1 쓰기 한도 소진으로 완료 기록 실패 등) 알람이 끝없이 짧게 울리지 않게 한다.
   * 횟수는 D1 이 아니라 DO 저장소에 둔다. 사용자가 정한 시각(리마인더·루틴)은 늦추지 않는다.
   */
  private async guardSpin(target: number): Promise<void> {
    const { storage } = this.state;
    if (!storage.get || !storage.put) return;
    try {
      const now = this.deps.now();
      const prev = (await storage.get<number>(SPIN_KEY)) ?? 0;
      const n = target - now.getTime() < QUICK_WAKE_MS ? prev + 1 : 0;
      const delay = spinDelayMs(n);
      if (delay) {
        const exact = (await Promise.all([nextReminderAt(this.env.DB), nextRoutineAt(this.env.DB)]).catch(() => [] as (string | null)[])).filter((x): x is string => !!x).map((x) => new Date(x).getTime());
        await storage.setAlarm(Math.min(now.getTime() + delay, ...exact.filter((t) => t > now.getTime())));
        if (n === QUICK_WAKE_LIMIT + 1) {
          console.error('agenda_spin_guard', n);
          await recordActivity(this.env.DB, now, { kind: 'alarm_spin', actor: 'system', summary: `알람이 ${n}번 연달아 짧게 울려 간격을 늘림(헛돌기 방지)` }).catch(() => undefined);
        }
      }
      if (n !== prev) await storage.put(SPIN_KEY, n);
    } catch (err) {
      console.error('agenda_spin_guard_failed', logSafe((err as Error)?.message ?? String(err)));
    }
  }
}

/** 알람이 걸려 있지 않으면 건다. 콘솔을 열 때 부른다(배포 뒤 예약할 일이 없어 알람이 비는 경우를 스스로 복구) */
export async function ensureAgenda(env: Env): Promise<void> {
  if (!env.AGENDA) return;
  const stub = env.AGENDA.get(env.AGENDA.idFromName('main'));
  await stub.fetch('https://agenda.internal/ensure');
}

/** 감시 한 번(DO 가 있으면 DO 안에서, 없으면 여기서) */
export async function watchAgenda(env: Env, deps: AppDeps, source: WatchSource): Promise<WatchResult> {
  if (env.AGENDA) {
    const stub = env.AGENDA.get(env.AGENDA.idFromName('main'));
    const res = await stub.fetch(`https://agenda.internal/watch?source=${source}`);
    return (await res.json()) as WatchResult;
  }
  return runWatch(env, deps, source, () => runAgendaTick(env, deps));
}

export async function pokeAgenda(env: Env): Promise<void> {
  if (!env.AGENDA) return;
  const stub = env.AGENDA.get(env.AGENDA.idFromName('main'));
  await stub.fetch('https://agenda.internal/schedule');
}

/** 저녁 정리를 만들고(같은 날은 같은 줄) 한 번 알린다(원인 ID evening:<날짜> — 다시 만들어도 알림 중복 0) */
async function runEvening(env: Env, deps: AppDeps) {
  const { review, created } = await generateEvening(env, deps);
  const left = review.remaining.length;
  const body = `저녁 정리: 완료 ${review.done.length}건, 남은 일 ${left}건, 내일 일정 ${review.tomorrow.length}건${review.errors.length ? `, 확인할 갱신 오류 ${review.errors.length}건` : ''}`;
  await sendAlert(env, deps, { kind: 'evening_review', causeKey: `evening:${review.day}`, title: body }, () => notifyEvening(env, deps, body));
  return { day: review.day, created };
}
async function notifyEvening(env: Env, deps: AppDeps, body: string) {
  const { notifyMe } = await import('../notify/notify');
  await notifyMe(env, deps, body, '/today');
}
