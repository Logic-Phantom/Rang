// D-67 개인 운영 레이어: 인박스 상태·이력·중복, 건강검진 연결, 결정·약속, 접근 제한, 외부 발송 0.
import { describe, expect, it } from 'vitest';
import type { HealthView, InboxItemView, InboxView, RecordHistoryView, RecordView } from '../../shared/ops';
import { deliverAlerts, nextAlertAt } from '../../worker/src/alerts/deliver';
import { raiseAlert, resolveCause } from '../../worker/src/alerts/store';
import { runAgendaTick } from '../../worker/src/agenda/Agenda';
import { runHealthCheck } from '../../worker/src/ops/health';
import { scanRecords } from '../../worker/src/ops/records';
import { all, first, run } from '../../worker/src/lib/db';
import { createHarness, json, mockFetch } from '../helpers/harness';

type H = Awaited<ReturnType<typeof createHarness>>;
const data = async <T>(res: Response | Promise<Response>) => {
  const r = await res;
  const b = (await r.json()) as { data: T; error?: { message: string } };
  expect(b.error?.message ?? 'ok').toBe('ok');
  return b.data;
};
const inbox = (h: H, tab = 'action') => data<InboxView>(h.request('GET', `/api/ops/inbox?tab=${tab}`));
const act = (h: H, id: string, body: object) => h.request('POST', `/api/ops/inbox/${id}`, body);
const save = (h: H, body: object) => h.request('POST', '/api/ops/records', { confirmed: true, ...body });
const setup = async (o: Parameters<typeof createHarness>[0] = {}) => {
  const h = await createHarness({ now: new Date('2026-12-23T03:00:00Z'), ...o }); // KST 12:00
  await h.login();
  return h;
};
const fail = (h: H, n = 1) => raiseAlert(h.env, h.clock.now, { kind: 'workflow_failed', causeKey: 'svc:chiply', title: `칩플리 실패 ${n}`, ref: `ex${n}` });

describe('인박스', () => {
  it('로그인하지 않으면 볼 수 없고, CSRF 가 없으면 바꿀 수 없다', async () => {
    const h = await createHarness();
    for (const p of ['inbox', 'health', 'records']) expect((await h.request('GET', `/api/ops/${p}`)).status).toBe(401);
    await h.login();
    const { id } = await fail(h);
    h.setCsrf('wrong');
    expect((await act(h, id, { action: 'complete' })).status).toBe(403);
    expect((await first<{ status: string }>(h.db, `SELECT status FROM alert_items`))!.status).toBe('open');
  });

  it('비어 있을 때와 연결 상태를 그대로 알린다', async () => {
    const v = await inbox(await setup());
    expect(v.items).toEqual([]);
    expect(v.counts).toEqual({ unread: 0, action: 0, snoozed: 0, done: 0 });
    expect(v.sources.find((s) => s.key === 'hq')!.state).toBe('unlinked');
    expect(v.sources.find((s) => s.key === 'run_summary')!.state).toBe('unlinked');
  });

  it('원천이 끊기면 끊김으로 보인다', async () => {
    const h = await setup({ env: { RANG_READ_TOKEN: 't' } });
    await raiseAlert(h.env, h.clock.now, { kind: 'integration_error', causeKey: 'brief:unavailable', title: '아침 브리핑 연동 오류', detail: 'HTTP 500' });
    expect((await inbox(h)).sources.find((s) => s.key === 'brief')).toMatchObject({ state: 'broken', detail: 'HTTP 500' });
  });

  it('같은 사건은 한 카드, 읽음과 처리 상태는 따로, 이력이 남는다', async () => {
    const h = await setup();
    const { id } = await fail(h);
    await fail(h);
    let v = await inbox(h, 'unread');
    expect(v.items).toHaveLength(1);
    expect(v.items[0]).toMatchObject({ state: 'new', unread: true, occurrences: 2 });
    expect(await data<InboxItemView>(act(h, id, { action: 'read' }))).toMatchObject({ state: 'new', unread: false });
    // 새 근거가 오면 다시 안 읽음
    await fail(h, 2);
    expect((await inbox(h, 'unread')).items).toHaveLength(1);
    expect((await data<InboxItemView>(act(h, id, { action: 'start' }))).state).toBe('in_progress');
    const until = new Date(h.clock.now.getTime() + 3600_000).toISOString();
    expect(await data<InboxItemView>(act(h, id, { action: 'snooze', until }))).toMatchObject({ state: 'snoozed', snoozeUntil: until });
    expect((await inbox(h, 'snoozed')).items).toHaveLength(1);
    expect((await data<InboxItemView>(act(h, id, { action: 'complete' }))).state).toBe('completed');
    expect((await act(h, id, { action: 'start' })).status).toBe(409);
    expect((await data<InboxItemView>(act(h, id, { action: 'reopen' }))).state).toBe('new');
    expect((await data<InboxItemView>(act(h, id, { action: 'dismiss' }))).state).toBe('dismissed');
    v = await inbox(h, 'done');
    expect(v.items[0]!.history.map((x) => `${x.actor}:${x.from}>${x.to}`)).toEqual(['user:new>in_progress', 'user:in_progress>snoozed', 'user:snoozed>completed', 'user:completed>new', 'user:new>dismissed']);
  });

  it('보류한 카드는 정한 시각에 다시 열리고, 잘못된 시각은 거절한다', async () => {
    const h = await setup();
    const { id } = await fail(h);
    for (const until of [undefined, '2026-12-22T00:00:00.000Z', '2030-01-01T00:00:00.000Z']) expect((await act(h, id, { action: 'snooze', until })).status).toBe(409);
    await act(h, id, { action: 'snooze', until: '2026-12-23T04:00:00.000Z' });
    h.clock.now = new Date('2026-12-23T03:59:00Z');
    await deliverAlerts(h.env, h.deps);
    expect((await inbox(h, 'snoozed')).items).toHaveLength(1);
    h.clock.now = new Date('2026-12-23T04:01:00Z');
    await deliverAlerts(h.env, h.deps);
    expect((await inbox(h)).items[0]).toMatchObject({ state: 'new', unread: true });
  });

  it('시스템이 닫은 것은 완료가 아니라 자동 종료다', async () => {
    const h = await setup();
    await fail(h);
    await resolveCause(h.env, h.clock.now, 'svc:chiply');
    expect((await inbox(h, 'done')).items[0]).toMatchObject({ state: 'closed', history: [{ actor: 'system', from: 'new', to: 'closed' }] });
  });

  it('같은 원인이 이미 열려 있으면 닫힌 카드를 다시 열지 않는다', async () => {
    const h = await setup();
    const a = await fail(h);
    await act(h, a.id, { action: 'complete' });
    await fail(h, 2);
    expect((await act(h, a.id, { action: 'reopen' })).status).toBe(409);
  });

  it('중요도는 이 카드만 바뀌고 되돌릴 수 있다', async () => {
    const h = await setup();
    const { id } = await fail(h);
    expect(await data<InboxItemView>(act(h, id, { action: 'importance', importance: 'low' }))).toMatchObject({ importance: 'low', importanceSet: true });
    expect(await data<InboxItemView>(act(h, id, { action: 'importance', importance: null }))).toMatchObject({ importance: 'high', importanceSet: false });
    expect(await all(h.db, `SELECT * FROM alert_prefs`)).toEqual([]);
  });

  it('원본이 지워졌거나 오래된 카드를 표시하고, 위험한 원본 주소는 버린다', async () => {
    const h = await setup();
    await raiseAlert(h.env, h.clock.now, { kind: 'claude', causeKey: 'claude:cj_gone', title: '결과', ref: 'javascript:alert(1)' });
    await fail(h);
    h.clock.now = new Date('2027-01-10T03:00:00Z');
    const by = Object.fromEntries((await inbox(h)).items.map((x) => [x.kindLabel, x]));
    expect(by['Claude 결과']).toMatchObject({ stale: 'source_gone', sourceUrl: null });
    expect(by['GitHub 실행 실패']!.stale).toBe('old');
  });

  it('생활 기록·금액·민감 혜택은 응답 어디에도 없다', async () => {
    const h = await setup();
    await raiseAlert(h.env, h.clock.now, { kind: 'life_due', causeKey: 'life:1', title: '내일 비밀구독 결제 17,000원' });
    await raiseAlert(h.env, h.clock.now, { kind: 'cheongyak', causeKey: 'chg:1', title: '난임 시술비 지원 새로 열림' });
    const raw = JSON.stringify(await inbox(h));
    expect(raw).not.toMatch(/비밀구독|17,000|난임/);
    expect((await inbox(h)).items).toHaveLength(2);
  });

  it('PC 를 기다리는 맡긴 일은 카드가 아니라 건수로 보이고, 러너가 돌아오면 결과가 한 카드로 온다', async () => {
    const h = await setup({ env: { RANG_RUNNER_TOKEN: 'r'.repeat(48) } });
    const job = await data<{ id: string }>(h.request('POST', '/api/claude/jobs', { prompt: 'https://example.com/post 정독', how: 'deep' }));
    expect(await inbox(h)).toMatchObject({ waitingCaptures: 1, items: [] });
    h.clock.now = new Date('2026-12-24T03:00:00Z');
    const auth = { Authorization: `Bearer ${'r'.repeat(48)}` };
    expect((await data<{ id: string }>(h.request('POST', '/api/claude/runner/next', {}, auth))).id).toBe(job.id);
    expect((await h.request('POST', `/api/claude/runner/${job.id}/result`, { ok: true, text: '다 읽었어요.' }, auth)).status).toBe(200);
    expect((await inbox(h)).items).toMatchObject([{ kindLabel: 'Claude 결과', href: '/tasks', stale: null }]);
    expect((await inbox(h)).waitingCaptures).toBe(0);
  });

  it('0015 적용 전에는 새 화면만 꺼지고 기존 알림은 그대로 돈다', async () => {
    const h = await setup({ upTo: 14 });
    expect((await h.request('GET', '/api/ops/inbox')).status).toBe(404);
    const { id } = await fail(h);
    expect((await h.request('POST', `/api/alerts/${id}/action`, { action: 'handled' })).status).toBe(200);
    await deliverAlerts(h.env, h.deps);
    h.db.migrate();
    expect((await inbox(h, 'done')).items[0]!.state).toBe('completed');
  });
});

const WF = JSON.stringify([{ key: 'chiply', label: '칩플리', repo: 'Logic-Phantom/CHIPLY', workflow: 'daily.yml' }]);
const ghRun = (id: number, at: string, conclusion: string) => ({ id, status: 'completed', conclusion, created_at: at, run_started_at: at, updated_at: at, html_url: `https://github.com/Logic-Phantom/CHIPLY/actions/runs/${id}` });

describe('건강검진', () => {
  const gh = (reply: (url: string) => Response) => mockFetch((c) => reply(c.url));
  const withGh = (reply: (url: string) => Response) => {
    const m = gh(reply);
    return setup({ fetch: m.fn, env: { RANG_WORKFLOWS: WF, RANG_DISPATCH_TOKEN: 'ghp-test' } }).then((h) => ({ h, m }));
  };
  const row = (v: HealthView, key: string) => v.rows.find((r) => r.key === key)!;

  it('실패를 카드 하나로 올리고, 사용자가 완료하면 같은 주기에는 다시 만들지 않는다', async () => {
    let conclusion = 'failure';
    const { h, m } = await withGh((u) => (u.includes('/CHIPLY/') ? json({ workflow_runs: [ghRun(7, '2026-12-22T22:15:00Z', conclusion)] }) : json({}, 404)));
    const v = await data<HealthView>(h.request('POST', '/api/ops/health/check'));
    expect(row(v, 'chiply')).toMatchObject({ state: 'failed', sourceUrl: expect.stringContaining('/runs/7') });
    expect(row(v, 'issueflow').state).toBe('unlinked');
    expect(row(v, 'factbok').state).toBe('unlinked');
    expect(row(v, 'automatehq').state).toBe('unwatched');
    // 읽기만 했고 쓰기 요청은 없다
    expect(m.calls.every((c) => c.method === 'GET')).toBe(true);
    const card = (await inbox(h)).items.find((x) => x.title.startsWith('칩플리'))!;
    expect(card).toMatchObject({ kindLabel: '자동화 건강검진', href: '/ops#health' });
    await act(h, card.id, { action: 'read' });
    await act(h, card.id, { action: 'complete' });
    h.clock.now = new Date('2026-12-23T07:00:00Z');
    await runHealthCheck(h.env, h.deps);
    expect((await inbox(h)).items).toEqual([]);
    // 다음 날도 실패면 새 카드, 회복하면 자동 종료
    h.clock.now = new Date('2026-12-24T03:00:00Z');
    await runHealthCheck(h.env, h.deps);
    expect((await inbox(h)).items).toHaveLength(1);
    conclusion = 'success';
    h.clock.now = new Date('2026-12-23T07:00:00Z');
    await runHealthCheck(h.env, h.deps);
    expect((await inbox(h)).items).toEqual([]);
    expect((await inbox(h, 'done')).items.map((x) => x.state).sort()).toEqual(['closed', 'completed']);
  });

  it('순서가 뒤섞인 응답도 최근 실행으로 판단하고, 서버 오류는 판단 보류다', async () => {
    const { h } = await withGh((u) => (u.includes('/CHIPLY/') ? json({ workflow_runs: [ghRun(1, '2026-12-21T22:15:00Z', 'failure'), ghRun(2, '2026-12-22T22:15:00Z', 'success')] }) : json({}, 500)));
    const v = await runHealthCheck(h.env, h.deps);
    expect(row(v, 'chiply').state).toBe('ran');
    expect(row(v, 'haru').state).toBe('unknown');
  });

  it('기존 장애 알림과 한 카드로 묶고, 기존 알림의 발송은 그대로 둔다', async () => {
    const { h } = await withGh((u) => (u.includes('/CHIPLY/') ? json({ workflow_runs: [ghRun(7, '2026-12-22T22:15:00Z', 'failure')] }) : json({}, 404)));
    await runHealthCheck(h.env, h.deps);
    expect(await nextAlertAt(h.env, h.clock.now)).toBe(Infinity);
    expect(await deliverAlerts(h.env, h.deps)).toMatchObject({ sent: 0, bundled: 0, held: 0 });
    // 건강검진 카드가 먼저 있어도 실제 실패 알림은 예전처럼 나간다
    await fail(h);
    expect((await inbox(h)).items).toHaveLength(1);
    expect((await deliverAlerts(h.env, h.deps)).sent).toBe(1);
    // 이미 보낸 뒤 건강검진이 다시 붙어도 또 보내지 않는다
    h.clock.now = new Date('2026-12-23T05:00:00Z');
    await raiseAlert(h.env, h.clock.now, { kind: 'health', causeKey: 'svc:chiply', title: '칩플리: 반복 실패', ref: 'failed_repeat' });
    expect((await deliverAlerts(h.env, h.deps)).sent).toBe(0);
    expect((await inbox(h)).items).toHaveLength(1);
  });

  it('첫 예정일 전에 잘못 만든 누락 카드는 다음 점검에서 닫힌다', async () => {
    const { h } = await withGh(() => json({ workflow_runs: [] }));
    await raiseAlert(h.env, h.clock.now, { kind: 'health', causeKey: 'health:benefits', title: '정부 혜택 수집: 실행 기록 없음', ref: 'missed' });
    expect(row(await runHealthCheck(h.env, h.deps), 'benefits').state).toBe('waiting');
    expect((await inbox(h)).items.some((i) => i.title.includes('정부 혜택'))).toBe(false);
  });

  it('종류를 끄면 카드를 만들지 않는다', async () => {
    const { h } = await withGh(() => json({ workflow_runs: [] }));
    await run(h.db, `INSERT INTO alert_prefs (kind, muted, updated_at) VALUES ('health', 1, '2026-12-23')`);
    expect(row(await runHealthCheck(h.env, h.deps), 'chiply').state).toBe('missed');
    expect((await inbox(h)).items).toEqual([]);
  });
});

describe('결정과 약속', () => {
  const list = (h: H) => data<RecordView[]>(h.request('GET', '/api/ops/records'));
  const get = (h: H, r: RecordView) => data<{ record: RecordView; history: RecordHistoryView[] }>(h.request('GET', `/api/ops/records/${r.kind}/${r.id}`));
  const patch = (h: H, r: RecordView, body: object) => h.request('PATCH', `/api/ops/records/${r.kind}/${r.id}`, { updatedAt: r.updatedAt, ...body });

  it('초안과 확인하지 않은 저장은 아무것도 남기지 않는다', async () => {
    const h = await setup();
    await data(h.request('POST', '/api/ops/records/draft', { text: '12월 30일까지 문서 정리' }));
    for (const confirmed of [undefined, false]) expect((await save(h, { confirmed, kind: 'commitment', title: '문서' })).status).toBe(400);
    expect(await list(h)).toEqual([]);
  });

  it('마감일이 없으면 비우고, 결정과 약속의 상태를 섞지 않는다', async () => {
    const h = await setup();
    expect(await data<RecordView>(save(h, { kind: 'commitment', title: '문서 정리' }))).toMatchObject({ status: 'planned', dueDate: null, reviewDate: null });
    expect((await save(h, { kind: 'commitment', title: 'x', status: 'decided' })).status).toBe(400);
    expect((await save(h, { kind: 'decision', title: 'x', status: 'done' })).status).toBe(400);
    expect((await save(h, { kind: 'decision', title: 'x', dueDate: '2026-12-30' })).status).toBe(400);
    expect((await save(h, { kind: 'commitment', title: 'x', dueDate: '2026-02-30' })).status).toBe(400);
    expect((await data<RecordView>(save(h, { kind: 'decision', title: '저장소 이전', status: 'candidate' }))).decidedAt).toBeNull();
  });

  it('내용은 암호화되고 비공개 기록은 목록·카드에 제목이 없다', async () => {
    const h = await setup();
    const r = await data<RecordView>(save(h, { kind: 'commitment', title: '병원 검진 결과 확인', reviewDate: '2026-12-23' }));
    expect(r).toMatchObject({ sensitivity: 'private', title: '병원 검진 결과 확인' });
    expect((await list(h))[0]).toMatchObject({ withheld: true, title: '비공개 기록' });
    expect((await inbox(h)).items[0]).toMatchObject({ title: '약속 확인: 비공개 기록', sensitivity: 'private' });
    const dump = JSON.stringify([await all(h.db, `SELECT * FROM commitments`), await all(h.db, `SELECT * FROM alert_items`), await all(h.db, `SELECT * FROM audit_log`)]);
    expect(dump).not.toContain('병원');
    expect((await get(h, r)).record.title).toBe('병원 검진 결과 확인');
  });

  it('검토일이 되면 인박스에 한 번 나타나고 외부로 보내지 않는다', async () => {
    const h = await setup();
    const r = await data<RecordView>(save(h, { kind: 'commitment', title: '문서 정리', dueDate: '2026-12-25', reviewDate: '2026-12-24' }));
    expect((await inbox(h)).items).toEqual([]);
    h.clock.now = new Date('2026-12-24T03:00:00Z');
    await runAgendaTick(h.env, h.deps);
    const card = (await inbox(h)).items.find((x) => x.kindLabel === '약속 확인')!;
    expect(card).toMatchObject({ title: '약속 확인: 문서 정리', href: '/ops#records' });
    expect(await scanRecords(h.env, h.clock.now)).toBe(0);
    // 카드를 완료해도 약속은 그대로다
    await act(h, card.id, { action: 'complete' });
    expect((await list(h))[0]!.status).toBe('planned');
    // 마감일에 다시 나타나고, 지나도 닫히지 않는다
    h.clock.now = new Date('2026-12-25T03:00:00Z');
    expect(await scanRecords(h.env, h.clock.now)).toBe(1);
    h.clock.now = new Date('2026-12-26T03:00:00Z');
    await deliverAlerts(h.env, h.deps);
    expect((await inbox(h)).items.find((x) => x.kindLabel === '약속 확인')).toMatchObject({ overdue: true, importance: 'urgent' });
    expect(await first(h.db, `SELECT id FROM alert_items WHERE kind = 'commitment' AND delivered_at IS NOT NULL`)).toBeNull();
    // 연기하면 카드는 닫히고 이전 마감일이 남는다
    const moved = await data<RecordView>(patch(h, (await list(h))[0]!, { dueDate: '2026-12-30' }));
    expect((await inbox(h)).items.filter((x) => x.kindLabel === '약속 확인')).toEqual([]);
    expect((await get(h, moved)).history[0]).toMatchObject({ action: '날짜 변경', before: { dueDate: '2026-12-25' } });
    expect(r.id).toBe(moved.id);
  });

  it('완료·취소·되돌리기 이력이 남고, 옛 화면에서 온 변경은 거절한다', async () => {
    const h = await setup();
    const a = await data<RecordView>(save(h, { kind: 'commitment', title: '문서 정리' }));
    const b = await data<RecordView>(patch(h, a, { status: 'done', result: '올림' }));
    expect(b.doneAt).not.toBeNull();
    expect((await patch(h, a, { status: 'cancelled' })).status).toBe(409);
    const c = await data<RecordView>(patch(h, b, { status: 'planned' }));
    await data(patch(h, c, { status: 'cancelled' }));
    const { record, history } = await get(h, a);
    expect(record.status).toBe('cancelled');
    expect(history.map((x) => [x.action, x.before.status])).toEqual([['취소', 'planned'], ['예정', 'done'], ['완료', 'planned']]);
  });

  it('결정을 바꾸면 이전 결정은 대체됨으로 남는다', async () => {
    const h = await setup();
    const a = await data<RecordView>(save(h, { kind: 'decision', title: 'A로 간다', reason: '빠름' }));
    const b = await data<RecordView>(save(h, { kind: 'decision', title: 'B로 간다', replaces: a.id }));
    const old = await get(h, a);
    expect(old.record).toMatchObject({ status: 'superseded', supersededBy: b.id, title: 'A로 간다', reason: '빠름' });
    expect(old.history[0]!.before).toEqual({ status: 'decided' });
    expect((await patch(h, old.record, { status: 'decided' })).status).toBe(409);
    expect((await save(h, { kind: 'decision', title: 'C', replaces: a.id })).status).toBe(409);
  });

  it('미루면 같은 카드가 곧바로 다시 생기지 않고, 새 확인일에 다시 나타난다', async () => {
    const h = await setup();
    const r = await data<RecordView>(save(h, { kind: 'commitment', title: '문서 정리', dueDate: '2026-12-20' }));
    expect((await inbox(h)).items).toHaveLength(1);
    await data(patch(h, r, { reviewDate: '2026-12-26' }));
    expect((await inbox(h)).items).toEqual([]);
    h.clock.now = new Date('2026-12-26T03:00:00Z');
    expect(await scanRecords(h.env, h.clock.now)).toBe(1);
  });

  it('지우면 기록·이력·카드가 모두 없어지고, 비공개로 바꾸면 카드의 제목도 지워진다', async () => {
    const h = await setup();
    const r = await data<RecordView>(save(h, { kind: 'commitment', title: '암호명정리', dueDate: '2026-12-23' }));
    const p = await data<RecordView>(patch(h, r, { sensitivity: 'private' }));
    expect(JSON.stringify(await all(h.db, `SELECT * FROM alert_items`))).not.toContain('암호명');
    expect((await h.request('DELETE', `/api/ops/records/commitment/${p.id}`)).status).toBe(200);
    for (const t of ['commitments', 'record_history', 'alert_items', 'alert_history']) expect(await all(h.db, `SELECT * FROM ${t}`)).toEqual([]);
    expect((await h.request('DELETE', `/api/ops/records/commitment/${p.id}`)).status).toBe(404);
  });

  it('백업과 전체 삭제에 포함된다', async () => {
    const h = await setup();
    await save(h, { kind: 'commitment', title: '문서 정리', dueDate: '2026-12-23' });
    const { exportBackup, deleteScope, deleteConfirmFor, applyRestore } = await import('../../worker/src/backup/backup');
    const b = await exportBackup(h.env, h.clock.now, ['ops']);
    expect(b.counts.commitments).toBe(1);
    await deleteScope(h.env, 'ops', deleteConfirmFor('ops'));
    expect(await list(h)).toEqual([]);
    expect((await inbox(h)).items).toEqual([]);
    await applyRestore(h.env, b);
    expect((await list(h))[0]!.title).toBe('문서 정리');
  });
});
