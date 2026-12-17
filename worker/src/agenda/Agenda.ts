// 예약 알림용 Durable Object. Cloudflare Cron(무료 5개, 이미 다 씀)을 쓰지 않고 알람 하나로 가장 이른 예약 시각에 깨어난다.
// HQ SchedulerAlarm 과 같은 방식: 실패해도 다음 알람은 반드시 다시 건다.
// Rang 2.0: 같은 알람 하나가 예약 알림·반복 루틴·워크플로 실행 확인·변화 감지(30분)·변화 알림 전달·정리(6시간)를 모두 맡는다.
// 각 단계는 따로 감싸서 하나가 실패해도 나머지는 돈다. 루틴마다·실행마다 DO 나 Cron 을 만들지 않는다.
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
import { pruneActivity } from '../activity/log';
import { nextLifeScanAt, runLifeTick } from '../life/due';

interface AlarmStateLike {
  storage: { getAlarm(): Promise<number | null>; setAlarm(t: number): Promise<void>; deleteAlarm(): Promise<void> };
}

/** 하루 한 번은 깨어나 오래된 대화 원문을 접는다 */
const HOUSEKEEPING_MS = 6 * 3600_000;
const HOUSEKEEPING_KEY = 'agenda.last_housekeeping';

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
  const ms = (iso: string | null) => (iso ? new Date(iso).getTime() : Infinity);
  const target = Math.min(ms(reminder), ms(routine), ms(exec), ms(delivery), detect, claudeJob, knowledge, ms(agentTask), proactive, diag, life, nowMs + HOUSEKEEPING_MS);
  return Math.max(target, nowMs + 1000);
}

/** 알람 한 번에 할 일. 단계마다 따로 감싼다(한 단계 실패가 다른 단계를 막지 않음) */
export async function runAgendaTick(env: Env, deps: AppDeps): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  const stepRun = async (name: string, fn: () => Promise<unknown>) => {
    try {
      out[name] = await fn();
    } catch (err) {
      out[name] = 'error';
      console.error(`agenda_${name}_failed`, (err as Error)?.message ?? String(err));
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
    await putSetting(env.DB, HOUSEKEEPING_KEY, now.toISOString(), now);
    return { expiredMemories: expired };
  });
  return out;
}

export async function fireDueReminders(env: Env, deps: AppDeps): Promise<number> {
  const now = deps.now();
  const due = await dueReminders(env.DB, now);
  for (const t of due) {
    const args = JSON.parse(t.plan_json) as { message?: string };
    const body = args.message ?? t.title;
    await setTaskStatus(env.DB, now, t.id, 'running');
    await run(env.DB, `INSERT INTO notifications (id, body, url, created_at) VALUES (?,?,?,?)`, newId('ntf'), body, '/tasks', now.toISOString());
    const pushed = await sendPushAll(env, deps);
    const kakao = await sendKakaoToMe(env, deps, body, env.PUBLIC_BASE_URL ? `${env.PUBLIC_BASE_URL}/tasks` : null, '리마인더');
    await addTaskEvent(env.DB, now, t.id, 'fired', `알림 보냄(웹 푸시 ${pushed}대${kakao ? ', 카톡' : ''})`);
    await setTaskStatus(env.DB, now, t.id, pushed > 0 || kakao ? 'done' : 'failed', { pushed, kakao });
  }
  return due.length;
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
      console.error('agenda_reschedule_failed', (err as Error)?.message ?? String(err));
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
    if (request && new URL(request.url).pathname === '/ensure') {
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
      console.error('agenda_alarm_failed', (err as Error)?.message ?? String(err));
    } finally {
      await this.reschedule();
    }
  }
}

/** 알람이 걸려 있지 않으면 건다. 콘솔을 열 때 부른다(배포 뒤 예약할 일이 없어 알람이 비는 경우를 스스로 복구) */
export async function ensureAgenda(env: Env): Promise<void> {
  if (!env.AGENDA) return;
  const stub = env.AGENDA.get(env.AGENDA.idFromName('main'));
  await stub.fetch('https://agenda.internal/ensure');
}

export async function pokeAgenda(env: Env): Promise<void> {
  if (!env.AGENDA) return;
  const stub = env.AGENDA.get(env.AGENDA.idFromName('main'));
  await stub.fetch('https://agenda.internal/schedule');
}
