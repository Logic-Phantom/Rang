// 예약 알림용 Durable Object. Cloudflare Cron(무료 5개, 이미 다 씀)을 쓰지 않고 알람 하나로 가장 이른 예약 시각에 깨어난다.
// HQ SchedulerAlarm 과 같은 방식: 실패해도 다음 알람은 반드시 다시 건다.
import { defaultDeps, type AppDeps, type Env } from '../env';
import { run } from '../lib/db';
import { newId } from '../lib/time';
import { addTaskEvent, compactConversations, dueReminders, nextReminderAt, setTaskStatus } from '../agent/repo';
import { sendKakaoToMe } from '../connectors/kakao';
import { sendPushAll } from './webpush';

interface AlarmStateLike {
  storage: { getAlarm(): Promise<number | null>; setAlarm(t: number): Promise<void>; deleteAlarm(): Promise<void> };
}

/** 하루 한 번은 깨어나 오래된 대화 원문을 접는다 */
const HOUSEKEEPING_MS = 6 * 3600_000;

export async function fireDueReminders(env: Env, deps: AppDeps): Promise<number> {
  const now = deps.now();
  const due = await dueReminders(env.DB, now);
  for (const t of due) {
    const args = JSON.parse(t.plan_json) as { message?: string };
    const body = args.message ?? t.title;
    await setTaskStatus(env.DB, now, t.id, 'running');
    await run(env.DB, `INSERT INTO notifications (id, body, url, created_at) VALUES (?,?,?,?)`, newId('ntf'), body, '/tasks', now.toISOString());
    const pushed = await sendPushAll(env, deps);
    const kakao = await sendKakaoToMe(env, deps, body, env.PUBLIC_BASE_URL ? `${env.PUBLIC_BASE_URL}/tasks` : null);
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
    const next = await nextReminderAt(this.env.DB);
    const nowMs = this.deps.now().getTime();
    const target = Math.min(next ? Math.max(new Date(next).getTime(), nowMs + 1000) : Infinity, nowMs + HOUSEKEEPING_MS);
    await this.state.storage.setAlarm(target);
    return target;
  }

  /** 예약을 만들거나 지울 때 Worker 가 부른다 */
  async fetch(): Promise<Response> {
    const at = await this.reschedule();
    return Response.json({ nextAlarmAt: new Date(at).toISOString() });
  }

  async alarm(): Promise<void> {
    try {
      await fireDueReminders(this.env, this.deps);
      await compactConversations(this.env.DB, this.deps.now());
    } catch (err) {
      console.error('agenda_alarm_failed', (err as Error)?.message ?? String(err));
    } finally {
      await this.reschedule();
    }
  }
}

export async function pokeAgenda(env: Env): Promise<void> {
  if (!env.AGENDA) return;
  const stub = env.AGENDA.get(env.AGENDA.idFromName('main'));
  await stub.fetch('https://agenda.internal/schedule');
}
