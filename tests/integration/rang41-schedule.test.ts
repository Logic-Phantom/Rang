// 랭 4.1 R41-02 스케줄 복구(가짜 시계). 실제 Cloudflare 알람·외부 발송은 없다(푸시 구독·카카오 연결 없음).
import { describe, expect, it } from 'vitest';
import { createHarness } from '../helpers/harness';
import { Agenda, fireDueReminders, runAgendaTick } from '../../worker/src/agenda/Agenda';
import { createTask } from '../../worker/src/agent/repo';
import { JOB_QUARANTINE_AFTER, runJob } from '../../worker/src/schedule/jobs';
import { findLate, runWatch, watchHealth } from '../../worker/src/schedule/watch';

const NOW = new Date('2026-12-15T00:00:00Z'); // KST 09:00

function fakeStorage() {
  let alarm: number | null = null;
  return {
    storage: {
      getAlarm: async () => alarm,
      setAlarm: async (t: number) => {
        alarm = t;
      },
      deleteAlarm: async () => {
        alarm = null;
      },
    },
    get alarm() {
      return alarm;
    },
  };
}

async function reminderAt(h: Awaited<ReturnType<typeof createHarness>>, at: Date, message = '약 먹기') {
  return createTask(h.db, h.clock.now, { title: `알림: ${message}`, status: 'planned', risk: 'A1', tool: 'reminder', args: { message }, what: '알림', where: '나에게', reversible: '취소 가능', dueAt: at.toISOString() });
}

describe('R41-02 알람 복구', () => {
  it('6시간 뒤로 잘못 잡힌 알람은 /ensure 가 가장 이른 할 일 시각으로 당긴다', async () => {
    const h = await createHarness({ now: NOW });
    await reminderAt(h, new Date(NOW.getTime() + 60_000));
    const st = fakeStorage();
    await st.storage.setAlarm(NOW.getTime() + 6 * 3600_000);
    const agenda = new Agenda(st, h.env, h.deps);
    const res = (await (await agenda.fetch(new Request('https://agenda.internal/ensure'))).json()) as { nextAlarmAt: string; kept?: boolean };
    expect(res.kept).toBeUndefined();
    // 6시간 뒤가 아니라 리마인더(1분 뒤) 이전으로 당겨진다(그보다 이른 점검 일이 있으면 그 시각)
    expect(st.alarm!).toBeLessThanOrEqual(NOW.getTime() + 60_000);
  });

  it('E05: 앱이 닫힌 채 알람을 놓쳐도 외부 감시가 복구하고, 겹쳐 돌아도 마감 알림은 1번', async () => {
    const h = await createHarness({ now: NOW, env: { RANG_WATCH_SECRET: 'watch-secret-value' } });
    const id = await reminderAt(h, new Date(NOW.getTime() - 40 * 60_000)); // 40분 전에 울렸어야 함
    expect((await findLate(h.env, NOW)).map((x) => x.id)).toContain(id);
    // 세션 없이 비밀 헤더로만(외부 무료 스케줄러)
    const noAuth = await h.app.request('https://rang.example.test/api/agenda/watch/external', { method: 'POST' }, h.env);
    expect(noAuth.status).toBe(403);
    const wrong = await h.app.request('https://rang.example.test/api/agenda/watch/external', { method: 'POST', headers: { authorization: 'Bearer nope' } }, h.env);
    expect(wrong.status).toBe(403);
    const ok = await h.app.request('https://rang.example.test/api/agenda/watch/external', { method: 'POST', headers: { authorization: 'Bearer watch-secret-value' } }, h.env);
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { data: { late: number; recovered: number } };
    expect(body.data.late, JSON.stringify(await findLate(h.env, NOW))).toBe(1);
    expect(body.data.recovered).toBe(1);
    // (감시가 돌린 변화 감지가 HQ 미연결 알림을 따로 남길 수 있다 → 리마인더 문구로 센다)
    expect(h.db.count('notifications', "body = '약 먹기'")).toBe(1);
    // 알람과 감시가 동시에 돌아도(같은 리마인더) 두 번 보내지 않는다
    const id2 = await reminderAt(h, new Date(NOW.getTime() - 5 * 60_000), '물 마시기');
    await Promise.all([fireDueReminders(h.env, h.deps), fireDueReminders(h.env, h.deps), runAgendaTick(h.env, h.deps)]);
    expect(h.db.count('notifications', "body = '물 마시기'")).toBe(1);
    expect(h.db.count('notifications', "body = '약 먹기'")).toBe(1);
    expect(h.db.count('task_events', "task_id = ? AND kind = 'fired'", id2)).toBe(1);
    // 5분 안에 다시 부르면 실제로 돌지 않는다
    const again = await h.app.request('https://rang.example.test/api/agenda/watch/external', { method: 'POST', headers: { authorization: 'Bearer watch-secret-value' } }, h.env);
    expect(((await again.json()) as { data: { skipped: string } }).data.skipped).toBe('too_soon');
  });

  it('비밀이 설정되지 않았으면 외부 감시 경로는 없다(404)', async () => {
    const h = await createHarness({ now: NOW });
    const r = await h.app.request('https://rang.example.test/api/agenda/watch/external', { method: 'POST', headers: { authorization: 'Bearer x' } }, h.env);
    expect(r.status).toBe(404);
  });

  it('재배포로 중단돼 남은 실행 잠금은 만료 뒤 회수해 다시 돈다', async () => {
    const h = await createHarness({ now: NOW });
    let calls = 0;
    const fn = async () => ++calls;
    // 이전 실행이 잠금을 잡은 채 사라짐(재배포)
    h.db.raw.prepare(`INSERT INTO agenda_jobs (job, attempt, lease_until, updated_at) VALUES ('reminders', 0, ?, ?)`).run(new Date(NOW.getTime() + 30_000).toISOString(), NOW.toISOString());
    expect(await runJob(h.env, h.deps.now, 'reminders', fn)).toEqual({ ran: false, skipped: 'locked' });
    h.clock.now = new Date(NOW.getTime() + 31_000);
    expect(await runJob(h.env, h.deps.now, 'reminders', fn)).toEqual({ ran: true, value: 1 });
    expect(h.db.count('activity_log', "kind = 'job_recovered'")).toBe(1);
  });

  it('실패는 지수 백오프, 연속 5번이면 격리 — 다른 일은 계속 돈다', async () => {
    const h = await createHarness({ now: NOW });
    const bad = async () => {
      throw new Error('커넥터 오류');
    };
    let t = NOW.getTime();
    const delays: number[] = [];
    for (let i = 0; i < JOB_QUARANTINE_AFTER; i++) {
      h.clock.now = new Date(t);
      const r = await runJob(h.env, h.deps.now, 'detection', bad);
      expect('error' in r).toBe(true);
      const row = h.db.get<{ due_at: string; attempt: number }>(`SELECT due_at, attempt FROM agenda_jobs WHERE job = 'detection'`);
      delays.push(new Date(row.due_at).getTime() - t);
      // 백오프 전에는 돌지 않는다
      expect(await runJob(h.env, h.deps.now, 'detection', bad)).toEqual({ ran: false, skipped: i + 1 >= JOB_QUARANTINE_AFTER ? 'quarantined' : 'backoff' });
      t = new Date(row.due_at).getTime() + 1;
    }
    expect(delays).toEqual([60_000, 120_000, 240_000, 480_000, 960_000]);
    h.clock.now = new Date(t);
    expect(await runJob(h.env, h.deps.now, 'detection', bad)).toEqual({ ran: false, skipped: 'quarantined' });
    expect(await runJob(h.env, h.deps.now, 'delivery', async () => 'ok')).toEqual({ ran: true, value: 'ok' });
    const health = await watchHealth(h.env, h.clock.now);
    expect(health.jobs.find((j) => j.job === 'detection')!.quarantinedUntil).not.toBeNull();
  });

  it('작업별 시간 제한: 끝나지 않는 일은 실패로 기록하고 잠금을 푼다', async () => {
    const h = await createHarness({ now: NOW });
    const r = await runJob(h.env, h.deps.now, 'knowledge', () => new Promise(() => undefined), { timeoutMs: 30 });
    expect('error' in r && r.error).toContain('시간 초과');
    expect(h.db.get<{ lease_until: string | null }>(`SELECT lease_until FROM agenda_jobs WHERE job = 'knowledge'`).lease_until).toBeNull();
  });

  it('감시 기록: 마지막 성공·가장 오래 늦은 일이 진단에 보인다', async () => {
    const h = await createHarness({ now: NOW });
    await h.login();
    await reminderAt(h, new Date(NOW.getTime() - 3 * 3600_000));
    const r = await runWatch(h.env, h.deps, 'app', () => runAgendaTick(h.env, h.deps));
    expect(r.oldest?.kind).toBe('reminder');
    expect(r.oldest!.lateMs).toBe(3 * 3600_000);
    const health = (await (await h.request('GET', '/api/agenda/health')).json()) as { data: { lastWatch: { source: string; recovered: number }; late: unknown[] } };
    expect(health.data.lastWatch.source).toBe('app');
    expect(health.data.lastWatch.recovered).toBe(1);
    expect(health.data.late).toHaveLength(0);
  });
});
