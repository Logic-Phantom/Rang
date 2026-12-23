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
