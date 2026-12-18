// R50-05 프로젝트 관리
import { describe, expect, it } from 'vitest';
import { answerText, createHarness } from '../helpers/harness';
import type { ProjectDto, ProjectOverviewDto } from '../../shared/projects';

const NOW = new Date('2026-12-18T01:00:00Z');
const WF = JSON.stringify([{ key: 'chiply', label: '칩플리', repo: 'Logic-Phantom/CHIPLY', workflow: 'daily.yml' }]);
const data = async <T>(r: Response | Promise<Response>) => ((await (await r).json()) as { data: T }).data;
type H = Awaited<ReturnType<typeof createHarness>>;
async function setup() {
  const h = await createHarness({ now: NOW, env: { APP_MODE: 'demo', RANG_WORKFLOWS: WF } });
  await h.login();
  return h;
}
const list = async (h: H) => (await data<{ items: ProjectOverviewDto[] }>(h.request('GET', '/api/projects'))).items;
const later = (h: H, min: number) => (h.clock.now = new Date(h.clock.now.getTime() + min * 60_000));

describe('R50-05 프로젝트 관리', () => {
  it('연결·검증: 목표·자동화·HQ·저장소·배포 주소·문서, 잘못된 값 거절', async () => {
    const h = await setup();
    expect((await h.request('POST', '/api/projects', { name: '랭', workflowKey: 'nope' })).status).toBe(409);
    expect((await h.request('POST', '/api/projects', { name: '랭', deployUrl: 'http://x' })).status).toBe(409);
    expect((await h.request('POST', '/api/projects', { name: '랭', repo: 'bad repo' })).status).toBe(409);
    const p = await data<ProjectDto>(h.request('POST', '/api/projects', { name: '랭', aliases: ['rang'], repo: 'LogicPhantom/Rang', workflowKey: 'chiply', hqKey: '16', deployUrl: 'https://rang.example.dev', docs: [{ title: '진행 기록', url: 'https://example.dev/progress' }], nextAction: 'R50-06 콘솔' }));
    expect((await h.request('POST', '/api/projects', { name: '랭' })).status).toBe(409);
    const o = (await list(h))[0]!;
    expect(o.hq).toMatchObject({ status: 'failed', detail: 'HQ: degraded' });
    expect(o.workflow).toMatchObject({ status: 'unknown', detail: 'chiply 실행 기록 없음' });
    expect(o.cannotVerify.join(' ')).toContain('로컬 미커밋 변경');
    expect(o.cannotVerify.join(' ')).toContain('비공개일 수 있어');
    expect(o.recommend).toMatchObject({ action: 'HQ 상태 확인' });
    expect(Object.values(o.stages).every((s) => s.status === 'unknown' && s.detail === '기록 없음')).toBe(true);
    await h.request('PATCH', `/api/projects/${p.id}`, { hqKey: null });
    expect((await list(h))[0]!.recommend).toEqual({ action: 'R50-06 콘솔', why: '적어 둔 다음 행동' });
  });

  it('커밋·병합·테스트·배포·운영 확인을 따로: 병합 후 미배포 → 배포 → 운영 미확인 → 확인', async () => {
    const h = await setup();
    const p = await data<ProjectDto>(h.request('POST', '/api/projects', { name: '랭' }));
    const ev = (kind: string, status: string, detail?: string) => h.request('POST', `/api/projects/${p.id}/events`, { kind, status, detail });
    await ev('test', 'failed', 'rang2 1건');
    expect((await list(h))[0]!.recommend?.action).toBe('실패한 테스트 고치기');
    later(h, 10);
    await ev('test', 'ok');
    later(h, 10);
    await ev('merge', 'ok');
    let o = (await list(h))[0]!;
    expect(o.recommend?.action).toBe('배포(승인 후 직접)');
    expect(o.stages.deploy.detail).toBe('기록 없음'); // 병합이 배포를 대신하지 않음
    later(h, 10);
    await ev('deploy', 'ok');
    o = (await list(h))[0]!;
    expect(o.opsUnverified).toBe(true);
    expect(o.cannotVerify.join(' ')).toContain('배포 주소가 없어');
    expect(answerText(await h.chat('운영 미확인만 보여줘'))).toContain('랭:');
    later(h, 10);
    await ev('ops_check', 'ok');
    expect((await list(h))[0]!.opsUnverified).toBe(false);
    expect(answerText(await h.chat('운영 미확인만 보여줘'))).toContain('없어요');
    // 미래 시각 기록은 지금으로
    const e = await data<{ at: string }>(h.request('POST', `/api/projects/${p.id}/events`, { kind: 'note', status: 'ok', at: '2030-01-01T00:00:00Z' }));
    expect(e.at).toBe(h.clock.now.toISOString());
  });

  it('대화: “랭 어디까지 했지?”·“다음 작업 추천해 줘”, 자동화 실패 반영, 없음·롤백', async () => {
    const h = await setup();
    expect(answerText(await h.chat('랭 어디까지 했지?'))).toContain('등록한 프로젝트가 없어요');
    const p = await data<ProjectDto>(h.request('POST', '/api/projects', { name: '랭', aliases: ['rang'], workflowKey: 'chiply' }));
    await data<ProjectDto>(h.request('POST', '/api/projects', { name: '칩플리', nextAction: '썸네일 개선' }));
    h.db.raw.prepare(`INSERT INTO workflow_executions (execution_id, workflow_id, workflow_name, workflow_file, repository, branch, status, requested_at, initiated_by, idempotency_key, created_at, updated_at) VALUES ('x1','chiply','칩플리','daily.yml','Logic-Phantom/CHIPLY','main','failed',?,'user_approval','k1',?,?)`).run(NOW.toISOString(), NOW.toISOString(), NOW.toISOString());
    const t = answerText(await h.chat('랭 어디까지 했지?'));
    expect(t).toContain('랭');
    expect(t).toContain('chiply 최근 실행: failed');
    expect(t).toContain('확인 불가');
    expect(t).not.toContain('썸네일');
    const n = answerText(await h.chat('다음 작업 추천해 줘'));
    expect(n.indexOf('자동화 실패 확인')).toBeGreaterThan(-1);
    expect(n).toContain('썸네일 개선');
    expect(n).toContain('승인');
    expect(h.db.count('tasks')).toBe(0); // 추천은 실행하지 않음
    expect((await h.request('DELETE', `/api/projects/${p.id}`)).status).toBe(200);
    await h.request('PUT', '/api/features/projects', { on: false });
    expect((await h.request('GET', '/api/projects')).status).toBe(404);
    expect(answerText(await h.chat('운영 미확인만 보여줘'))).toContain('꺼져 있어요');
  });
});
