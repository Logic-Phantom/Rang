// R50-05 프로젝트 관리: 프로젝트 ↔ 목표·저장소·자동화·HQ·배포·문서·다음 행동.
// 커밋·병합·테스트·배포·운영 확인은 각각 따로 기록한다(하나가 다른 것을 대신하지 않음).
// 이 앱이 확인할 수 없는 것(비공개 저장소, 로컬 미커밋 변경)은 확인할 수 없다고 적는다 — 지어내지 않는다.
import { PROJECT_EVENT_LABEL, PROJECT_STATUS_LABEL, type ProjectDocDto, type ProjectDto, type ProjectEventDto, type ProjectEventKind, type ProjectEventStatus, type ProjectOverviewDto, type ProjectSignal } from '../../../shared/projects';
import type { AppDeps, Env } from '../env';
import { all, first, run } from '../lib/db';
import { fmtKst, newId } from '../lib/time';
import { getGoal } from '../proactive/goals';
import { loadHq, type HqSnapshot } from '../connectors/hq';
import { getSources } from '../knowledge/knowledge';
import { workflowList } from '../workflows/tracker';

export const MAX_PROJECTS = 50;
export class ProjectError extends Error {}

interface Row {
  id: string;
  name: string;
  aliases: string;
  goal_id: string | null;
  repo: string | null;
  workflow_key: string | null;
  hq_key: string | null;
  deploy_url: string | null;
  docs_json: string;
  next_action: string | null;
  status: ProjectDto['status'];
  created_at: string;
  updated_at: string;
}
const toDto = (r: Row): ProjectDto => ({ id: r.id, name: r.name, aliases: JSON.parse(r.aliases) as string[], status: r.status, goalId: r.goal_id, repo: r.repo, workflowKey: r.workflow_key, hqKey: r.hq_key, deployUrl: r.deploy_url, docs: JSON.parse(r.docs_json) as ProjectDocDto[], nextAction: r.next_action, createdAt: r.created_at, updatedAt: r.updated_at });

export interface ProjectInput {
  name: string;
  aliases?: string[];
  goalId?: string | null;
  repo?: string | null;
  workflowKey?: string | null;
  hqKey?: string | null;
  deployUrl?: string | null;
  docs?: ProjectDocDto[];
  nextAction?: string | null;
  status?: ProjectDto['status'];
}

async function validate(env: Env, p: Partial<ProjectInput>) {
  if (p.goalId && !(await getGoal(env.DB, p.goalId))) throw new ProjectError('없는 목표예요.');
  if (p.workflowKey && !workflowList(env).some((w) => w.key === p.workflowKey)) throw new ProjectError(`허용 목록에 없는 자동화예요: ${p.workflowKey}`);
  if (p.repo && !/^[\w.-]+\/[\w.-]+$/.test(p.repo)) throw new ProjectError('저장소는 owner/name 형식으로 적어 주세요.');
  for (const u of [p.deployUrl, ...(p.docs ?? []).map((d) => d.url)]) if (u && !/^https:\/\//.test(u)) throw new ProjectError('주소는 https:// 로 시작해야 해요.');
}

export async function listProjects(env: Env): Promise<ProjectDto[]> {
  return (await all<Row>(env.DB, `SELECT * FROM projects ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, updated_at DESC`)).map(toDto);
}
export async function getProject(env: Env, id: string): Promise<ProjectDto | null> {
  const r = await first<Row>(env.DB, `SELECT * FROM projects WHERE id = ?`, id);
  return r ? toDto(r) : null;
}
export async function createProject(env: Env, now: Date, p: ProjectInput): Promise<ProjectDto> {
  await validate(env, p);
  const n = (await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM projects`))?.n ?? 0;
  if (n >= MAX_PROJECTS) throw new ProjectError(`프로젝트는 ${MAX_PROJECTS}개까지예요.`);
  if (await first(env.DB, `SELECT 1 FROM projects WHERE lower(name) = lower(?)`, p.name.trim())) throw new ProjectError('같은 이름의 프로젝트가 있어요.');
  const id = newId('pj');
  await run(
    env.DB,
    `INSERT INTO projects (id, name, aliases, goal_id, repo, workflow_key, hq_key, deploy_url, docs_json, next_action, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    p.name.trim().slice(0, 60),
    JSON.stringify((p.aliases ?? []).map((a) => a.trim()).filter(Boolean).slice(0, 8)),
    p.goalId ?? null,
    p.repo ?? null,
    p.workflowKey ?? null,
    p.hqKey ?? null,
    p.deployUrl ?? null,
    JSON.stringify((p.docs ?? []).slice(0, 10)),
    p.nextAction?.slice(0, 200) ?? null,
    p.status ?? 'active',
    now.toISOString(),
    now.toISOString(),
  );
  return (await getProject(env, id))!;
}
export async function updateProject(env: Env, now: Date, id: string, p: Partial<ProjectInput>): Promise<ProjectDto> {
  const cur = await getProject(env, id);
  if (!cur) throw new ProjectError('없는 프로젝트예요.');
  await validate(env, p);
  const m = { ...cur, ...Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) } as ProjectDto;
  await run(env.DB, `UPDATE projects SET name = ?, aliases = ?, goal_id = ?, repo = ?, workflow_key = ?, hq_key = ?, deploy_url = ?, docs_json = ?, next_action = ?, status = ?, updated_at = ? WHERE id = ?`, m.name.slice(0, 60), JSON.stringify(m.aliases.slice(0, 8)), m.goalId, m.repo, m.workflowKey, m.hqKey, m.deployUrl, JSON.stringify(m.docs.slice(0, 10)), m.nextAction?.slice(0, 200) ?? null, m.status, now.toISOString(), id);
  return (await getProject(env, id))!;
}
export async function deleteProject(env: Env, id: string): Promise<boolean> {
  await run(env.DB, `DELETE FROM project_events WHERE project_id = ?`, id);
  return (await run(env.DB, `DELETE FROM projects WHERE id = ?`, id)).meta.changes > 0;
}

export async function addProjectEvent(env: Env, now: Date, projectId: string, e: { kind: ProjectEventKind; status: ProjectEventStatus; ref?: string | null; detail?: string | null; at?: string | null }): Promise<ProjectEventDto> {
  if (!(await getProject(env, projectId))) throw new ProjectError('없는 프로젝트예요.');
  const at = e.at && e.at <= now.toISOString() ? e.at : now.toISOString();
  const id = newId('pe');
  await run(env.DB, `INSERT INTO project_events (id, project_id, kind, status, ref, detail, at) VALUES (?,?,?,?,?,?,?)`, id, projectId, e.kind, e.status, e.ref?.slice(0, 120) ?? null, e.detail?.slice(0, 300) ?? null, at);
  await run(env.DB, `UPDATE projects SET updated_at = ? WHERE id = ?`, now.toISOString(), projectId);
  return { id, kind: e.kind, status: e.status, ref: e.ref ?? null, detail: e.detail ?? null, at };
}
export async function deleteProjectEvent(env: Env, projectId: string, eventId: string): Promise<boolean> {
  return (await run(env.DB, `DELETE FROM project_events WHERE id = ? AND project_id = ?`, eventId, projectId)).meta.changes > 0;
}

const NONE = (label: string, detail: string): ProjectSignal => ({ label, status: 'unknown', at: null, detail, source: 'none' });

/** 한 프로젝트의 지금 상태(기록·자동화·HQ·목표를 모아서). hq 는 여러 프로젝트가 함께 쓰도록 넘겨받는다 */
export async function overview(env: Env, p: ProjectDto, hq: HqSnapshot, publicRepos: Set<string>): Promise<ProjectOverviewDto> {
  // 인수인계 메모(ref 'handoff:…')는 따로 보인다
  const events = await all<ProjectEventDto>(env.DB, `SELECT id, kind, status, ref, detail, at FROM project_events WHERE project_id = ? AND COALESCE(ref, '') NOT LIKE 'handoff:%' ORDER BY at DESC LIMIT 40`, p.id);
  // 오래된 프로젝트를 다시 열어도 종류별 마지막 기록을 찾도록 목록 한도와 따로 읽는다
  const last = await all<ProjectEventDto>(env.DB, `SELECT id, kind, status, ref, detail, MAX(at) AS at FROM project_events WHERE project_id = ? AND kind != 'note' GROUP BY kind`, p.id);
  const ok = await first<ProjectEventDto>(env.DB, `SELECT id, kind, status, ref, detail, at FROM project_events WHERE project_id = ? AND kind IN ('test','ops_check') AND status = 'ok' ORDER BY at DESC LIMIT 1`, p.id);
  const latest = (k: ProjectEventKind) => last.find((e) => e.kind === k) ?? null;
  const stage = (k: Exclude<ProjectEventKind, 'note'>): ProjectSignal => {
    const e = latest(k);
    return e ? { label: PROJECT_EVENT_LABEL[k], status: e.status, at: e.at, detail: [PROJECT_STATUS_LABEL[e.status], e.ref, e.detail].filter(Boolean).join(' · '), source: 'record' } : NONE(PROJECT_EVENT_LABEL[k], '기록 없음');
  };
  const stages = { commit: stage('commit'), merge: stage('merge'), test: stage('test'), deploy: stage('deploy'), ops_check: stage('ops_check') };

  let workflow: ProjectSignal | null = null;
  if (p.workflowKey) {
    const w = await first<{ status: string; updated_at: string; conclusion: string | null }>(env.DB, `SELECT status, updated_at, conclusion FROM workflow_executions WHERE workflow_id = ? ORDER BY updated_at DESC LIMIT 1`, p.workflowKey);
    const st: ProjectEventStatus = !w ? 'unknown' : w.status === 'completed' ? 'ok' : ['failed', 'timed_out', 'cancelled'].includes(w.status) ? 'failed' : w.status === 'unknown' ? 'unknown' : 'pending';
    workflow = w ? { label: '자동화', status: st, at: w.updated_at, detail: `${p.workflowKey} 최근 실행: ${w.status}`, source: 'workflow' } : NONE('자동화', `${p.workflowKey} 실행 기록 없음`);
  }
  let hqSig: ProjectSignal | null = null;
  if (p.hqKey) {
    if (!hq.available) hqSig = NONE('HQ', hq.reason ?? 'HQ 를 읽을 수 없어요');
    else {
      const h = hq.projects.find((x) => String(x.id) === p.hqKey || x.name === p.hqKey);
      hqSig = h ? { label: 'HQ', status: h.status === 'healthy' ? 'ok' : h.status === 'degraded' || h.status === 'down' ? 'failed' : 'unknown', at: hq.generatedAt, detail: `HQ: ${h.status}`, source: 'hq' } : NONE('HQ', `HQ 에 ${p.hqKey} 가 없어요`);
    }
  }
  let goal: ProjectOverviewDto['goal'] = null;
  if (p.goalId) {
    const g = await getGoal(env.DB, p.goalId);
    if (g) goal = { id: g.id, title: g.title, progress: g.progress ? `${g.progress.done}/${g.progress.total}(${g.progress.percent}%)` : null, nextAction: g.nextAction };
  }

  const dep = latest('deploy');
  const ops = latest('ops_check');
  const opsUnverified = !!dep && dep.status === 'ok' && (!ops || ops.at < dep.at || ops.status !== 'ok');

  const cannotVerify = ['로컬 미커밋 변경: 이 앱은 PC 작업 폴더를 읽지 않아 확인할 수 없어요.'];
  if (p.repo && !publicRepos.has(p.repo.toLowerCase())) cannotVerify.push(`저장소 ${p.repo}: 접근 권한이 없거나 비공개일 수 있어 커밋·병합 상태를 직접 확인하지 못해요(기록한 것만 보여요).`);
  if (!p.deployUrl && dep) cannotVerify.push('배포 주소가 없어 운영 상태를 연결하지 못했어요.');

  // 다음 행동: 규칙 순서(운영 미확인 → 실패한 테스트·배포 → 병합 후 미배포 → 자동화·HQ 문제 → 적어 둔 다음 행동 → 목표의 다음 단계)
  let recommend: ProjectOverviewDto['recommend'] = null;
  const test = latest('test');
  const merge = latest('merge');
  if (opsUnverified) recommend = { action: '운영 확인', why: `${fmtKst(new Date(dep!.at))} 배포 뒤 운영 확인 기록이 없어요${p.deployUrl ? ` — ${p.deployUrl}` : ''}` };
  else if (test?.status === 'failed') recommend = { action: '실패한 테스트 고치기', why: `${fmtKst(new Date(test.at))} 테스트 실패${test.detail ? ` — ${test.detail}` : ''}` };
  else if (dep?.status === 'failed') recommend = { action: '배포 실패 원인 확인', why: `${fmtKst(new Date(dep.at))} 배포 실패` };
  else if (merge?.status === 'ok' && (!dep || dep.at < merge.at)) recommend = { action: '배포(승인 후 직접)', why: `${fmtKst(new Date(merge.at))} 병합 뒤 배포 기록이 없어요` };
  else if (workflow?.status === 'failed') recommend = { action: '자동화 실패 확인', why: workflow.detail };
  else if (hqSig?.status === 'failed') recommend = { action: 'HQ 상태 확인', why: hqSig.detail };
  else if (p.nextAction) recommend = { action: p.nextAction, why: '적어 둔 다음 행동' };
  else if (goal?.nextAction) recommend = { action: goal.nextAction, why: `목표 “${goal.title}”의 다음 단계` };

  return { ...p, goal, stages, workflow, hq: hqSig, opsUnverified, cannotVerify, recommend, lastVerified: ok ? { label: PROJECT_EVENT_LABEL[ok.kind], at: ok.at, detail: [ok.ref, ok.detail].filter(Boolean).join(' · ') || null } : null, events };
}

export async function overviews(env: Env, deps: AppDeps, ids?: string[]): Promise<ProjectOverviewDto[]> {
  const ps = (await listProjects(env)).filter((p) => !ids || ids.includes(p.id));
  if (!ps.length) return [];
  const hq = ps.some((p) => p.hqKey) ? await loadHq(env, deps) : { available: false, reason: null, generatedAt: null, projects: [], openIncidents: [], recentPublications: [], expiringTokens: [] };
  const pub = new Set((await getSources(env).catch(() => ({ github: [] as string[] }))).github.map((g) => g.toLowerCase().replace(/^https:\/\/github\.com\//, '').replace(/\/$/, '')));
  return Promise.all(ps.map((p) => overview(env, p, hq, pub)));
}

/** 이름·별칭으로 찾기("랭 어디까지 했지?") */
export async function findProjectByText(env: Env, text: string): Promise<ProjectDto | null> {
  const t = text.toLowerCase().replace(/\s+/g, '');
  const ps = await listProjects(env);
  let best: ProjectDto | null = null;
  let len = 0;
  for (const p of ps)
    for (const n of [p.name, ...p.aliases]) {
      const k = n.toLowerCase().replace(/\s+/g, '');
      if (k && t.includes(k) && k.length > len) {
        best = p;
        len = k.length;
      }
    }
  return best;
}
