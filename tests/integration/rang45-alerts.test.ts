// R45-04 통합 알림·저녁 정리
import { describe, expect, it } from 'vitest';
import { createHarness } from '../helpers/harness';
import { connectCalendar, fakeGcal, GCAL_ENV } from '../helpers/fakeGcal';
import { recordChange, deliverPendingChanges } from '../../worker/src/watch/store';
import { raiseAlert } from '../../worker/src/alerts/store';
import { deliverAlerts, nextAlertAt } from '../../worker/src/alerts/deliver';
import { putNotifyPrefs } from '../../worker/src/notify/notify';
import { fireDueReminders, runAgendaTick } from '../../worker/src/agenda/Agenda';
import type { AlertDto, EveningReviewDto } from '../../shared/alerts';

const NOW = new Date('2026-12-18T01:00:00Z'); // 금 10:00 KST
const WF = JSON.stringify([{ key: 'chiply', label: '칩플리', repo: 'Logic-Phantom/CHIPLY', workflow: 'daily.yml' }]);
const data = async <T>(r: Response | Promise<Response>) => ((await (await r).json()) as { data: T }).data;
type H = Awaited<ReturnType<typeof createHarness>>;
const alerts = (h: H) => h.db.raw.prepare(`SELECT * FROM alert_items ORDER BY first_at`).all() as Record<string, unknown>[];
const notes = (h: H) => (h.db.raw.prepare(`SELECT body FROM notifications`).all() as { body: string }[]).map((x) => x.body);

async function setup(now = NOW) {
  const h = await createHarness({ now, env: { APP_MODE: 'demo', RANG_WORKFLOWS: WF } });
  await h.login();
  return h;
}

describe('R45-04 통합 알림', () => {
  it('E04: GitHub 실패·HQ 장애·브리핑 지연(같은 서비스) → 근거가 연결된 사건 1개, 오래된 수치 명시. 근거 없는 동시간대 장애는 따로', async () => {
    const h = await setup();
    await recordChange(h.env.DB, NOW, { source: 'workflow:chiply', category: 'workflow', kind: 'run_failed', severity: 'critical', title: '칩플리 daily 자동화 실행 실패', ref: 'x1', fingerprint: 'workflow:x1:failed' });
    await recordChange(h.env.DB, NOW, { source: 'hq', category: 'automation', kind: 'ok_to_failed', severity: 'critical', title: '칩플리 자동화 실패 전환', ref: '7', fingerprint: 'hq:project:7:failed' });
    await recordChange(h.env.DB, NOW, { source: 'brief', category: 'automation', kind: 'missed_run', severity: 'normal', title: '칩플리(증시) 오늘 실행 누락', detail: '마지막 수집 2026-12-17T07:00', fingerprint: 'brief:missing:chiply:2026-12-18' });
    await recordChange(h.env.DB, NOW, { source: 'hq', category: 'automation', kind: 'ok_to_failed', severity: 'critical', title: '블로그 백업 자동화 실패 전환', ref: '9', fingerprint: 'hq:project:9:failed' });
    await deliverPendingChanges(h.env, h.deps);
    await deliverAlerts(h.env, h.deps);
    const list = await data<AlertDto[]>(h.request('GET', '/api/alerts'));
    expect(list).toHaveLength(2);
    const inc = list.find((a) => a.causeKey === 'svc:chiply')!;
    expect(inc.title).toBe('칩플리 장애');
    expect(inc.sources.map((s) => s.kind).sort()).toEqual(['automation_failed', 'brief_missing', 'workflow_failed']);
    expect(inc.detail).toContain('마지막 수집 2026-12-17'); // 오래된 수치를 오늘 것처럼 말하지 않음
    expect(inc.priority).toBe('P0');
    expect(list.find((a) => a.causeKey === 'hq:project:9')).toBeTruthy();
    // 랭이 돌린 실행의 실패가 든 사건만 한 번 보냄. HQ 만 알린 장애는 HQ 카톡으로 오므로 앱 안에만(D-84)
    expect(notes(h)).toHaveLength(1);
    expect(notes(h)[0]).toContain('칩플리 장애');
    // 복구(같은 워크플로 성공) → 사건 닫힘
    await recordChange(h.env.DB, NOW, { source: 'workflow:chiply', category: 'workflow', kind: 'run_completed', severity: 'normal', title: '칩플리 완료', ref: 'x2', fingerprint: 'workflow:x2:completed' });
    await deliverPendingChanges(h.env, h.deps);
    expect((await data<AlertDto[]>(h.request('GET', '/api/alerts'))).map((a) => a.causeKey)).toEqual(['hq:project:9']);
  });

  it('조용한 시간: 버리지 않고 기다렸다가 끝나면 보냄. P0 은 사용자가 켠 경우만 밤에', async () => {
    const night = new Date('2026-12-17T15:30:00Z'); // 00:30 KST
    const h = await setup(night);
    await raiseAlert(h.env, night, { kind: 'task_failed', causeKey: 'task:t1:failed', title: '작업 실패' });
    await raiseAlert(h.env, night, { kind: 'hq_incident', causeKey: 'hq:incident:1', title: '새 장애', priority: 'P0' });
    const r = await deliverAlerts(h.env, h.deps);
    expect(r.held).toBe(2);
    expect(notes(h)).toHaveLength(0);
    expect(await nextAlertAt(h.env, night)).toBe(new Date('2026-12-17T22:00:00Z').getTime()); // 07:00 KST
    await putNotifyPrefs(h.env, night, { criticalAtNight: true });
    await deliverAlerts(h.env, h.deps);
    expect(notes(h)).toEqual(['새 장애']);
    h.clock.now = new Date('2026-12-17T22:00:00Z');
    await deliverAlerts(h.env, h.deps);
    expect(notes(h)).toEqual(['새 장애', '작업 실패']);
  });

  it('30분 뒤·내일·이번만 무시·종류 끄기·중요도·이미 처리·작업 전환', async () => {
    const h = await setup();
    const mk = async (cause: string, kind = 'task_failed') => (await raiseAlert(h.env, h.clock.now, { kind, causeKey: cause, title: `알림 ${cause}` })).id;
    const act = (id: string, action: string, extra: object = {}) => data<AlertDto>(h.request('POST', `/api/alerts/${id}/action`, { action, ...extra }));

    const a = await mk('c1');
    expect((await act(a, 'snooze30')).status).toBe('snoozed');
    h.clock.now = new Date(NOW.getTime() + 31 * 60_000);
    const rep = await deliverAlerts(h.env, h.deps);
    expect(rep.reopened).toBe(1);
    expect(notes(h)).toContain('알림 c1');

    const b = await mk('c2');
    expect((await act(b, 'tomorrow')).snoozeUntil).toBe('2026-12-19T00:00:00.000Z'); // 내일 09:00 KST

    const c = await mk('c3');
    expect((await act(c, 'ignore')).status).toBe('dismissed');
    const again = await raiseAlert(h.env, h.clock.now, { kind: 'task_failed', causeKey: 'c3', title: '다시' });
    expect(again.created).toBe(true); // 이번만 무시: 다음 발생은 새 알림

    await deliverAlerts(h.env, h.deps); // 앞에서 새로 생긴 알림은 먼저 내보낸다
    const d = await mk('c4', 'market');
    await act(d, 'mute_kind');
    const m = await mk('c5', 'market');
    const before = notes(h).length;
    await deliverAlerts(h.env, h.deps);
    expect(notes(h).length).toBe(before);
    expect((h.db.get<{ status: string; delivered_at: string | null }>(`SELECT status, delivered_at FROM alert_items WHERE id = ?`, m))!.delivered_at).toBeNull();

    const e = await mk('c6', 'claude');
    expect((await act(e, 'priority', { priority: 'P3' })).priority).toBe('P3');
    expect((await raiseAlert(h.env, h.clock.now, { kind: 'claude', causeKey: 'c7', title: 'x' })) && h.db.get<{ priority: string }>(`SELECT priority FROM alert_items WHERE cause_key = 'c7'`)!.priority).toBe('P3');

    const f = await mk('c8');
    expect((await act(f, 'handled')).status).toBe('handled');
    expect((await h.request('POST', `/api/alerts/${f}/action`, { action: 'snooze30' })).status).toBe(409);

    const g = await mk('c9');
    const t = await act(g, 'to_task');
    expect(t.status).toBe('handled');
    expect(h.db.get<{ status: string; tool: string }>(`SELECT status, tool FROM tasks WHERE id = ?`, t.taskId)).toMatchObject({ status: 'planned', tool: 'reminder' });
  });

  it('다시 알리기 전 마감·해결 재확인, 발송 실패와 무시를 구분', async () => {
    const h = await setup();
    const id = (await raiseAlert(h.env, NOW, { kind: 'life_due', causeKey: 'life:x', title: '반품 기한', dueAt: new Date(NOW.getTime() + 20 * 60_000).toISOString() })).id;
    await h.request('POST', `/api/alerts/${id}/action`, { action: 'snooze30' });
    h.clock.now = new Date(NOW.getTime() + 31 * 60_000);
    expect((await deliverAlerts(h.env, h.deps)).closed).toBe(1); // 마감이 지나 다시 알리지 않음
    expect(h.db.get<{ status: string }>(`SELECT status FROM alert_items WHERE id = ?`, id)!.status).toBe('resolved');

    // 채널이 하나도 받지 않음 = 발송 실패(무시로 세지 않음)
    const r = await raiseAlert(h.env, h.clock.now, { kind: 'change', causeKey: 'chg:1', title: '변화' });
    await deliverAlerts(h.env, h.deps);
    expect(h.db.get<{ delivery_error: string | null }>(`SELECT delivery_error FROM alert_items WHERE id = ?`, r.id)!.delivery_error).toContain('받지 않았어요');
    await raiseAlert(h.env, h.clock.now, { kind: 'change', causeKey: 'chg:1', title: '변화' });
    expect(h.db.get<{ ignored_count: number }>(`SELECT ignored_count FROM alert_items WHERE id = ?`, r.id)!.ignored_count).toBe(0);
    // 접수됐는데 조치 없이 세 번 → 무시 3회, 앱 안으로 내림
    for (let i = 0; i < 3; i++) {
      h.db.raw.prepare(`UPDATE alert_items SET delivered_at = ?, delivery_error = NULL WHERE id = ?`).run(h.clock.now.toISOString(), r.id);
      await raiseAlert(h.env, h.clock.now, { kind: 'change', causeKey: 'chg:1', title: '변화' });
    }
    expect(h.db.get<{ ignored_count: number; priority: string }>(`SELECT ignored_count, priority FROM alert_items WHERE id = ?`, r.id)).toMatchObject({ ignored_count: 3, priority: 'P3' });
  });

  it('리마인더도 공통 정책: 종류를 끄면 보내지 않고 작업에 이유를 남긴다', async () => {
    const h = await setup();
    h.db.raw.exec(`INSERT INTO tasks (id,title,status,risk,tool,plan_json,what,target,reversible,created_at,updated_at,due_at) VALUES ('r1','알림: 약','planned','A1','reminder','{"message":"약 먹기"}','알림','나','취소','${NOW.toISOString()}','${NOW.toISOString()}','${NOW.toISOString()}')`);
    await h.request('PUT', '/api/alerts/prefs/reminder', { muted: true });
    await fireDueReminders(h.env, h.deps);
    expect(notes(h)).toHaveLength(0);
    expect(h.db.get<{ status: string }>(`SELECT status FROM tasks WHERE id = 'r1'`)!.status).toBe('done');
  });

  it('롤백 플래그를 끄면 예전 경로(변화 즉시 발송)', async () => {
    const h = await setup();
    await h.request('PUT', '/api/features/alerts', { on: false });
    await recordChange(h.env.DB, NOW, { source: 'a', category: 'automation', kind: 'k', severity: 'critical', title: '릴스 실패', fingerprint: 'a1' });
    await deliverPendingChanges(h.env, h.deps);
    expect(notes(h)).toEqual(['중요: 릴스 실패']);
    expect(alerts(h)).toHaveLength(0);
    expect((await h.request('GET', '/api/alerts')).status).toBe(404);
  });
});

describe('R45-04 저녁 정리', () => {
  const EVE = new Date('2026-12-18T12:30:00Z'); // 21:30 KST
  async function eveningSetup() {
    const g = fakeGcal([
      { id: 'e1', etag: '"1"', summary: '스트레칭', start: { dateTime: '2026-12-18T22:00:00+09:00' }, end: { dateTime: '2026-12-18T22:30:00+09:00' } },
      { id: 'e2', etag: '"1"', summary: '치과', start: { dateTime: '2026-12-19T10:00:00+09:00' }, end: { dateTime: '2026-12-19T11:00:00+09:00' } },
    ]);
    const h = await createHarness({ now: EVE, fetch: g.fn, env: GCAL_ENV });
    await h.login();
    await connectCalendar(h);
    const t = (id: string, status: string, due: string) =>
      h.db.raw.exec(`INSERT INTO tasks (id,title,status,risk,tool,plan_json,what,target,reversible,created_at,updated_at,due_at) VALUES ('${id}','알림: ${id}','${status}','A1','reminder','{"message":"${id}"}','알림','나','취소','2026-12-18T00:00:00Z','2026-12-18T05:00:00Z','${due}')`);
    t('left', 'planned', '2026-12-18T14:00:00Z'); // 23:00 KST
    t('fin', 'done', '2026-12-18T03:00:00Z');
    t('bad', 'failed', '2026-12-16T04:00:00Z'); // 이틀 전 실패 → 내일로 옮기면 12/19
    return { h, g };
  }

  it('정해 둔 시각에 한 번 만들고, 다시 돌려도 저녁 정리·알림 중복 0', async () => {
    const { h } = await eveningSetup();
    await runAgendaTick(h.env, h.deps);
    await runAgendaTick(h.env, h.deps);
    expect(h.db.count('evening_reviews')).toBe(1);
    expect(h.db.count('alert_items', "kind = 'evening_review'")).toBe(1);
    expect(notes(h).filter((b) => b.startsWith('저녁 정리')).length).toBe(1);
    const today = await data<{ evening: EveningReviewDto }>(h.request('GET', '/api/today'));
    const ev = today.evening;
    expect(ev.done.map((x) => x.key)).toContain('task:fin');
    expect(ev.remaining.map((x) => x.key).sort()).toEqual(['cal:e1', 'task:bad', 'task:left']);
    expect(ev.tomorrow.map((x) => x.title)).toContain('치과');
    // 수동 다시 만들기도 같은 줄
    await h.request('POST', '/api/evening/generate');
    expect(h.db.count('evening_reviews')).toBe(1);
  });

  it('고른 것만 내일로: 내부 알림은 바로, 캘린더는 승인 카드. 다시 눌러도 중복 0', async () => {
    const { h, g } = await eveningSetup();
    await h.request('POST', '/api/evening/generate');
    const day = '2026-12-18';
    const r1 = await data<EveningReviewDto>(h.request('POST', `/api/evening/${day}/replan`, { keys: ['task:left', 'cal:e1'] }));
    expect(r1.replanned['task:left']).toMatchObject({ kind: 'moved', taskId: 'left', at: '2026-12-19T14:00:00.000Z' });
    expect(r1.replanned['cal:e1']).toMatchObject({ kind: 'card', at: '2026-12-19T13:00:00.000Z' });
    const r2 = await data<EveningReviewDto>(h.request('POST', `/api/evening/${day}/replan`, { keys: ['task:bad'] }));
    expect(r2.replanned['task:bad']!.at).toBe('2026-12-19T04:00:00.000Z');
    const card = h.db.get<{ status: string; tool: string; risk: string }>(`SELECT status, tool, risk FROM tasks WHERE id = ?`, r1.replanned['cal:e1']!.taskId);
    expect(card).toMatchObject({ status: 'awaiting_approval', tool: 'calendar_update', risk: 'A3' });
    expect(g.state.patches).toBe(0); // 승인 전 외부 변경 0
    // 고르지 않은 실패 알림은 그대로
    expect(h.db.count('tasks', "status = 'planned' AND tool = 'reminder'")).toBe(2);
    const tasksBefore = h.db.count('tasks');
    await h.request('POST', `/api/evening/${day}/replan`, { keys: ['task:left', 'cal:e1'] });
    expect(h.db.count('tasks')).toBe(tasksBefore);
    expect((await h.request('POST', `/api/evening/${day}/replan`, { keys: ['task:fin'] })).status).toBe(409);
  });
});
