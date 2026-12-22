// 랭 → Claude 맡기기 도구(DECISIONS D-28).
// - claude_ask(A2): 웹 검색·읽기만. claude_browse(A3): 실제 크롬(로그인된 상태)으로 읽기·찾기.
// - PC 러너가 켜져 있으면 승인 카드 + "claude.ai 에서 바로 묻기" 링크. 꺼져 있으면 웹 조사는 Claude 클라우드(루틴)로, 그것도 안 되면 링크만.
// - claude_result(A0): 맡긴 일의 결과를 보여 준다.
import { egress } from '../../privacy/policy';
import { z } from 'zod';
import type { ChatEvent, SourceChip } from '../../../../shared/types';
import { claudeTarget, enqueueCloudJob, routineStatus, RoutineUnavailable } from '../../claude/routine';
import { claudeAskUrl, enqueueJob, getJob, listJobs, runnerOnline, RunnerPrivacyBlocked, wantsChrome, type ClaudeMode } from '../../claude/jobs';
import type { Json } from '../vault';
import { say, type ApprovalPlan, type ToolContext, type ToolDef, type ToolOutput } from './types';

const args = z.object({ prompt: z.string().min(2).max(1500) });
type Args = z.infer<typeof args>;

/** 맡길 질문: 앞의 부르는 말("클로드한테", "랭")만 떼고 사용자가 한 말 그대로 */
export function claudePrompt(text: string): string {
  return text
    .replace(/^\s*(랭(아|야)?|rang)[\s,]*/i, '')
    .replace(/(클로드|claude)\s*(한테|에게|로|가|이|야)?\s*/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function askLinkEvent(prompt: string): ChatEvent {
  return {
    type: 'handoff',
    title: 'claude.ai 에서 바로 묻기',
    lead: '기다리지 않고 지금 claude.ai 에서 물어볼 수 있어요.',
    links: [{ label: 'Claude 에게 묻기', href: claudeAskUrl(prompt) }],
    checklist: ['질문이 채워진 채 열려요. 보내기는 직접 누르세요', '결과는 랭으로 돌아오지 않아요'],
  };
}

function makeTool(name: 'claude_ask' | 'claude_browse', mode: ClaudeMode): ToolDef<Args> {
  const chrome = mode === 'chrome';
  return {
    name,
    label: chrome ? 'Claude · 크롬' : 'Claude · 웹',
    description: chrome
      ? '사용자 PC 의 Claude Code 가 실제 크롬(로그인된 상태)으로 페이지를 읽고 찾아 결과를 돌려준다. 읽기·찾기만(구매·입력·로그인·보내기 안 함)'
      : '사용자 PC 의 Claude Code 가 웹 검색·페이지 읽기로 찾아 요약과 출처를 돌려준다. 랭이 가진 데이터로 답할 수 없는 검색·조사·최신 정보',
    risk: chrome ? 'A3' : 'A2',
    external: true,
    input: args,
    parameters: { type: 'object', properties: { prompt: { type: 'string', description: '맡길 질문(사용자가 한 말 그대로)' } }, required: ['prompt'] },
    async plan(ctx: ToolContext, a: Args): Promise<ApprovalPlan> {
      const prompt = claudePrompt(a.prompt) || a.prompt;
      const link = askLinkEvent(prompt);
      const target = await claudeTarget(ctx.env, ctx.deps.now(), mode);
      if (!target) {
        const st = await runnerOnline(ctx.env, ctx.deps.now());
        const cloud = chrome ? null : await routineStatus(ctx.env, ctx.deps.now());
        const used = cloud?.enabled ? say(ctx, ` 오늘 클라우드에 맡길 수 있는 ${cloud.limit}번도 다 썼어요.`, ` 오늘 클라우드에 맡길 수 있는 ${cloud.limit}번도 다 썼어.`) : '';
        const why = st.enabled ? say(ctx, 'PC 의 Claude 가 꺼져 있어서 맡기지 못해요.', 'PC 의 Claude 가 꺼져 있어서 못 맡겨.') : say(ctx, 'PC 의 Claude 는 아직 연결 전이에요.', 'PC 의 Claude 는 아직 연결 전이야.');
        return {
          title: 'Claude 에게 맡기기',
          what: '',
          where: '',
          reversible: '',
          refuse: `${why}${used} ${say(ctx, 'claude.ai 에서 바로 물어볼 수 있게 준비했어요.', 'claude.ai 에서 바로 물어볼 수 있게 준비했어.')}`,
          refuseEvents: [link],
          refuseSources: link.type === 'handoff' ? link.links : [],
        };
      }
      const cloudRun = target === 'cloud';
      const check = egress(cloudRun ? 'claude_routine' : 'pc_runner_approved', prompt);
      return {
        title: chrome ? 'Claude 에게 맡기기 · 크롬' : cloudRun ? 'Claude 에게 맡기기 · 클라우드' : 'Claude 에게 맡기기',
        what: `“${prompt.slice(0, 200)}” 찾아서 요약·출처로 돌려받기`,
        where: chrome ? '이 PC 의 Claude Code → 실제 크롬(로그인된 상태). 읽고 찾기만, 구매·입력·로그인·보내기 안 함' : cloudRun ? 'Claude 클라우드(내 구독) → 웹 검색·페이지 읽기만. PC 가 꺼져 있어도 됨' : '이 PC 의 Claude Code → 웹 검색·페이지 읽기만',
        reversible: '찾기만 해서 바꾸는 것 없음. 작업함에서 취소 가능',
        resolvedArgs: { prompt },
        events: [link],
        // 랭 4.1: 개인 자료가 섞인 요청은 카드조차 만들지 않는다(승인해도 보낼 수 없음)
        ...(check.allowed ? {} : { refuse: `${check.reason} 개인 자료는 랭 안에서만 처리해요.` }),
      };
    },
    async run(ctx: ToolContext, a: Args): Promise<ToolOutput> {
      let jobId: string;
      // 카드를 만든 뒤 PC 가 켜지거나 꺼졌을 수 있어 실행할 때 다시 고른다. 고를 곳이 없으면 지금처럼 PC 줄에 세운다(30분 안에 켜면 처리)
      const cloudRun = (await claudeTarget(ctx.env, ctx.deps.now(), mode)) === 'cloud';
      try {
        const input = { taskId: ctx.taskId ?? null, prompt: a.prompt };
        jobId = cloudRun ? await enqueueCloudJob(ctx.env, ctx.deps, input) : await enqueueJob(ctx.env, ctx.deps.now(), { ...input, mode });
      } catch (err) {
        if (err instanceof RoutineUnavailable) return { facts: { ok: false, refused: true }, sensitive: [], text: `${err.message} claude.ai 에서 바로 물어볼 수 있어요.`, sources: [], alert: true };
        if (err instanceof RunnerPrivacyBlocked) return { facts: { ok: false, refused: true }, sensitive: [], text: `${err.message} 개인 자료는 랭 안에서만 처리해요.`, sources: [], alert: true };
        throw err;
      }
      if (cloudRun) {
        const job = await getJob(ctx.env, jobId);
        if (job?.status === 'failed') return { facts: { ok: false, jobId }, sensitive: [], text: `${job.error}. claude.ai 에서 바로 물어볼 수 있어요.`, sources: [], alert: true };
        return {
          facts: { ok: true, pending: true, jobId },
          sensitive: [],
          text: say(ctx, 'Claude 클라우드에 맡겼어요. 끝나면 알려 드릴게요.', 'Claude 클라우드에 맡겼어. 끝나면 알려 줄게.'),
          sources: [{ label: '작업함', href: '/tasks' }],
        };
      }
      return {
        facts: { ok: true, pending: true, jobId },
        sensitive: [],
        text: say(ctx, 'PC 의 Claude 에게 맡겼어요. 끝나면 알려 드릴게요.', 'PC 의 Claude 에게 맡겼어. 끝나면 알려 줄게.'),
        sources: [{ label: '작업함', href: '/tasks' }],
      };
    },
  };
}

export const claudeAsk = makeTool('claude_ask', 'web');
export const claudeBrowse = makeTool('claude_browse', 'chrome');

/** 말에 맞는 맡기기 도구 */
export const claudeToolFor = (text: string) => (wantsChrome(text) ? 'claude_browse' : 'claude_ask');

export const claudeResult: ToolDef = {
  name: 'claude_result',
  label: 'Claude 결과',
  description: 'Claude(PC 또는 클라우드)에게 맡긴 일의 진행 상태와 결과(최근 순)',
  risk: 'A0',
  external: false,
  input: z.object({}).strict(),
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  async run(ctx): Promise<ToolOutput> {
    const jobs = await listJobs(ctx.env, 5);
    const sources: SourceChip[] = [{ label: '작업함', href: '/tasks' }];
    if (!jobs.length) return { facts: { count: 0 }, sensitive: [], text: say(ctx, 'Claude 에게 맡긴 일이 아직 없어요.', 'Claude 한테 맡긴 일이 아직 없어.'), sources };
    const latest = jobs[0]!;
    const waiting = jobs.filter((j) => j.status === 'queued' || j.status === 'running').length;
    const head = waiting ? say(ctx, `진행 중 ${waiting}개. `, `진행 중 ${waiting}개. `) : '';
    let text: string;
    if (latest.status === 'done' && latest.result) text = `${head}“${latest.prompt.slice(0, 60)}” 결과예요.\n\n${latest.result}`;
    else if (latest.status === 'queued' || latest.status === 'running')
      text = `${head}${say(ctx, `“${latest.prompt.slice(0, 60)}” 는 아직 찾는 중이에요.`, `“${latest.prompt.slice(0, 60)}” 는 아직 찾는 중이야.`)}`;
    else text = `${head}${say(ctx, `“${latest.prompt.slice(0, 60)}” 는 끝내지 못했어요: ${latest.error ?? '-'}`, `“${latest.prompt.slice(0, 60)}” 는 못 끝냈어: ${latest.error ?? '-'}`)}`;
    return {
      facts: { count: jobs.length, latest: { status: latest.status, prompt: latest.prompt, result: latest.result, error: latest.error } } as unknown as Json,
      sensitive: ['latest.prompt', 'latest.result'],
      text,
      sources: [...latest.sources, ...sources],
    };
  },
};

export const CLAUDE_TOOLS = [claudeAsk, claudeBrowse, claudeResult];
