// 2026-12-22 사고: 지난 재시도 시각 하나 때문에 알람이 6시간 동안 헛돌아 D1 하루 쓰기 한도를 다 썼다 → 랭·HQ 정지 → 09시에 가짜 "새 장애".
import { describe, expect, it } from 'vitest';
import { createHarness } from '../helpers/harness';
import { Agenda, nextWakeAt, QUICK_WAKE_LIMIT, SPIN_MAX_DELAY_MS, spinDelayMs } from '../../worker/src/agenda/Agenda';
import { createTask } from '../../worker/src/agent/repo';
import { blockedJobs, nextJobRetryAt } from '../../worker/src/schedule/jobs';
import { deliverPendingChanges, listChanges, recordChange } from '../../worker/src/watch/store';
import { detectHq, hqObservation } from '../../worker/src/watch/detect';
import { hqCleared, reconcileHq } from '../../worker/src/watch/hqReconcile';
import { formatKakaoText } from '../../worker/src/notify/kakaoText';
import type { HqSnapshot } from '../../worker/src/connectors/hq';

const NOW = new Date('2026-12-22T11:55:00Z');
const at = (min: number) => new Date(NOW.getTime() + min * 60_000).toISOString();
type H = Awaited<ReturnType<typeof createHarness>>;
const job = (h: H, name: string, attempt: number, due: string | null, quarantine: string | null = null) =>
  h.db.raw.prepare(`INSERT INTO agenda_jobs (job, attempt, due_at, quarantined_until, updated_at) VALUES (?,?,?,?,?)`).run(name, attempt, due, quarantine, NOW.toISOString());
const setting = (h: H, key: string, v: unknown) => h.db.raw.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, JSON.stringify(v), NOW.toISOString());
/** 주기적인 일을 모두 방금 끝난 것으로 */
function settled(h: H, knowledgeDue = at(355)) {
  setting(h, 'watch.last_run_at', NOW.toISOString());
  setting(h, 'knowledge.state', { refreshAt: knowledgeDue, lastSyncAt: NOW.toISOString(), feeds: {}, errors: {}, pendingAt: null });
  setting(h, 'proactive.last_run', NOW.toISOString());
  setting(h, 'diag.last', { at: NOW.toISOString(), mode: 'quick', overall: 'healthy', checks: [] });
  setting(h, 'evening.prefs', { on: false, time: '21:00' });
}
function storage() {
  const kv = new Map<string, unknown>();
  let alarm: number | null = null;
  return {
    storage: {
      getAlarm: async () => alarm,
      setAlarm: async (t: number) => void (alarm = t),
      deleteAlarm: async () => void (alarm = null),
      get: async <T,>(k: string) => kv.get(k) as T | undefined,
      put: async <T,>(k: string, v: T) => void kv.set(k, v),
    },
    get alarm() {
      return alarm!;
    },
  };
}

describe('알람 헛돌기 방지', () => {
  it('시간 초과 뒤 뒤늦게 끝난 일: 지난 재시도 시각이 남아도 알람을 1초 뒤로 당기지 않는다', async () => {
    const h = await createHarness({ now: NOW });
    settled(h);
    job(h, 'knowledge', 1, at(-1));
    expect(await nextJobRetryAt(h.env, NOW)).toBeNull();
    expect((await nextWakeAt(h.env, NOW)) - NOW.getTime()).toBeGreaterThan(60_000);
  });

  it('격리·백오프 중인 일은 예정이 지났어도 풀리는 시각까지 깨우지 않고, 풀리면 깨운다', async () => {
    const h = await createHarness({ now: NOW });
    settled(h, at(-10));
    expect(await nextWakeAt(h.env, NOW)).toBe(NOW.getTime() + 1000); // 막히지 않았으면 바로
    job(h, 'knowledge', 5, at(-5), at(300));
    expect((await blockedJobs(h.env, NOW)).get('knowledge')).toBe(new Date(at(300)).getTime());
    expect((await nextWakeAt(h.env, NOW)) - NOW.getTime()).toBeGreaterThan(60_000);
    h.db.raw.prepare(`UPDATE agenda_jobs SET attempt = 1, quarantined_until = NULL, due_at = ?`).run(at(2));
    expect(await nextWakeAt(h.env, NOW)).toBe(new Date(at(2)).getTime());
  });

  it('원인이 무엇이든 연달아 짧게 울리면 간격을 늘리고, 리마인더 시각은 지킨다', async () => {
    const h = await createHarness({ now: NOW });
    settled(h);
    const st = storage();
    // D1 쓰기가 모두 막힌 상태: 지난 일이 끝나지 않는다
    const real = h.env.DB;
    const ro = new Proxy(real, { get: (t, k) => (k === 'prepare' ? (sql: string) => { if (!/^\s*SELECT/i.test(sql)) throw new Error('D1 daily write limit'); return t.prepare(sql); } : Reflect.get(t, k)) }) as typeof real;
    setting(h, 'knowledge.state', { refreshAt: at(-10), lastSyncAt: null, feeds: {}, errors: {}, pendingAt: null });
    const agenda = new Agenda(st, { ...h.env, DB: ro }, h.deps);
    let ticks = 0;
    const end = NOW.getTime() + 60 * 60_000;
    while (h.clock.now.getTime() < end && ticks < 200) {
      await agenda.alarm();
      ticks++;
      h.clock.now = new Date(st.alarm);
    }
    expect(ticks).toBeLessThan(QUICK_WAKE_LIMIT + 20); // 예전: 한 시간에 수백~수천 번
    const due = new Date(h.clock.now.getTime() + 90_000);
    await createTask(h.db, h.clock.now, { title: '알림: 약', status: 'planned', risk: 'A1', tool: 'reminder', args: { message: '약' }, what: '알림', where: '나에게', reversible: '취소 가능', dueAt: due.toISOString() });
    await agenda.alarm();
    expect(st.alarm).toBe(due.getTime());
  });

  it('간격은 한도까지만 늘고, 정상적인 짧은 연속 실행은 늦추지 않는다', () => {
    expect(spinDelayMs(QUICK_WAKE_LIMIT)).toBe(0);
    expect(spinDelayMs(QUICK_WAKE_LIMIT + 1)).toBe(60_000);
    expect(spinDelayMs(1000)).toBe(SPIN_MAX_DELAY_MS);
  });
});

const MISS = '예정 실행 시간이 지났지만 새 실행 기록이 없습니다.';
const hq = (status: string, incidents: HqSnapshot['openIncidents'] = []): HqSnapshot => ({ available: true, reason: null, generatedAt: NOW.toISOString(), projects: [{ id: 2, name: '팩폭AI (Instagram)', status, href: '/projects/2' }], openIncidents: incidents, recentPublications: [], expiringTokens: [] });
const inc = (id: number, severity = 'medium') => ({ id, title: MISS, severity, since: NOW.toISOString(), projectId: 2, projectName: '팩폭AI (Instagram)' });

describe('HQ 장애 알림', () => {
  it('장애와 확인 필요는 알림 하나로, 프로젝트 이름과 함께. 치명이 아니면 묶음(P2)', async () => {
    const h = await createHarness({ now: NOW });
    const { changes } = detectHq(hqObservation(hq('NORMAL')), hq('ATTENTION', [inc(107)]), NOW);
    expect(changes.map((c) => c.title)).toEqual([`새 장애: 팩폭AI (Instagram) — ${MISS}`]);
    for (const c of changes) await recordChange(h.env.DB, NOW, c);
    await deliverPendingChanges(h.env, h.deps);
    expect(h.db.get(`SELECT cause_key, priority FROM alert_items`)).toMatchObject({ cause_key: 'hq:project:2', priority: 'P2' });
    expect(formatKakaoText(changes[0]!.title)).toContain('팩폭AI');
    const crit = detectHq(hqObservation(hq('NORMAL')), hq('FAILED', [inc(108, 'high')]), NOW).changes;
    expect(crit.every((c) => c.severity === 'critical')).toBe(true);
  });

  it('HQ 에서 끝난 장애는 알림이 닫히고 오늘 계획에서도 빠진다(예전 형식으로 남은 것도). 읽지 못하면 닫지 않는다', async () => {
    const h = await createHarness({ now: NOW });
    const add = (id: string, cause: string, src = '[]') => h.db.raw.prepare(`INSERT INTO alert_items (id, cause_key, kind, priority, title, source_refs, status, first_at, last_at) VALUES (?,?,'hq_incident','P1','t',?,'open',?,?)`).run(id, cause, src, NOW.toISOString(), NOW.toISOString());
    add('a', 'hq:incident:104');
    add('b', 'chg:hq:project:2:attention:2026-12-23T00');
    add('c', 'hq:incident:200');
    add('d', 'task:x:failed');
    add('e', 'svc:chiply', JSON.stringify([{ kind: 'workflow_failed', ref: 'x', title: 't', detail: null, at: '' }]));
    await recordChange(h.env.DB, NOW, { source: 'hq', category: 'automation', kind: 'incident', severity: 'critical', title: '새 장애: 옛것', ref: '104', fingerprint: 'hq:incident:104' });
    const open = () => (h.db.raw.prepare(`SELECT id FROM alert_items WHERE status = 'open' ORDER BY id`).all() as { id: string }[]).map((r) => r.id).join('');
    expect(await reconcileHq(h.env, NOW, { ...hq('NORMAL'), available: false })).toBe(0);
    expect(open()).toBe('abcde');
    expect(await reconcileHq(h.env, NOW, hq('NORMAL', [{ ...inc(200), projectId: null }]))).toBe(2);
    expect(open()).toBe('cde');
    expect(await listChanges(h.env.DB, { unackedOnly: true })).toHaveLength(0);
  });

  it('건강검진과 한 카드로 묶인 HQ 장애는 HQ 가 끝나면 건강검진 카드로 넘어가고, 닫을 때 이력을 남긴다', async () => {
    const h = await createHarness({ now: NOW });
    const src = (kind: string, ref: string, title: string) => ({ kind, ref, title, detail: null, at: '' });
    const add = (id: string, cause: string, refs: object[]) => h.db.raw.prepare(`INSERT INTO alert_items (id, cause_key, kind, priority, title, source_refs, status, first_at, last_at) VALUES (?,?,'hq_incident','P1','t',?,'open',?,?)`).run(id, cause, JSON.stringify(refs), NOW.toISOString(), NOW.toISOString());
    add('mix', 'svc:chiply', [src('hq_incident', '2', '새 장애'), src('health', 'missed', '칩리: 실행 없음')]);
    add('only', 'svc:fixedcost', [src('hq_incident', '2', '새 장애')]);
    expect(await reconcileHq(h.env, NOW, hq('NORMAL'))).toBe(1);
    expect(h.db.get(`SELECT kind, priority, title, status FROM alert_items WHERE id = 'mix'`)).toMatchObject({ kind: 'health', priority: 'P3', title: '칩리: 실행 없음', status: 'open' });
    expect(h.db.get(`SELECT actor, from_state, to_state FROM alert_history WHERE alert_id = 'only'`)).toMatchObject({ actor: 'system', from_state: 'open', to_state: 'resolved' });
  });

  it('목록이 꽉 찼으면 없는 장애를 해결로 보지 않는다', () => {
    const many = Array.from({ length: 10 }, (_, i) => inc(i + 1));
    expect(hqCleared('hq:incident:99', hq('NORMAL', many))).toBe(false);
    expect(hqCleared('hq:project:2', hq('NORMAL', [inc(1)]))).toBe(false);
  });
});
