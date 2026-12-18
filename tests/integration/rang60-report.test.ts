// R60-01 월간·연간 보고서(E10): 13개월 합성 자료, 연도 경계, 중도 시작, 원문 정리 뒤 연간, 일부 삭제, 전년도 부족
import { describe, expect, it } from 'vitest';
import { answerText, createHarness } from '../helpers/harness';
import { coverageText, NO_DATA, reportMarkdown, type ReportDto, type ReportSectionDto, type ReportSectionId } from '../../shared/report';
import { reportTick } from '../../worker/src/report/rollup';
import { paymentsIn } from '../../worker/src/report/report';
import { runAgendaTick } from '../../worker/src/agenda/Agenda';
import { reportPeriodKo } from '../../worker/src/agent/tools/report';

type H = Awaited<ReturnType<typeof createHarness>>;
const data = async <T>(r: Response | Promise<Response>) => ((await (await r).json()) as { data: T }).data;
const D = (s: string) => new Date(`${s}T10:00:00+09:00`);
const iso = (s: string) => D(s).toISOString();
async function setup(now: string) {
  const h = await createHarness({ now: D(now), env: { APP_MODE: 'demo' } });
  await h.login();
  return h;
}
const report = (h: H, kind: 'month' | 'year', period: string) => data<ReportDto>(h.request('GET', `/api/reports?kind=${kind}&period=${period}`));
const sec = (r: ReportDto, id: ReportSectionId): ReportSectionDto => r.sections.find((s) => s.id === id)!;
const val = (s: ReportSectionDto, label: string) => s.rows.find((r) => r.label.startsWith(label))?.value;

let seq = 0;
const exec = (h: H, day: string, status: string, wf = 'chiply') => {
  const t = iso(day);
  const id = `x${++seq}`;
  h.db.raw.prepare(`INSERT INTO workflow_executions (execution_id, workflow_id, workflow_name, workflow_file, repository, branch, status, requested_at, completed_at, initiated_by, idempotency_key, created_at, updated_at) VALUES (?,?,?,'d.yml','o/r','main',?,?,?,'user_approval',?,?,?)`).run(id, wf, wf === 'chiply' ? '칩플리' : '자비스', status, t, t, id, t, t);
};
const alertRow = (h: H, day: string, status: string, ignored = 0) => h.db.raw.prepare(`INSERT INTO alert_items (id, cause_key, kind, priority, title, status, first_at, last_at, ignored_count) VALUES (?,?,'price','P2','가격 알림',?,?,?,?)`).run(`al${++seq}`, `c${seq}`, status, iso(day), iso(day), ignored);
const task = (h: H, created: string, status: string, o: { due?: string; done?: string } = {}) => {
  const id = `t${++seq}`;
  h.db.raw.prepare(`INSERT INTO agent_tasks (id, title, task_type, status, source, created_at, updated_at, completed_at, deadline, idempotency_key, last_activity_at) VALUES (?,?,'ai_plan',?,'chat',?,?,?,?,?,?)`).run(id, `작업 ${id}`, status, iso(created), iso(o.done ?? created), o.done ? iso(o.done) : null, o.due ? iso(o.due) : null, id, iso(created));
  return id;
};
const price = async (h: H, name: string) => (await data<{ id: string }>(h.request('POST', '/api/price-watch', { url: `https://shop.example.com/${encodeURIComponent(name)}`, name, targetMinor: null }))).id;
const obs = (h: H, item: string, day: string, minor: number) => h.db.raw.prepare(`INSERT INTO price_observations (id, item_id, observed_at, price_minor, method) VALUES (?,?,?,?,'manual')`).run(`o${++seq}`, item, iso(day), minor);
const life = (h: H, b: Record<string, unknown>) => data<{ id: string }>(h.request('POST', '/api/life/records', b));

/** 2025-11-15 에 쓰기 시작해 2026-12-18 까지 매달 같은 양을 만들며 하루 한 번 집계·6시간 정리를 돌린 것처럼 */
async function thirteenMonths() {
  const h = await setup('2025-11-15');
  const keep = await price(h, '남길 키보드');
  const gone = await price(h, '지울 모니터');
  const months = ['2025-11', '2025-12', ...Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`)];
  for (const [i, m] of months.entries()) {
    const day = m === '2025-11' ? 16 : 3;
    const d = (n: number) => `${m}-${String(day + n).padStart(2, '0')}`;
    exec(h, d(0), 'failed');
    exec(h, d(1), 'completed');
    exec(h, d(2), 'completed');
    if (i % 2) exec(h, d(3), 'unknown');
    alertRow(h, d(0), 'handled');
    alertRow(h, d(1), 'dismissed', 2);
    task(h, d(0), 'completed', { done: d(2) });
    task(h, d(1), 'cancelled');
    if (m !== '2026-12') task(h, d(1), 'completed', { done: `${months[i + 1]}-05` }); // 이월 → 다음 달 완료
    obs(h, keep, d(0), 100_000 - i * 1000);
    obs(h, keep, d(5), 99_000 - i * 1000);
    obs(h, gone, d(0), 500_000);
    // 달 중간과 마지막 날 무렵의 하루 점검(알람 한 번 = 집계 → 정리)
    for (const at of [`${m}-18`, `${m}-28`]) {
      if (at > '2026-12-18') continue;
      h.clock.now = D(at);
      await runAgendaTick(h.env, h.deps);
    }
  }
  h.clock.now = D('2026-12-18');
  await h.login(); // 세션은 그사이 만료됨
  return { h, keep, gone };
}

describe('R60-01 보고서', () => {
  it('E10: 90일 정리 뒤에도 연간 집계, 연도 경계, 중도 시작 전 달은 0 이 아니라 자료 없음', async () => {
    const { h } = await thirteenMonths();
    expect(h.db.raw.prepare(`SELECT COUNT(*) AS n FROM workflow_executions WHERE requested_at < ?`).get(iso('2026-09-01'))).toMatchObject({ n: 0 }); // 원문은 지워짐
    const y = await report(h, 'year', '2026');
    expect(y.inProgress).toBe(true);
    const a = sec(y, 'automation');
    expect(val(a, '실행 성공률')).toBe('67%(24/36)'); // 12달 × (성공2·실패1)
    expect(val(a, '확인 불가')).toBe('6건');
    expect(val(a, '실패 뒤 복구')).toBe('12번 · 평균 24시간');
    expect(a.coverage.missing).toEqual([]);
    const p = y.sections.find((s) => s.id === 'automation')!.prevCoverage;
    expect(p.state).toBe('partial');
    expect(p.missing).toEqual(['2025-01', '2025-02', '2025-03', '2025-04', '2025-05', '2025-06', '2025-07', '2025-08', '2025-09', '2025-10']);
    expect(a.rows.find((r) => r.label.startsWith('실행 성공률'))!.prev).toBe('67%(4/6)');
    // 달을 넘겨 같은 해 안에 끝낸 작업은 연간 기준일(12/31) 안의 완료
    const t = sec(y, 'tasks');
    expect(val(t, '완료율')).toBe('100%(23/23)');
    expect(val(t, '취소')).toBe('12건');
    // 2025: 12월 이월 1건은 2026-01 에 끝나 연간에서도 이월
    expect(t.rows[0]!.prev).toBe('75%(3/4)');
    expect(val(sec(y, 'alerts'), '보낸 뒤 반응 없이')).toBe('24번');
    // 2025년: 11월 15일부터. 그 전은 0 이 아님
    const y25 = await report(h, 'year', '2025');
    expect(y25.notes.join(' ')).toContain('2025-11-15부터');
    expect(sec(y25, 'alerts').coverage.from).toBe('2025-11-15');
    const oct = await report(h, 'month', '2025-10');
    expect(sec(oct, 'alerts')).toMatchObject({ rows: [], coverage: { state: 'none', note: '수집을 시작하기 전이라 자료 없음' } });
    const nov = await report(h, 'month', '2025-11');
    expect(sec(nov, 'tasks').coverage).toMatchObject({ state: 'partial', from: '2025-11-15' });
    expect(sec(nov, 'tasks').rows[0]).toMatchObject({ value: '50%(1/2)', prev: NO_DATA, delta: null });
  }, 120_000);

  it('E10: 다시 집계해도 중복 0, 지운 물건의 기여분·이름 0, 범위 삭제는 집계를 버리고 자료 없음', async () => {
    const { h, gone } = await thirteenMonths();
    const before = JSON.stringify((await report(h, 'year', '2026')).sections.map((s) => s.rows));
    const n = h.db.count('monthly_rollups');
    for (let i = 0; i < 3; i++) await reportTick(h.env, h.deps, true);
    expect(h.db.count('monthly_rollups')).toBe(n);
    expect(JSON.stringify((await report(h, 'year', '2026')).sections.map((s) => s.rows))).toBe(before);
    expect(before).toContain('지울 모니터');
    const raws = h.db.raw.prepare(`SELECT payload_enc FROM monthly_rollups`).all() as { payload_enc: string }[];
    expect(raws.every((r) => !/칩플리|키보드|total/.test(r.payload_enc))).toBe(true); // 암호문
    // 물건 하나 삭제 → 예전 달(원문 없음) 집계에서도 빠진다
    expect((await h.request('DELETE', `/api/price-watch/${gone}`)).status).toBe(200);
    const y = await report(h, 'year', '2026');
    expect(JSON.stringify(y)).not.toContain('지울 모니터');
    expect(JSON.stringify(y)).not.toContain('500,000');
    expect(sec(y, 'prices').rows.map((r) => r.label)).toEqual(['남길 키보드']);
    // 작업 범위 삭제: 기여분을 나눌 수 없어 버린다
    const info = await data<{ scopes: { key: string; deleteConfirm: string }[] }>(h.request('GET', '/api/backup'));
    const confirm = info.scopes.find((s) => s.key === 'tasks')!.deleteConfirm;
    expect((await h.request('POST', '/api/backup/delete', { scope: 'tasks', confirm })).status).toBe(200);
    const mar = sec(await report(h, 'month', '2026-03'), 'tasks');
    expect(mar).toMatchObject({ rows: [], coverage: { state: 'none', note: '지운 자료라 남아 있지 않음' } });
    expect(sec(await report(h, 'month', '2026-03'), 'automation').coverage.state).toBe('full'); // 다른 항목은 그대로
    await reportTick(h.env, h.deps, true);
    expect(sec(await report(h, 'month', '2026-03'), 'tasks').coverage.state).toBe('none'); // 다시 만들지 않음
  }, 120_000);

  it('끄기·지우기: 끄면 새 집계를 만들지 않고, 지우면 원문 없는 달은 자료 없음, 보관 범위 적용', async () => {
    const { h } = await thirteenMonths();
    await h.request('PUT', '/api/reports/prefs', { keepMonths: 13 });
    expect((h.db.raw.prepare(`SELECT MIN(month) AS m FROM monthly_rollups`).get() as { m: string }).m).toBe('2025-11');
    expect((await h.request('PUT', '/api/reports/prefs', { keepMonths: 3 })).status).toBe(400);
    const st = await data<{ prefs: { on: boolean }; stored: unknown[] }>(h.request('DELETE', '/api/reports/stored'));
    expect(st).toMatchObject({ prefs: { on: false }, stored: [] });
    expect(await reportTick(h.env, h.deps, true)).toBe('off');
    expect(sec(await report(h, 'month', '2026-03'), 'automation').coverage.note).toBe('원문이 지워졌고 집계가 없어 자료 없음');
    expect(sec(await report(h, 'month', '2026-12'), 'automation').coverage.state).toBe('full'); // 원문이 있는 달은 그대로
    await h.request('PUT', '/api/features/reports', { on: false });
    expect((await h.request('GET', '/api/reports?kind=month&period=2026-12')).status).toBe(404);
  }, 120_000);

  it('구매: 통화별 분리, 환불·취소·중복은 합계에서 빼고 따로, 중복 의심은 알리기만', async () => {
    const h = await setup('2026-12-18');
    const buy = (name: string, amountMinor: number | null, date: string, currency = 'KRW') => life(h, { kind: 'purchase', name, amountMinor, currency, dates: { date, returnDeadline: '2026-12-28' } });
    await buy('이어폰', 89_000, '2026-12-03');
    await buy('이어폰', 89_000, '2026-12-03');
    const ref = await buy('의자', 200_000, '2026-12-04');
    const dup = await buy('책상', 300_000, '2026-12-05');
    const can = await buy('커튼', 50_000, '2026-12-06');
    const ret = await buy('전등', 30_000, '2026-12-07');
    await buy('전자책', 1299, '2026-12-08', 'USD');
    await buy('11월 것', 10_000, '2026-11-08');
    await life(h, { kind: 'purchase', name: '날짜 없음', amountMinor: 1000, dates: {} });
    await h.request('PATCH', `/api/life/records/${ref.id}`, { recordState: 'refunded' });
    await h.request('PATCH', `/api/life/records/${dup.id}`, { recordState: 'duplicate' });
    await h.request('PATCH', `/api/life/records/${can.id}`, { recordState: 'cancelled' });
    await h.request('POST', `/api/life/records/${ret.id}/return`, { keepWarranty: false, keepPriceWatch: false });
    const s = sec(await report(h, 'month', '2026-12'), 'purchases');
    expect(val(s, '구매 합계(KRW)')).toBe('178,000원');
    expect(val(s, '구매 합계(USD)')).toBe('12.99 USD');
    expect(val(s, '환불 완료')).toBe('200,000원(1건)');
    expect(val(s, '중복 기록')).toBe('300,000원(1건)');
    expect(val(s, '취소')).toBe('50,000원(1건)');
    expect(val(s, '반품(환불 확인 전)')).toBe('30,000원(1건)');
    expect(s.notes.join(' ')).toContain('1건 더 있어요');
    expect(s.notes.join(' ')).toContain('구매일이 없어');
    expect(s.evidence).toHaveLength(7);
    // 지우면 바로 빠진다
    await h.request('DELETE', `/api/life/records/${ref.id}`);
    expect(val(sec(await report(h, 'month', '2026-12'), 'purchases'), '환불 완료')).toBeUndefined();
  });

  it('구독: 기준일 전 결제는 추측하지 않고, 미사용이라고 단정하지 않는다', async () => {
    expect(paymentsIn({ dates: { nextPaymentDate: '2026-12-31' }, cycle: 'monthly' }, '2027-02-01', '2027-02-28')).toEqual(['2027-02-28']);
    expect(paymentsIn({ dates: { nextPaymentDate: '2026-12-31' }, cycle: 'monthly' }, '2026-11-01', '2026-11-30')).toEqual([]);
    const h = await setup('2026-12-18');
    await life(h, { kind: 'subscription', name: '음악', amountMinor: 10_900, cycle: 'monthly', dates: { nextPaymentDate: '2026-12-20', startDate: '2026-12-01' } });
    const r = await report(h, 'month', '2026-12');
    const s = sec(r, 'subscriptions');
    expect(val(s, '결제 예정 합계(KRW)')).toBe('10,900원');
    expect(s.rows[0]!.prev).toBe(NO_DATA);
    expect(s.notes.join(' ')).toContain('판단하지 않아요');
    expect(JSON.stringify(r)).not.toMatch(/미사용|안 쓰는 구독/);
  });

  it('고정비: 이번 달 예상과 지난달 확정, 분류 자료가 한쪽뿐이면 원인을 지어내지 않는다 → 다음 달엔 분류별 변화', async () => {
    const h = await setup('2026-12-18');
    const f = sec(await report(h, 'month', '2026-12'), 'fixedcost');
    expect(f.rows[0]).toMatchObject({ label: '합계(예상)', value: '438,080원', prev: '382,890원', delta: '+55,190원' });
    expect(f.notes.join(' ')).toContain('확인할 수 없어요');
    expect(f.prevCoverage.state).toBe('partial');
    expect(sec(await report(h, 'month', '2026-10'), 'fixedcost').coverage.note).toContain('모은 적이 없어');
  });

  it('진행 중·미래 기간, 분모 0, 화면에 보인 그대로 내보내기, 대화', async () => {
    const h = await setup('2026-12-18');
    expect((await h.request('GET', '/api/reports?kind=month&period=2027-01')).status).toBe(409);
    expect((await h.request('GET', '/api/reports?kind=month&period=2026-13')).status).toBe(400);
    const r = await report(h, 'month', '2026-12');
    expect(r.inProgress).toBe(true);
    expect(val(sec(r, 'tasks'), '완료율')).toBe(NO_DATA);
    expect(val(sec(r, 'automation'), '실행 성공률')).toBe(NO_DATA);
    const md = reportMarkdown(r);
    expect(md).toContain('# 2026년 12월 보고서');
    for (const s of r.sections) expect(md).toContain(coverageText(s.coverage));
    const t = answerText(await h.chat('지난달 보고서 보여줘'));
    expect(t).toContain('2026년 11월 보고서');
    expect(t).toContain('자료 없음');
    expect(answerText(await h.chat('올해 결산 보여줘'))).toContain('2026년 보고서(진행 중)');
    const now = D('2026-03-02');
    expect(reportPeriodKo('11월 보고서', now)).toEqual({ kind: 'month', period: '2025-11' });
    expect(reportPeriodKo('작년 보고서', now)).toEqual({ kind: 'year', period: '2025' });
    expect(reportPeriodKo('지난달 보고서', D('2026-01-31'))).toEqual({ kind: 'month', period: '2025-12' });
    expect(h.fetchCalls).toHaveLength(0);
  });
});
