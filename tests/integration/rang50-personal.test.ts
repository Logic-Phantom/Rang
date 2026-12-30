// R50-04 개인화와 모드
import { describe, expect, it } from 'vitest';
import { answerText, createHarness } from '../helpers/harness';
import { raiseAlert } from '../../worker/src/alerts/store';
import { deliverAlerts } from '../../worker/src/alerts/deliver';
import { expireModes, parseModeKo, policyOf } from '../../worker/src/personal/modes';
import { runAgent } from '../../worker/src/agent/loop';
import type { ModeStateDto, ObservationDto } from '../../shared/personal';
import { DEFAULT_SETTINGS } from '../../shared/types';

const NOW = new Date('2026-12-14T01:00:00Z'); // 월 10:00 KST
const data = async <T>(r: Response | Promise<Response>) => ((await (await r).json()) as { data: T }).data;
type H = Awaited<ReturnType<typeof createHarness>>;
const notes = (h: H) => (h.db.raw.prepare(`SELECT body FROM notifications ORDER BY created_at`).all() as { body: string }[]).map((x) => x.body);
async function setup(env: Record<string, string> = {}) {
  const h = await createHarness({ now: NOW, env: { APP_MODE: 'demo', ...env } });
  await h.login();
  return h;
}
const later = (h: H, min: number) => (h.clock.now = new Date(h.clock.now.getTime() + min * 60_000));

describe('R50-04 모드', () => {
  it('말 해석: 기간·끝 시각·끄기·상태, 일정 말과 섞이지 않음', () => {
    const p = parseModeKo('두 시간만 집중할게', NOW);
    expect(p).toEqual({ op: 'start', mode: 'focus', until: '2026-12-14T03:00:00.000Z' });
    expect(parseModeKo('오후 3시까지 회의 들어가', NOW)).toMatchObject({ op: 'start', mode: 'meeting', until: '2026-12-14T06:00:00.000Z' });
    expect(parseModeKo('30분 집중 모드', NOW)).toMatchObject({ until: '2026-12-14T01:30:00.000Z' });
    expect(parseModeKo('회의 끝났어', NOW)).toEqual({ op: 'end', mode: 'meeting' });
    expect(parseModeKo('일반 모드로', NOW)).toEqual({ op: 'end', mode: null });
    expect(parseModeKo('지금 무슨 모드야?', NOW)).toEqual({ op: 'status' });
    expect(parseModeKo('내일 오후 3시에 회의 일정 잡아줘', NOW)).toBeNull();
    expect(parseModeKo('회의록 요약해줘', NOW)).toBeNull();
  });

  it('조합은 가장 제한적인 정책: 업무+프라이버시+절약', () => {
    const at = NOW.toISOString();
    const p = policyOf([
      { mode: 'work', since: at, until: null },
      { mode: 'privacy', since: at, until: null },
      { mode: 'saving', since: at, until: null },
    ]);
    expect(p).toEqual({ holdAlerts: 'p2', tts: false, ai: false, background: false, maskNotify: true, maskScreens: true });
    expect(policyOf([{ mode: 'work', since: at, until: null }, { mode: 'meeting', since: at, until: null }]).holdAlerts).toBe('non_urgent');
  });

  it('E06: 집중 모드 중 보류 → 해결된 것·지난 마감은 빼고 유효한 알림만 요약, 새로고침 뒤에도 유지', async () => {
    const h = await setup();
    expect(answerText(await h.chat('두 시간만 집중할게'))).toContain('오후 12시에 끝나요');
    // 새로고침(다시 읽기)
    const st = await data<ModeStateDto>(h.request('GET', '/api/modes'));
    expect(st.active).toEqual([{ mode: 'focus', since: NOW.toISOString(), until: '2026-12-14T03:00:00.000Z' }]);
    later(h, 5);
    await raiseAlert(h.env, h.clock.now, { kind: 'automation_failed', causeKey: 'wf:chiply', title: '칩플리 실패' });
    await raiseAlert(h.env, h.clock.now, { kind: 'life_due', causeKey: 'life:a', title: '반품 마감', dueAt: new Date(NOW.getTime() + 60 * 60_000).toISOString() });
    await raiseAlert(h.env, h.clock.now, { kind: 'life_due', causeKey: 'life:b', title: '공과금 납부', dueAt: new Date(NOW.getTime() + 2 * 86400_000).toISOString() });
    await raiseAlert(h.env, h.clock.now, { kind: 'system', causeKey: 'sys:down', title: '서비스 중단', priority: 'P0' });
    await deliverAlerts(h.env, h.deps);
    expect(notes(h)).toEqual([expect.stringContaining('서비스 중단')]); // P0 만 바로
    // 모드 중 칩플리가 다시 성공 → 해결
    h.db.raw.prepare(`INSERT INTO change_events (id, source, category, kind, severity, title, fingerprint, detected_at) VALUES ('c1','workflow:chiply','workflow','run_completed','info','ok','fp1',?)`).run(new Date(h.clock.now.getTime() + 60_000).toISOString());
    h.clock.now = new Date('2026-12-14T03:00:30Z');
    expect(await expireModes(h.env, h.deps)).toBe(1);
    const n = notes(h);
    expect(n).toHaveLength(2);
    expect(n[1]).toContain('아직 유효한 알림 1개');
    expect(n[1]).toContain('공과금 납부');
    expect(n[1]).not.toContain('반품');
    expect(n[1]).not.toContain('칩플리');
    // 요약에 담은 것은 다시 보내지 않음
    await deliverAlerts(h.env, h.deps);
    expect(notes(h)).toHaveLength(2);
    expect((await data<ModeStateDto>(h.request('GET', '/api/modes'))).active).toEqual([]);
    expect((await data<ModeStateDto>(h.request('GET', '/api/modes'))).lastSummary?.closed).toBe(2);
  });

  it('프라이버시는 알림 내용을 가리고, 절약은 AI 를 부르지 않음, 회의는 음성 끔. 모드는 승인을 대신하지 않음', async () => {
    const h = await setup();
    await h.request('POST', '/api/modes', { mode: 'privacy' });
    await raiseAlert(h.env, h.clock.now, { kind: 'system', causeKey: 'sys:x', title: '카드 결제 실패 내역', priority: 'P0' });
    await deliverAlerts(h.env, h.deps);
    expect(notes(h)[0]).toBe('새 알림이 있어요(프라이버시 모드 — 랭에서 확인)');
    await h.request('DELETE', '/api/modes/privacy');
    expect((await h.chat('안녕')).at(-1)).not.toHaveProperty('mute');

    const st = await data<{ state: ModeStateDto }>(h.request('POST', '/api/modes', { mode: 'meeting', minutes: 60 }));
    expect(st.state.policy.tts).toBe(false);
    // 모드를 모르는 위젯 앱에는 답 끝에 읽지 말라고 알린다(D-87)
    expect((await h.chat('안녕')).at(-1)).toMatchObject({ type: 'done', mute: true });
    await h.request('POST', '/api/modes', { mode: 'saving' });
    let aiCalls = 0;
    const env = { ...h.env, AI: { run: async () => (aiCalls++, { response: '...' }) } } as never;
    const ev = [];
    for await (const e of runAgent(env, h.deps, { text: '이번 주말에 뭐 하면 좋을까 고민돼', settings: DEFAULT_SETTINGS, voice: false })) ev.push(e);
    expect(aiCalls).toBe(0);
    expect(JSON.stringify(ev)).toContain('절약 모드');
    // 활동 모드 교체: 회의 → 집중이면 회의는 끝나고 요약
    const r = await data<{ state: ModeStateDto; ended: unknown[] }>(h.request('POST', '/api/modes', { mode: 'focus', minutes: 30 }));
    expect(r.state.active.map((a) => a.mode).sort()).toEqual(['focus', 'saving']);
    expect(r.ended).toHaveLength(1);
    // 잘못된 끝 시각
    expect((await h.request('POST', '/api/modes', { mode: 'focus', until: '2026-12-13T00:00:00Z' })).status).toBe(409);
    // 롤백: 기능을 끄면 모드가 정책에 영향 없음
    await h.request('PUT', '/api/features/personal', { on: false });
    expect((await data<ModeStateDto>(h.request('GET', '/api/modes'))).policy.ai).toBe(true);
  });
});

describe('R50-04 행동 관찰', () => {
  it('기본 꺼짐 → 켜면 평일 3일 반복에 제안, 확인해야 기억, 주말·민감 요청은 세지 않음, 거절·삭제·초기화', async () => {
    const h = await setup();
    await h.chat('오늘 일정 알려줘');
    expect(h.db.count('observations')).toBe(0);
    await h.request('PUT', '/api/observations/prefs', { on: true });
    const mem0 = h.db.count('memories');
    for (const d of ['2026-12-14', '2026-12-15', '2026-12-16']) {
      h.clock.now = new Date(`${d}T00:10:00Z`); // 09:10 KST
      await h.chat('오늘 일정 알려줘');
      await h.chat('삼성전자 얼마야');
    }
    h.clock.now = new Date('2026-12-19T00:10:00Z'); // 토요일
    await h.chat('오늘 일정 알려줘');
    const list = await data<{ items: ObservationDto[] }>(h.request('GET', '/api/observations'));
    expect(list.items).toHaveLength(1);
    const o = list.items[0]!;
    expect(o).toMatchObject({ status: 'proposed', count: 3, days: ['2026-12-14', '2026-12-15', '2026-12-16'], label: '평일 오전 9시쯤 일정 확인' });
    expect(o.criterion).toContain('3일');
    expect(h.db.count('memories')).toBe(mem0); // 확인 전에는 기억에 넣지 않음
    const c = await data<ObservationDto>(h.request('POST', `/api/observations/${o.id}/confirm`, { label: '평일 아침 9시쯤 일정을 확인함' }));
    expect(c.status).toBe('confirmed');
    expect(h.db.count('memories', "text LIKE '평일 아침 9시쯤 일정을 확인함%' AND source = 'user_confirmed'")).toBe(1);
    expect((await h.request('POST', '/api/observations/nope/reject')).status).toBe(404);
    expect((await data<{ deleted: number }>(h.request('POST', '/api/observations/reset'))).deleted).toBe(1);
    await h.request('PUT', '/api/observations/prefs', { on: false });
    await h.chat('오늘 일정 알려줘');
    expect(h.db.count('observations')).toBe(0);
  });
});
