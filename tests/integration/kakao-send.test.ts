// 카카오로 실제 나가는 본문: 알림 정책 → notifyMe → 카카오 요청까지 한 번에 본다(가짜 카카오 서버)
import { describe, expect, it } from 'vitest';
import type { HqSnapshot } from '../../worker/src/connectors/hq';
import { deliverAlerts } from '../../worker/src/alerts/deliver';
import { raiseAlert } from '../../worker/src/alerts/store';
import { fireDueReminders } from '../../worker/src/agenda/Agenda';
import { createTask } from '../../worker/src/agent/repo';
import { putSetting } from '../../worker/src/lib/kv';
import { formatKakaoAlerts } from '../../worker/src/notify/kakaoText';
import { startMode } from '../../worker/src/personal/modes';
import { encryptSecret } from '../../worker/src/security/crypto';
import { detectHq, detectLongRunning, detectSystem, hqObservation } from '../../worker/src/watch/detect';
import { deliverPendingChanges, recordChange } from '../../worker/src/watch/store';
import { runDueRoutines } from '../../worker/src/routines/engine';
import { executeRoutine } from '../../worker/src/routines/actions';
import { runLifeTick } from '../../worker/src/life/due';
import { putLifePrefs } from '../../worker/src/life/store';
import { expireModes } from '../../worker/src/personal/modes';
import { createHarness, json, mockFetch } from '../helpers/harness';

const NOW = new Date('2026-12-18T01:00:00Z'); // 금 10:00 KST
const MISS = '예정 실행 시간이 지났지만 새 실행 기록이 없습니다.';

async function setup() {
  const mock = mockFetch((c) => (c.url.includes('/talk/memo/') ? json({ result_code: 0 }) : json({}, 404)));
  const h = await createHarness({ now: NOW, fetch: mock.fn, env: { KAKAO_REST_API_KEY: 'test-key' } });
  const far = new Date(NOW.getTime() + 30 * 86400_000).toISOString();
  await putSetting(h.env.DB, 'kakao.tokens', await encryptSecret({ current: h.env.RANG_ENCRYPTION_KEY }, JSON.stringify({ access: 'a', accessExp: far, refresh: 'r', refreshExp: far })), NOW);
  const sent = () => mock.calls.filter((c) => c.url.includes('/talk/memo/')).map((c) => (JSON.parse(new URLSearchParams(c.body).get('template_object')!) as { text: string }).text);
  return { h, sent };
}
const hq = (status: string, incidents: HqSnapshot['openIncidents'] = []): HqSnapshot => ({ available: true, reason: null, generatedAt: NOW.toISOString(), projects: [{ id: 2, name: '팩폭AI (Instagram)', status, href: null }], openIncidents: incidents, recentPublications: [], expiringTokens: [{ name: 'YOUTUBE_TOKEN', expiresAt: '2026-12-30T00:00:00Z' }] });

describe('카톡으로 나가는 본문', () => {
  it('묶음 알림은 네 건이 넘어도 잘리지 않고 줄마다 하나씩', async () => {
    const { h, sent } = await setup();
    const add = (kind: string, title: string) => raiseAlert(h.env, NOW, { kind, causeKey: title, title });
    await add('hq_incident', `새 장애: 팩폭AI (Instagram) — ${MISS}`);
    await h.db.raw.prepare(`UPDATE alert_items SET priority = 'P2'`).run();
    await add('fixedcost', '결제 임박: 넷플릭스 (12/19)');
    await add('market', 'SOX +5.99%');
    await add('market', '나스닥 -3.10%');
    expect((await deliverAlerts(h.env, h.deps)).bundled).toBe(4);
    expect(sent()).toEqual(['🔔 랭 | 알림 4건\n\n🟡 팩폭AI (Instagram)\n   └ 예정된 시간에 실행되지 않았어요\n🟡 12/19 넷플릭스 결제 예정\n📈 SOX +5.99%\n📉 나스닥 -3.10%\n\n👉 HQ에서 실행 기록 확인, 없으면 다시 실행']);
  });

  it('HQ 장애 한 건은 감지부터 카톡까지 무슨 일·할 일로 나간다. 앱 안 기록은 원문', async () => {
    const { h, sent } = await setup();
    const inc = { id: 9, title: '최근 실행 실패(daily): GitHub Actions failure', severity: 'high', since: NOW.toISOString(), projectId: 2, projectName: '팩폭AI (Instagram)' };
    for (const c of detectHq(hqObservation(hq('FAILED')), hq('FAILED', [inc]), NOW).changes.filter((x) => x.kind === 'incident')) await recordChange(h.env.DB, NOW, c);
    await deliverPendingChanges(h.env, h.deps);
    await deliverAlerts(h.env, h.deps);
    expect(sent()).toEqual(['🚨 랭 | 자동화 문제\n\n🔴 팩폭AI (Instagram)\n마지막 실행이 실패했어요\n\n👉 HQ에서 실패 원인 확인 후 다시 실행']);
    expect(h.db.get<{ body: string }>(`SELECT body FROM notifications`)!.body).toContain('새 장애: 팩폭AI');
  });

  it('프라이버시 모드에서는 목록으로 보내는 카톡도 내용을 가린다', async () => {
    const { h, sent } = await setup();
    await startMode(h.env, h.deps, 'privacy', null);
    await raiseAlert(h.env, NOW, { kind: 'workflow_failed', causeKey: 'x', title: '칩플리 자동화 실행 실패' });
    await deliverAlerts(h.env, h.deps);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toContain('프라이버시 모드');
    expect(sent()[0]).not.toContain('칩플리');
  });

  it('리마인더는 적은 말 그대로', async () => {
    const { h, sent } = await setup();
    await createTask(h.env.DB, NOW, { title: '알림: 우산', status: 'planned', risk: 'A1', tool: 'reminder', args: { message: '우산 챙기기' }, what: '', where: '', reversible: '', dueAt: NOW.toISOString() });
    await fireDueReminders(h.env, h.deps);
    expect(sent()).toEqual(['⏰ 랭 | 리마인더\n\n우산 챙기기']);
  });

  describe('설정 "카카오 알림에 상세 내용 넣기"', () => {
    // 이름·금액이 든 생활 장부 두 건(내일 결제)과 가격 알림 한 건
    const SECRET = /넷플릭스|정수기|17,000|무선 이어폰|89,000/;
    async function withLife(detail: boolean) {
      const s = await setup();
      await s.h.login();
      if (detail) await putLifePrefs(s.h.env, NOW, { kakaoDetail: true });
      for (const [name, amountMinor] of [['넷플릭스', 17000], ['정수기', 30000]] as const) {
        const r = await s.h.request('POST', '/api/life/records', { kind: 'subscription', name, amountMinor, currency: 'KRW', cycle: 'monthly', dates: { nextPaymentDate: '2026-12-19' } });
        expect(r.status, await r.clone().text()).toBeLessThan(300);
      }
      return s;
    }
    const price = (h: Awaited<ReturnType<typeof setup>>['h'], priority?: 'P1') => raiseAlert(h.env, NOW, { kind: 'price', causeKey: 'price:1', title: '목표 가격 도달: 무선 이어폰 89,000원', priority });

    it('꺼짐(기본): 생활 점검·묶음 알림은 분류와 건수만. 앱 안 알림에는 이름이 그대로', async () => {
      const { h, sent } = await withLife(false);
      await price(h);
      await runLifeTick(h.env, h.deps);
      expect(sent()).toEqual(['📌 랭 | 챙길 일 2건\n\n🟡 생활 마감 2건 — 랭에서 확인', '💰 랭 | 가격 알림\n\n💰 가격 알림 1건 — 랭에서 확인']);
      for (const t of sent()) expect(t).not.toMatch(SECRET);
      expect(JSON.stringify(h.db.raw.prepare(`SELECT title FROM alert_items`).all())).toContain('넷플릭스');
    });

    it('켜짐: 이름과 금액까지 보낸다', async () => {
      const { h, sent } = await withLife(true);
      await price(h);
      await runLifeTick(h.env, h.deps);
      expect(sent().join('\n')).toMatch(/내일 넷플릭스 .*17,000/);
      expect(sent().join('\n')).toContain('무선 이어폰 89,000원');
    });

    it('꺼짐: 묶음에 섞이면 건수를 합쳐 한 줄로', async () => {
      const { h, sent } = await setup();
      for (const name of ['넷플릭스', '정수기']) await raiseAlert(h.env, NOW, { kind: 'life_due', causeKey: name, title: `내일 ${name} 결제`, priority: 'P2' });
      await raiseAlert(h.env, NOW, { kind: 'market', causeKey: 'm', title: 'SOX +5.99%' });
      await deliverAlerts(h.env, h.deps);
      expect(sent()).toEqual(['🔔 랭 | 알림 3건\n\n🟡 생활 마감 2건 — 랭에서 확인\n📈 SOX +5.99%']);
    });

    it('꺼짐: 모드가 끝날 때의 요약도 가린다', async () => {
      const { h, sent } = await setup();
      await startMode(h.env, h.deps, 'focus', new Date(NOW.getTime() + 3600_000));
      await raiseAlert(h.env, NOW, { kind: 'life_due', causeKey: 'a', title: '내일 넷플릭스 결제 17,000원', dueAt: new Date(NOW.getTime() + 86400_000).toISOString() });
      await raiseAlert(h.env, NOW, { kind: 'workflow_failed', causeKey: 'b', title: '칩플리 자동화 실행 실패' });
      h.clock.now = new Date(NOW.getTime() + 2 * 3600_000);
      expect(await expireModes(h.env, h.deps)).toBe(1);
      expect(sent()).toEqual(['🔔 랭 | 집중 모드 끝 · 그동안 온 알림 2건\n\n🔴 칩플리\n   └ 실행이 실패했어요\n🟡 생활 마감 1건 — 랭에서 확인\n\n👉 HQ에서 실패 원인 확인 후 다시 실행']);
    });

    it('"오늘 할 일" 루틴도 설정을 따르고, 앱 안 실행 기록은 그대로', async () => {
      for (const detail of [false, true]) {
        const { h, sent } = await withLife(detail);
        h.db.raw.prepare(`INSERT INTO routines (id, title, kind, action, message, schedule_json, timezone, paused, next_run_at, skip_next, created_at, updated_at) VALUES ('r1','오늘 할 일','task','daily_plan',NULL,'{"type":"daily","time":"10:00"}','Asia/Seoul',0,?,0,?,?)`).run(NOW.toISOString(), NOW.toISOString(), NOW.toISOString());
        await runDueRoutines(h.env, h.deps, executeRoutine);
        expect(sent()).toHaveLength(1);
        expect(sent()[0]).toMatch(/^📋 랭 \| 오늘 할 일/);
        if (detail) expect(sent()[0]).toContain('내일 넷플릭스');
        else {
          expect(sent()[0]).not.toMatch(SECRET);
          expect(sent()[0]).toContain('🟡 생활 마감 2건 — 랭에서 확인');
        }
        expect(h.db.get<{ t: string }>(`SELECT result_text AS t FROM routine_runs`)!.t).toContain('넷플릭스');
      }
    });
  });

  it('감지기가 만드는 제목은 모두 풀어 쓸 수 있다(문구가 바뀌면 여기서 걸린다)', () => {
    const at = NOW.toISOString();
    const changes = [
      ...detectHq(hqObservation(hq('NORMAL')), hq('FAILED'), NOW).changes,
      ...detectHq(hqObservation(hq('FAILED')), hq('NORMAL'), NOW).changes,
      ...detectHq(hqObservation(hq('NORMAL')), hq('ATTENTION'), NOW).changes,
      ...detectHq(null, { ...hq('NORMAL'), available: false, reason: 'x' }, NOW).changes,
      ...detectSystem({ kakao: { connected: true, refreshExp: at, lastError: { at, status: 500 } }, calendar: { connected: false, needsReauth: true, lastError: null } }, NOW),
      ...detectLongRunning([{ id: 'e', name: '칩플리', status: 'in_progress', startedAt: new Date(NOW.getTime() - 3600_000).toISOString(), href: null }], NOW),
    ];
    expect(changes.length).toBeGreaterThanOrEqual(8);
    for (const c of changes) expect(formatKakaoAlerts([c]), c.title).not.toMatch(/^🔔/);
  });
});
