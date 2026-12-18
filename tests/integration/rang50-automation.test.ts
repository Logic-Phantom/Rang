// R50-03 조건부 자동화
import { describe, expect, it } from 'vitest';
import { answerText, createHarness } from '../helpers/harness';
import { evaluateOne, runAutomations } from '../../worker/src/automation/engine';
import { createPrice } from '../../worker/src/life/store';
import type { AutomationDraftDto, AutomationDto } from '../../shared/automation';

const NOW = new Date('2026-12-18T01:00:00Z'); // 금 10:00 KST
const WF = JSON.stringify([{ key: 'chiply', label: '칩플리', repo: 'Logic-Phantom/CHIPLY', workflow: 'daily.yml' }]);
const data = async <T>(r: Response | Promise<Response>) => ((await (await r).json()) as { data: T }).data;
type H = Awaited<ReturnType<typeof createHarness>>;
const notes = (h: H) => (h.db.raw.prepare(`SELECT body FROM notifications`).all() as { body: string }[]).map((x) => x.body);
const runs = (h: H, id: string) => h.db.raw.prepare(`SELECT outcome, detail FROM automation_runs WHERE automation_id = ? AND mode = 'live' ORDER BY at`).all(id) as { outcome: string; detail: string }[];
let seq = 0;
const exec = (h: H, status: string, at: Date) =>
  h.db.raw.prepare(`INSERT INTO workflow_executions (execution_id, workflow_id, workflow_name, workflow_file, repository, branch, status, requested_at, completed_at, initiated_by, idempotency_key, created_at, updated_at) VALUES (?, 'chiply', '칩플리', 'daily.yml', 'Logic-Phantom/CHIPLY', 'main', ?, ?, ?, 'user_approval', ?, ?, ?)`).run(`x${++seq}`, status, at.toISOString(), at.toISOString(), `k${seq}`, at.toISOString(), at.toISOString());

async function setup() {
  const h = await createHarness({ now: NOW, env: { APP_MODE: 'demo', RANG_WORKFLOWS: WF } });
  await h.login();
  return h;
}
async function save(h: H, text: string, patch: Partial<AutomationDraftDto> = {}) {
  const p = await data<{ draft: AutomationDraftDto }>(h.request('POST', '/api/automations/preview', { text }));
  return data<AutomationDto>(h.request('POST', '/api/automations', { ...p.draft, ...patch, notes: undefined, preview: undefined }));
}
const later = (h: H, min: number) => (h.clock.now = new Date(h.clock.now.getTime() + min * 60_000));

describe('R50-03 조건부 자동화', () => {
  it('대화: 자연어 → 미리보기·모의 실행(저장 안 함) → 저장·켜기, 예제 5개 모두 해석', async () => {
    const h = await setup();
    const t = answerText(await h.chat('비 오면 외출 1시간 전에 알려줘'));
    expect(t).toContain('언제: 매일 오전 7시 30분');
    expect(t).toContain('지금 값으로 모의 실행');
    expect(t).toContain('내일 예보 원천이 없어');
    expect(h.db.count('automations')).toBe(0);
    expect(answerText(await h.chat('그 자동화 저장해 줘'))).toContain('저장하고 켰어요');
    expect(h.db.count('automations')).toBe(1);
    const list = await data<{ templates: { id: string; text: string }[] }>(h.request('GET', '/api/automations'));
    for (const tp of list.templates) expect((await h.request('POST', '/api/automations/preview', { text: tp.text })).status).toBe(200);
    // 기존 반복 루틴 말은 그대로 루틴
    expect(answerText(await h.chat('매일 아침 8시에 오늘 할 일 정리해줘'))).not.toContain('미리보기');
  });

  it('금액·통화·결측: 외화 거절, 배송비 모르면 실행하지 않고 이유 기록', async () => {
    const h = await setup();
    expect((await h.request('POST', '/api/automations/preview', { text: '재고 있고 50달러 이하면 알려줘' })).status).toBe(409);
    const fc = await data<{ dry: { met: boolean | null } }>(h.request('POST', '/api/automations/preview', { text: '고정비가 지난달보다 5만 원 이상 늘면 알려줘' }));
    expect(fc.dry.met).toBe(true); // 데모: 이번 달 예상 438,080원, +14.4%
    expect((await data<{ dry: { met: boolean | null } }>(h.request('POST', '/api/automations/preview', { text: '고정비가 지난달보다 10만 원 이상 늘면 알려줘' }))).dry.met).toBe(false);
    const p = await createPrice(h.env, NOW, { url: 'https://shop.test/a', name: '이어폰', targetMinor: null, sourceType: 'manual' });
    h.db.raw.prepare(`UPDATE price_watch_items SET last_price_minor = 95000, last_ship_minor = NULL, last_in_stock = 1, last_ok_at = ? WHERE id = ?`).run(NOW.toISOString(), p.id);
    const a = await save(h, '재고 있고 배송비 포함 10만 원 이하면 알려줘');
    later(h, 61);
    await evaluateOne(h.env, h.deps, a.id);
    expect(runs(h, a.id)[0]).toMatchObject({ outcome: 'skipped' });
    expect(runs(h, a.id)[0]!.detail).toContain('배송비 미상');
    expect(notes(h)).toHaveLength(0);
    h.db.raw.prepare(`UPDATE price_watch_items SET last_ship_minor = 3000 WHERE id = ?`).run(p.id);
    later(h, 61);
    await evaluateOne(h.env, h.deps, a.id);
    expect(notes(h)).toHaveLength(1);
    later(h, 61);
    await evaluateOne(h.env, h.deps, a.id); // 계속 맞음 → 다시 안 보냄
    expect(notes(h)).toHaveLength(1);
    // 시간대 밖(23시)에는 평가하지 않는다
    h.clock.now = new Date('2026-12-18T14:30:00Z');
    expect(await evaluateOne(h.env, h.deps, a.id)).toBe('outside');
  });

  it('연속 2회 실패: 불충족→충족 때 1번, 계속 충족이면 0번, 쿨다운, 재진입 차단·중복 키, 지연된 과거 이벤트', async () => {
    const h = await setup();
    const a = await save(h, '칩플리 2번 연속 실패하면 알려줘');
    exec(h, 'failed', new Date(NOW.getTime() - 20 * 60_000));
    exec(h, 'failed', new Date(NOW.getTime() - 10 * 60_000));
    later(h, 31);
    // 동시에 두 번 돌려도 한 번만
    await Promise.all([evaluateOne(h.env, h.deps, a.id), evaluateOne(h.env, h.deps, a.id)]);
    expect(notes(h)).toHaveLength(1);
    later(h, 31);
    await runAutomations(h.env, h.deps);
    expect(notes(h)).toHaveLength(1);
    exec(h, 'completed', h.clock.now);
    later(h, 31);
    await runAutomations(h.env, h.deps); // 불충족으로 돌아옴
    exec(h, 'failed', h.clock.now);
    exec(h, 'failed', new Date(h.clock.now.getTime() + 1000));
    later(h, 31);
    await runAutomations(h.env, h.deps); // 새 가장자리지만 쿨다운(6시간) 안
    expect(notes(h)).toHaveLength(1);
    expect(runs(h, a.id).at(-1)!.detail).toContain('쿨다운');
    // 재진입 차단
    h.db.raw.prepare(`UPDATE automations SET running_until = ? WHERE id = ?`).run(new Date(h.clock.now.getTime() + 60_000).toISOString(), a.id);
    later(h, 31);
    expect(await evaluateOne(h.env, h.deps, a.id)).toBeNull();

    const h2 = await setup();
    const b = await save(h2, '칩플리 2번 연속 실패하면 알려줘');
    exec(h2, 'failed', new Date(NOW.getTime() - 8 * 3600_000));
    exec(h2, 'failed', new Date(NOW.getTime() - 7 * 3600_000));
    later(h2, 31);
    await evaluateOne(h2.env, h2.deps, b.id);
    expect(notes(h2)).toHaveLength(0); // 오래된 실패는 지금 알리지 않음
  });

  it('A2 동작은 승인 카드까지만, 권한(허용 목록)이 빠지면 실행하지 않음, 최대 횟수 뒤 꺼짐', async () => {
    const h = await setup();
    const a = await save(h, '칩플리 2번 연속 실패하면 다시 돌려줘', { maxRuns: 1 });
    expect(a.risk).toBe('A2');
    exec(h, 'failed', NOW);
    exec(h, 'failed', new Date(NOW.getTime() + 1000));
    later(h, 31);
    expect(await evaluateOne(h.env, h.deps, a.id)).toBe('approval');
    expect(h.db.count('tasks', "tool = 'workflow_rerun' AND status = 'awaiting_approval'")).toBe(1);
    expect(h.db.count('workflow_executions', "status = 'dispatching'")).toBe(0);
    // 다음 가장자리 → 최대 1회를 채워 꺼짐
    exec(h, 'completed', h.clock.now);
    later(h, 31);
    await evaluateOne(h.env, h.deps, a.id);
    exec(h, 'failed', h.clock.now);
    exec(h, 'failed', new Date(h.clock.now.getTime() + 1000));
    h.db.raw.prepare(`UPDATE automations SET last_fired_at = NULL WHERE id = ?`).run(a.id);
    later(h, 31);
    await evaluateOne(h.env, h.deps, a.id);
    expect((await data<AutomationDto>(h.request('PATCH', `/api/automations/${a.id}`, {}))).enabled).toBe(false);
    // 권한 회수: 허용 목록에 없는 키로 바뀐 경우(직접 바꾼 기록)
    const c = await save(h, '칩플리 2번 연속 실패하면 다시 돌려줘');
    h.db.raw.prepare(`UPDATE automations SET spec_json = replace(spec_json, '"key":"chiply"}', '"key":"gone"}') WHERE id = ?`).run(c.id);
    exec(h, 'completed', h.clock.now);
    later(h, 31);
    await evaluateOne(h.env, h.deps, c.id);
    exec(h, 'failed', h.clock.now);
    exec(h, 'failed', new Date(h.clock.now.getTime() + 1000));
    later(h, 31);
    await evaluateOne(h.env, h.deps, c.id);
    expect(runs(h, c.id).at(-1)!.detail).toContain('권한 회수');
    expect((await h.request('PATCH', `/api/automations/${c.id}`, { spec: { trigger: { type: 'watch', everyMin: 30 }, conditions: [], action: { type: 'rerun_workflow', key: 'gone' }, window: null } })).status).toBe(409);
  });

  it('반복 규칙(금요일 다음 주 요약): 주기마다 1번, 늦게 확인한 주기는 건너뜀, 편집·끄기·삭제·실행 이력', async () => {
    const h = await setup();
    const a = await save(h, '매주 금요일 오후 5시에 다음 주 일정 요약해서 알려줘');
    h.clock.now = new Date('2026-12-18T08:01:00Z'); // 금 17:01
    expect(await evaluateOne(h.env, h.deps, a.id)).toBe('fired');
    expect(await evaluateOne(h.env, h.deps, a.id)).toBe('not_due');
    h.clock.now = new Date('2026-12-25T16:00:00Z'); // 다음 금요일 17:00 에서 15시간 뒤
    expect(await evaluateOne(h.env, h.deps, a.id)).toBe('skipped');
    expect(notes(h).filter((n) => n.startsWith('다음 주 일정'))).toHaveLength(1);
    const dry = await data<{ result: string }>(h.request('POST', `/api/automations/${a.id}/dry-run`));
    expect(dry.result).toContain('(모의)');
    expect((await data<AutomationDto>(h.request('PATCH', `/api/automations/${a.id}`, { enabled: false, name: '주간 요약' }))).name).toBe('주간 요약');
    expect((await data<{ mode: string }[]>(h.request('GET', `/api/automations/${a.id}/runs`))).map((r) => r.mode)).toContain('dry');
    expect((await h.request('DELETE', `/api/automations/${a.id}`)).status).toBe(200);
    expect(h.db.count('automation_runs')).toBe(0);
    await h.request('PUT', '/api/features/automation', { on: false });
    expect((await h.request('GET', '/api/automations')).status).toBe(404);
  });
});
