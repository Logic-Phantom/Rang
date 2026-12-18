// R50-05 대화 도구: "랭 어디까지 했지?", "운영 미확인만 보여줘", "다음 작업 추천해 줘"(모두 읽기 A0)
import { z } from 'zod';
import type { ProjectOverviewDto } from '../../../../shared/projects';
import { featureOn } from '../../lib/features';
import { fmtKst } from '../../lib/time';
import { findProjectByText, overviews } from '../../projects/engine';
import { say, type ToolContext, type ToolDef, type ToolOutput } from './types';

const CHIP = { label: '작업함·프로젝트', href: '/tasks#projects' };
const OFF = (ctx: ToolContext): ToolOutput => ({ facts: { off: true }, sensitive: [], text: say(ctx, '프로젝트 관리가 꺼져 있어요(마이그레이션 0011 또는 롤백 플래그).', '프로젝트 관리가 꺼져 있어.'), sources: [] });
const EMPTY = (ctx: ToolContext): ToolOutput => ({ facts: { count: 0 }, sensitive: [], text: say(ctx, '등록한 프로젝트가 없어요. 작업함의 프로젝트에서 이름·저장소·자동화·배포 주소를 연결해 주세요.', '등록한 프로젝트가 없어. 작업함에서 먼저 연결해 줘.'), sources: [CHIP] });

function describe(o: ProjectOverviewDto): string {
  const s = Object.values(o.stages)
    .map((x) => `${x.label} ${x.status === 'unknown' && !x.at ? '기록 없음' : `${x.detail}${x.at ? `(${fmtKst(new Date(x.at))})` : ''}`}`)
    .join(' / ');
  return [
    `${o.name}${o.status !== 'active' ? `(${o.status === 'paused' ? '멈춤' : '끝남'})` : ''}`,
    o.goal ? `목표: ${o.goal.title}${o.goal.progress ? ` ${o.goal.progress}` : ''}` : null,
    s,
    o.workflow ? `${o.workflow.detail}` : null,
    o.hq ? o.hq.detail : null,
    o.opsUnverified ? '운영 미확인: 배포 뒤 운영 확인 기록이 없어요' : null,
    o.recommend ? `다음: ${o.recommend.action} — ${o.recommend.why}` : '다음: 정해 둔 다음 행동이 없어요',
    `확인 불가: ${o.cannotVerify.join(' ')}`,
  ]
    .filter(Boolean)
    .join('\n');
}

const textArgs = z.object({ text: z.string().max(200).optional() }).strict();
export const projectStatus: ToolDef<z.infer<typeof textArgs>> = {
  name: 'project_status',
  label: '프로젝트 진행',
  description: '프로젝트가 어디까지 왔는지(커밋·병합·테스트·배포·운영 확인을 따로) 보여 준다',
  risk: 'A0',
  external: false,
  input: textArgs,
  parameters: { type: 'object', properties: { text: { type: 'string' } } },
  async run(ctx, a): Promise<ToolOutput> {
    if (!(await featureOn(ctx.env.DB, 'projects'))) return OFF(ctx);
    // 원문 먼저: 정규화가 앞의 "랭"(호출어)을 지우므로 프로젝트 이름 "랭"은 원문에서만 보인다
    const p = (await findProjectByText(ctx.env, ctx.userText)) ?? (a.text ? await findProjectByText(ctx.env, a.text) : null);
    const os = await overviews(ctx.env, ctx.deps, p ? [p.id] : undefined);
    if (!os.length) return EMPTY(ctx);
    const list = p ? os : os.filter((o) => o.status === 'active');
    return { facts: { count: list.length, project: p?.name ?? null }, sensitive: [], text: (p ? '' : say(ctx, '어느 프로젝트인지 이름이 없어 진행 중인 것을 모두 보여 드려요.\n', '진행 중인 걸 다 보여 줄게.\n')) + list.map(describe).join('\n\n'), sources: [CHIP] };
  },
};

const noArgs = z.object({}).strict();
export const projectUnverified: ToolDef<z.infer<typeof noArgs>> = {
  name: 'project_unverified',
  label: '운영 미확인',
  description: '배포 뒤 운영 확인이 없는 프로젝트만 보여 준다',
  risk: 'A0',
  external: false,
  input: noArgs,
  parameters: { type: 'object', properties: {} },
  async run(ctx): Promise<ToolOutput> {
    if (!(await featureOn(ctx.env.DB, 'projects'))) return OFF(ctx);
    const os = await overviews(ctx.env, ctx.deps);
    if (!os.length) return EMPTY(ctx);
    const xs = os.filter((o) => o.opsUnverified);
    return { facts: { count: xs.length }, sensitive: [], text: xs.length ? xs.map((o) => `— ${o.name}: ${fmtKst(new Date(o.stages.deploy.at!))} 배포, 운영 확인 ${o.stages.ops_check.at ? `${fmtKst(new Date(o.stages.ops_check.at))}(${o.stages.ops_check.detail}, 배포보다 앞섬)` : '기록 없음'}`).join('\n') : say(ctx, '운영 미확인 프로젝트가 없어요(배포 기록이 있는 것 기준).', '운영 미확인은 없어.'), sources: [CHIP] };
  },
};

export const projectNext: ToolDef<z.infer<typeof noArgs>> = {
  name: 'project_next',
  label: '다음 작업 추천',
  description: '프로젝트별 상태로 다음 작업을 추천한다(실행은 하지 않음)',
  risk: 'A0',
  external: false,
  input: noArgs,
  parameters: { type: 'object', properties: {} },
  async run(ctx): Promise<ToolOutput> {
    if (!(await featureOn(ctx.env.DB, 'projects'))) return OFF(ctx);
    const os = (await overviews(ctx.env, ctx.deps)).filter((o) => o.status === 'active');
    if (!os.length) return EMPTY(ctx);
    const rank = (o: ProjectOverviewDto) => (o.opsUnverified ? 0 : o.recommend?.action.includes('테스트') || o.recommend?.action.includes('실패') ? 1 : o.recommend?.action.startsWith('배포') ? 2 : o.recommend ? 3 : 9);
    const xs = os.filter((o) => o.recommend).sort((a, b) => rank(a) - rank(b));
    if (!xs.length) return { facts: { count: 0 }, sensitive: [], text: say(ctx, '추천할 근거가 없어요. 프로젝트에 다음 행동이나 목표를 연결해 주세요.', '추천할 근거가 없어.'), sources: [CHIP] };
    return { facts: { count: xs.length }, sensitive: [], text: xs.slice(0, 3).map((o, i) => `${i + 1}. ${o.name}: ${o.recommend!.action} — ${o.recommend!.why}`).join('\n') + say(ctx, '\n배포·병합·재실행은 추천일 뿐이고, 하려면 따로 승인해야 해요.', '\n배포·병합은 따로 승인해야 해.'), sources: [CHIP] };
  },
};

export const PROJECT_TOOLS = [projectStatus, projectUnverified, projectNext];
