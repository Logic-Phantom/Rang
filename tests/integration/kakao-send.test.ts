// 카카오로 실제 나가는 본문: 알림 정책 → notifyMe → 카카오 요청까지 한 번에 본다(가짜 카카오 서버)
import { describe, expect, it } from 'vitest';
import type { HqSnapshot } from '../../worker/src/connectors/hq';
import { deliverAlerts, nextAlertAt } from '../../worker/src/alerts/deliver';
import { raiseAlert } from '../../worker/src/alerts/store';
import { fireDueReminders } from '../../worker/src/agenda/Agenda';
import { createTask } from '../../worker/src/agent/repo';
import { putSetting } from '../../worker/src/lib/kv';
import { formatKakaoAlerts } from '../../worker/src/notify/kakaoText';
import { startMode } from '../../worker/src/personal/modes';
import { bytesToBase64, encryptSecret } from '../../worker/src/security/crypto';
import { detectBriefMissing, detectCheongyak, detectFixedcost, detectHq, detectLongRunning, detectMarket, detectSystem, hqObservation } from '../../worker/src/watch/detect';
import { deliverPendingChanges, listChanges, recordChange, type ChangeInput } from '../../worker/src/watch/store';
import { normalize } from '../../worker/src/connectors/morningbrief';
import { DEFAULT_NOTIFY_PREFS } from '../../shared/types';
import { setFeature } from '../../worker/src/lib/features';
import type { Env } from '../../worker/src/env';
import { runDueRoutines } from '../../worker/src/routines/engine';
import { executeRoutine } from '../../worker/src/routines/actions';
import { runLifeTick } from '../../worker/src/life/due';
import { putLifePrefs } from '../../worker/src/life/store';
import { expireModes } from '../../worker/src/personal/modes';
import { createHarness, json, mockFetch } from '../helpers/harness';

const NOW = new Date('2026-12-18T01:00:00Z'); // 금 10:00 KST
const MISS = '예정 실행 시간이 지났지만 새 실행 기록이 없습니다.';

async function setup(env: Partial<Env> = {}, brief?: string) {
  const mock = mockFetch((c) => (c.url.includes('/talk/memo/') ? json({ result_code: 0 }) : brief && c.url.includes('/contents/') ? new Response(brief) : json({}, 404)));
  const h = await createHarness({ now: NOW, fetch: mock.fn, env: { KAKAO_REST_API_KEY: 'test-key', ...env } });
  const far = new Date(NOW.getTime() + 30 * 86400_000).toISOString();
  await putSetting(h.env.DB, 'kakao.tokens', await encryptSecret({ current: h.env.RANG_ENCRYPTION_KEY }, JSON.stringify({ access: 'a', accessExp: far, refresh: 'r', refreshExp: far })), NOW);
  const sent = () => mock.calls.filter((c) => c.url.includes('/talk/memo/')).map((c) => (JSON.parse(new URLSearchParams(c.body).get('template_object')!) as { text: string }).text);
  return { h, sent };
}
const hq = (status: string, incidents: HqSnapshot['openIncidents'] = []): HqSnapshot => ({ available: true, reason: null, generatedAt: NOW.toISOString(), projects: [{ id: 2, name: '팩폭AI (Instagram)', status, href: null }], openIncidents: incidents, recentPublications: [], expiringTokens: [{ name: 'YOUTUBE_TOKEN', expiresAt: '2026-12-30T00:00:00Z' }] });

type H = Awaited<ReturnType<typeof setup>>['h'];
/** 감지 → 알림 후보 → 발송까지 한 번 */
async function push(h: H, changes: ChangeInput[]) {
  for (const c of changes) await recordChange(h.env.DB, h.clock.now, c);
  await deliverPendingChanges(h.env, h.deps);
  await deliverAlerts(h.env, h.deps);
}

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

  it('랭이 돌린 실행의 실패는 감지부터 카톡까지 무슨 일·할 일로 나간다. 앱 안 기록은 원문', async () => {
    const { h, sent } = await setup();
    await push(h, [{ source: 'workflow:chiply', category: 'workflow', kind: 'run_failed', severity: 'critical', title: '칩플리 자동화 실행 실패', ref: 'x1', fingerprint: 'workflow:x1:failed' }]);
    expect(sent()).toEqual(['🚨 랭 | 자동화 문제\n\n🔴 칩플리\n실행이 실패했어요\n\n👉 HQ에서 실패 원인 확인 후 다시 실행']);
    expect(h.db.get<{ body: string }>(`SELECT body FROM notifications`)!.body).toContain('칩플리 자동화 실행 실패');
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

describe('모닝브리핑·HQ 카톡으로 이미 온 내용은 다시 보내지 않는다(D-84)', () => {
  const digest = (headline: string, lines: string[], metrics: { label: string; value: number; unit: string }[] = []) => ({ date: '2026-12-18', headline, lines, metrics });
  const at = '2026-12-18T07:03:30+09:00';
  // 2026-12-29 아침에 실제로 두 번씩 온 종류: 결제 임박, 청약, 증시, 우산
  const FILE = {
    schema: 'rang-export.v1',
    generated_at: at,
    services: [
      { key: 'jarvis' as const, state: 'ok' as const, digest: digest('비, 우산 챙기세요', []), fetched_at: at },
      { key: 'fixedcost' as const, state: 'ok' as const, digest: digest('이번 달', []), report: { upcoming: [{ day: '2026-12-19', name: '관리비', amount: null, currency: 'KRW', kind: 'CARD_DUE' }] }, fetched_at: at },
      { key: 'chiply' as const, state: 'ok' as const, digest: digest('미국장 약세', [], [{ label: 'SOX', value: -4.57, unit: '%' }]), fetched_at: at },
      { key: 'cheongyak' as const, state: 'ok' as const, digest: digest('서울 1건', ['동작 보라매역 프리센트 접수중 ~12/19 마감 D-1']), fetched_at: at },
    ],
  };
  const brief = normalize(FILE, '2026-12-18');
  const fromBrief = () => [...detectFixedcost(null, brief, NOW, DEFAULT_NOTIFY_PREFS).changes, ...detectMarket(brief, DEFAULT_NOTIFY_PREFS), ...detectCheongyak(null, brief, NOW, DEFAULT_NOTIFY_PREFS).changes];
  const inc = (title: string, projectId: number | null = 2) => ({ id: 9, title, severity: 'high', since: NOW.toISOString(), projectId, projectName: projectId ? '팩폭AI (Instagram)' : null });
  const open = (h: H) => (h.db.raw.prepare(`SELECT title FROM alert_items WHERE status = 'open' ORDER BY title`).all() as { title: string }[]).map((r) => r.title);

  it('고정비·증시·청약은 앱 안에만 남고, 알람도 이것 때문에 다시 깨지 않는다', async () => {
    const { h, sent } = await setup();
    expect(fromBrief().map((c) => c.source).sort()).toEqual(['cheongyak', 'fixedcost', 'market']);
    await push(h, fromBrief());
    expect(sent()).toEqual([]);
    expect(open(h)).toHaveLength(3);
    expect(await nextAlertAt(h.env, NOW)).toBe(Infinity);
    expect((await listChanges(h.env.DB)).map((c) => [c.notifyState, c.via])).toEqual(Array(3).fill(['skipped', 'brief']));
    // 랭만 아는 소식은 그것만 간다
    await push(h, detectSystem({ kakao: { connected: true, refreshExp: null, lastError: null }, calendar: { connected: false, needsReauth: true, lastError: null } }, NOW));
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toContain('Google 캘린더');
    expect(sent()[0]).not.toMatch(/관리비|SOX|보라매/);
  });

  it('HQ 장애·상태·토큰은 앱 안에만. HQ 가 스스로 알릴 수 없는 것(HQ 카카오 끊김, HQ 읽기 실패)은 보낸다', async () => {
    const { h, sent } = await setup();
    await push(h, detectHq(hqObservation(hq('NORMAL')), hq('FAILED', [inc('최근 실행 실패(daily): GitHub Actions failure')]), NOW).changes);
    expect(sent()).toEqual([]);
    expect(open(h)).toEqual(['토큰 만료 임박: YOUTUBE_TOKEN', '팩폭AI (Instagram) 자동화 실패 전환']);
    await push(h, detectHq(hqObservation(hq('FAILED')), { ...hq('FAILED', [{ ...inc('카카오 재연결 필요 — 08:00 정기 보고서를 보낼 수 없습니다', null), id: 10 }]), expiringTokens: [] }, NOW).changes);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toContain('HQ 카카오톡');
    h.clock.now = new Date(NOW.getTime() + 4 * 3600_000);
    await push(h, detectHq(null, { ...hq('NORMAL'), available: false, reason: 'x' }, h.clock.now).changes);
    expect(sent()).toHaveLength(2);
    expect(sent()[1]).toContain('지금 상태를 읽지 못해요');
  });

  it('자료 누락: 오늘 모닝브리핑이 "아직 안 옴"으로 알렸으면 두고, 브리핑 자체가 안 왔으면 보낸다', async () => {
    const late = (generated_at: string) => detectBriefMissing(normalize({ ...FILE, generated_at, services: FILE.services.map((s) => ({ ...s, digest: null })) }, '2026-12-18'), NOW);
    const a = await setup();
    await push(a.h, late(at));
    expect(a.sent()).toEqual([]);
    expect(open(a.h)).toHaveLength(4);
    const b = await setup();
    await push(b.h, late('2026-12-17T07:03:30+09:00'));
    expect(b.sent()).toHaveLength(1);
    expect(b.sent()[0]).toContain('오늘 데이터가 아직 안 왔어요');
  });

  it('랭이 이미 보낸 실행 실패에 HQ 소식이 붙어도 다시 보내지 않고, 순서가 반대여도 한 번은 보낸다', async () => {
    const wf: ChangeInput = { source: 'workflow:chiply', category: 'workflow', kind: 'run_failed', severity: 'normal', title: '칩플리 자동화 실행 실패', ref: 'x1', fingerprint: 'workflow:x1:failed' };
    const fromHq: ChangeInput = { source: 'hq', category: 'automation', kind: 'ok_to_failed', severity: 'critical', title: '칩플리 자동화 실패 전환', ref: '7', fingerprint: 'hq:project:7:failed' };
    for (const order of [[wf, fromHq], [fromHq, wf]]) {
      const { h, sent } = await setup();
      for (const c of order) await push(h, [c]);
      expect(open(h)).toEqual(['칩플리 장애']);
      expect(sent()).toHaveLength(1);
    }
  });

  it('사용자가 "30분 뒤 다시"를 누른 것은 보낸다', async () => {
    const { h, sent } = await setup();
    await push(h, fromBrief().filter((c) => c.source === 'cheongyak'));
    h.db.raw.prepare(`UPDATE alert_items SET status = 'snoozed', snooze_until = ?`).run(new Date(NOW.getTime() + 30 * 60_000).toISOString());
    h.clock.now = new Date(NOW.getTime() + 31 * 60_000);
    await deliverAlerts(h.env, h.deps);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toContain('보라매역');
  });

  it('앱 안에만 남은 알림이 많이 쌓여도 다른 알림이 밀리지 않는다', async () => {
    const { h, sent } = await setup();
    for (let i = 0; i < 60; i++) await raiseAlert(h.env, new Date(NOW.getTime() - 3600_000), { kind: 'cheongyak', causeKey: `c${i}`, title: `청약 신규: ${i}`, via: 'brief' });
    await raiseAlert(h.env, NOW, { kind: 'change', causeKey: 'mine', title: '보유 종목 변동 -5.0%' });
    await deliverAlerts(h.env, h.deps);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toContain('보유 종목 변동');
  });

  it('모드가 끝날 때의 요약과 예전 발송 경로(통합 알림 끔)도 같은 규칙', async () => {
    const a = await setup();
    await startMode(a.h.env, a.h.deps, 'focus', new Date(NOW.getTime() + 3600_000));
    await push(a.h, fromBrief());
    a.h.clock.now = new Date(NOW.getTime() + 2 * 3600_000);
    await expireModes(a.h.env, a.h.deps);
    expect(a.sent()).toEqual([]);
    const b = await setup();
    await setFeature(b.h.env.DB, NOW, 'alerts', false);
    await push(b.h, fromBrief());
    expect(b.sent()).toEqual([]);
  });

  describe('"오늘 할 일 정리" 루틴', () => {
    async function morning(reminder: boolean) {
      const key = bytesToBase64(crypto.getRandomValues(new Uint8Array(32)));
      const HQ = { fetch: async () => json({ ok: true, data: { ...hq('FAILED', [inc('최근 실행 실패')]) } }) } as unknown as Env['HQ'];
      const s = await setup({ RANG_READ_TOKEN: 't', RANG_SHARE_KEY: key, HQ, RANG_LINK_SECRET: 's' }, await encryptSecret({ current: key }, JSON.stringify(FILE), 'rang-export'));
      for (const c of fromBrief()) await recordChange(s.h.env.DB, NOW, c);
      if (reminder) await createTask(s.h.env.DB, NOW, { title: '알림: 치과 예약 전화', status: 'planned', risk: 'A1', tool: 'reminder', args: { message: '치과 예약 전화' }, what: '', where: '', reversible: '', dueAt: new Date(NOW.getTime() + 3600_000).toISOString() });
      s.h.db.raw.prepare(`INSERT INTO routines (id, title, kind, action, message, schedule_json, timezone, paused, next_run_at, skip_next, created_at, updated_at) VALUES ('r1','오늘 할 일 정리','task','daily_plan',NULL,'{"type":"daily","time":"10:00"}','Asia/Seoul',0,?,0,?,?)`).run(NOW.toISOString(), NOW.toISOString(), NOW.toISOString());
      const rep = await runDueRoutines(s.h.env, s.h.deps, executeRoutine);
      return { ...s, rep, run: s.h.db.get<{ status: string; result_text: string }>(`SELECT status, result_text FROM routine_runs`)! };
    }
    const DUP = /관리비|우산|보라매|SOX|팩폭AI/;

    it('겹치는 것뿐이면 보내지 않고, 실행 기록에는 전체 계획과 이유를 남긴다', async () => {
      const { sent, rep, run, h } = await morning(false);
      expect(rep).toMatchObject({ ran: 1, failed: 0 });
      expect(sent()).toEqual([]);
      expect(h.db.count('notifications')).toBe(0);
      expect(run.status).toBe('done');
      expect(run.result_text).toMatch(/^\(모닝브리핑·HQ 카톡에 없는 새 내용이 없어 보내지 않음\)/);
      for (const w of ['관리비', '우산', '보라매', '팩폭AI']) expect(run.result_text).toContain(w);
    });

    it('랭만 아는 일이 있으면 그것만 보낸다', async () => {
      const { sent, run } = await morning(true);
      expect(sent()).toEqual(['📋 랭 | 오늘 할 일 정리\n\n⏰ 11:00 치과 예약 전화']);
      expect(sent()[0]).not.toMatch(DUP);
      expect(run.result_text).toMatch(DUP);
    });
  });
});
