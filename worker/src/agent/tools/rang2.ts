// Rang 2.0 도구: 오늘의 계획·실행 추적·변화·루틴·여러 자료 조사. 기존 도구 이름은 registry.ts 에 그대로 있다.
import { z } from 'zod';
import { EXECUTION_STATUS_LABEL, ROUTINE_ACTION_LABEL, type SourceChip } from '../../../../shared/types';
import { pokeAgenda } from '../../agenda/Agenda';
import { kstParts } from '../../lib/time';
import { similarity } from '../../memory/memory2';
import { dailyPlan, planText } from '../../plan/dailyPlan';
import { memoryCandidate, reportText, runResearch, urlsIn } from '../../research/compare';
import { createRoutine, deleteRoutine, getRoutine, listRoutines, RoutineError, updateRoutine } from '../../routines/engine';
import { parseRoutineKo, scheduleText } from '../../routines/schedule';
import { listChanges } from '../../watch/store';
import { listExecutions, workflowList } from '../../workflows/tracker';
import type { Json } from '../vault';
import { reminderCancel } from './reminders';
import { say, type ToolContext, type ToolDef, type ToolOutput } from './types';

const when = (iso: string | null) => {
  if (!iso) return '-';
  const p = kstParts(new Date(iso));
  return `${p.m}/${p.d} ${String(p.h).padStart(2, '0')}:${String(p.min).padStart(2, '0')}`;
};

// ---------------- A0: 오늘의 실행 계획 ----------------
const planArgs = z.object({ range: z.enum(['today', 'week']).optional() });
export const dailyPlanTool: ToolDef<z.infer<typeof planArgs>> = {
  name: 'daily_plan',
  label: '오늘의 계획',
  description: '오늘(또는 이번 주) 할 일·일정·놓치기 쉬운 일·확인 필요 항목을 우선순위로 정리',
  risk: 'A0',
  external: false,
  input: planArgs,
  parameters: { type: 'object', properties: { range: { type: 'string', enum: ['today', 'week'] } } },
  async run(ctx, args): Promise<ToolOutput> {
    const range = args.range ?? (/이번\s*주|주간|일주일/.test(ctx.userText) ? 'week' : 'today');
    const plan = await dailyPlan(ctx.env, ctx.deps, range);
    const sources: SourceChip[] = [{ label: '작업함', href: '/tasks' }];
    if (plan.sources.some((s) => s.key === 'calendar' && s.state === 'ok')) sources.push({ label: 'Google 캘린더', href: 'https://calendar.google.com/' });
    return {
      facts: { summary: plan.summary, items: plan.items.slice(0, 20).map((i) => ({ section: i.section, title: i.title, detail: i.detail })), sources: plan.sources.map((s) => ({ label: s.label, state: s.state })) } as unknown as Json,
      sensitive: ['items[].title', 'items[].detail'],
      text: planText(plan),
      sources,
      alert: plan.items.some((i) => i.section === 'top' && i.score >= 85) || plan.sources.some((s) => s.state === 'missing'),
    };
  },
};

// ---------------- A0: 실행 결과 ----------------
export const workflowStatus: ToolDef = {
  name: 'workflow_status',
  label: '실행 결과',
  description: '랭이 요청한 GitHub 자동화 실행의 진행 상태·결과(최근 순)',
  risk: 'A0',
  external: false,
  input: z.object({}).strict(),
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  async run(ctx): Promise<ToolOutput> {
    const all = await listExecutions(ctx.env, 20);
    const named = workflowList(ctx.env).filter((w) => ctx.userText.includes(w.label) || new RegExp(w.key, 'i').test(ctx.userText));
    const list = named.length ? all.filter((e) => named.some((w) => w.key === e.workflowId)) : all;
    if (!list.length) return { facts: { count: 0 }, sensitive: [], text: say(ctx, '랭이 요청한 자동화 실행 기록이 아직 없어요.', '내가 요청한 자동화 실행 기록이 아직 없어.'), sources: [{ label: '작업함·실행 기록', href: '/tasks' }] };
    const top = list.slice(0, 5);
    const lines = top.map((e) => `— ${when(e.requestedAt)} ${e.workflowName}: ${EXECUTION_STATUS_LABEL[e.status]}${e.error ? ` · ${e.error}` : ''}`);
    const sources: SourceChip[] = [{ label: '작업함·실행 기록', href: '/tasks' }];
    for (const e of top) if (e.runUrl) sources.push({ label: `GitHub·${e.workflowName} 실행`, href: e.runUrl });
    const failed = top.some((e) => ['failed', 'timed_out', 'unknown'].includes(e.status));
    return {
      facts: { executions: top.map((e) => ({ name: e.workflowName, status: e.status, requestedAt: e.requestedAt, error: e.error })) },
      sensitive: [],
      text: [say(ctx, '최근 실행 결과예요.', '최근 실행 결과야.'), ...lines, failed ? say(ctx, '실패한 건 “다시 실행해 줘”라고 하면 승인 카드로 다시 돌릴 수 있어요.', '실패한 건 “다시 실행해 줘”라고 하면 승인 카드로 다시 돌릴 수 있어.') : ''].filter(Boolean).join('\n'),
      sources: sources.slice(0, 5),
      alert: failed,
    };
  },
};

// ---------------- A0: 최근 변화 ----------------
export const changesRecent: ToolDef = {
  name: 'changes_recent',
  label: '최근 변화',
  description: '최근 감지된 중요한 변화(자동화 실패·결제 변동·마감 임박·연결 문제 등)',
  risk: 'A0',
  external: false,
  input: z.object({}).strict(),
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  async run(ctx): Promise<ToolOutput> {
    const now = ctx.deps.now();
    const list = (await listChanges(ctx.env.DB, { sinceIso: new Date(now.getTime() - 48 * 3600_000).toISOString(), limit: 20 })).filter((c) => c.severity !== 'info');
    if (!list.length) return { facts: { count: 0 }, sensitive: [], text: say(ctx, '최근 이틀 동안 감지된 중요한 변화는 없어요.', '최근 이틀 동안 중요한 변화는 없어.'), sources: [{ label: '작업함·변화 기록', href: '/tasks' }] };
    const crit = list.filter((c) => c.severity === 'critical');
    const lines = list.slice(0, 8).map((c) => `— ${when(c.detectedAt)} ${c.severity === 'critical' ? '[중요] ' : ''}${c.title}${c.acknowledgedAt ? ' (확인함)' : ''}`);
    return {
      facts: { count: list.length, critical: crit.length, changes: list.slice(0, 8).map((c) => ({ title: c.title, severity: c.severity, at: c.detectedAt })) },
      sensitive: ['changes[].title'],
      text: [say(ctx, `최근 이틀 변화 ${list.length}건${crit.length ? `, 중요 ${crit.length}건` : ''}이에요.`, `최근 이틀 변화 ${list.length}건${crit.length ? `, 중요 ${crit.length}건` : ''}.`), ...lines].join('\n'),
      sources: [{ label: '작업함·변화 기록', href: '/tasks' }, ...list.filter((c) => c.href).slice(0, 2).map((c) => ({ label: c.title.slice(0, 30), href: c.href }))],
      alert: crit.some((c) => !c.acknowledgedAt),
    };
  },
};

// ---------------- 루틴 ----------------
async function findRoutine(ctx: ToolContext, query: string) {
  const list = await listRoutines(ctx.env.DB);
  const q = query.replace(/(루틴|반복\s*알림|좀|해\s*줘|해줘|멈춰|중지|일시\s*정지|재개|다시\s*시작|켜|꺼|삭제|지워|없애|건너뛰|다음\s*번|이번|만)/g, ' ').replace(/\s+/g, ' ').trim();
  if (list.length === 1 && !q) return { hit: list[0]!, many: [] };
  const scored = list.map((r) => ({ r, s: q && (r.title.includes(q) || q.includes(r.title)) ? 1 : Math.max(similarity(r.title, q), similarity(`${r.scheduleText} ${r.title}`, q)) })).filter((x) => x.s >= 0.35);
  scored.sort((a, b) => b.s - a.s);
  if (!scored.length) return { hit: null, many: list.slice(0, 5) };
  if (scored.length === 1 || scored[0]!.s - scored[1]!.s >= 0.25) return { hit: scored[0]!.r, many: [] };
  return { hit: null, many: scored.slice(0, 5).map((x) => x.r) };
}

const routineCreateArgs = z.object({
  text: z.string().min(2).max(200),
  // plan 이 확정한 값
  title: z.string().max(60).optional(),
  action: z.string().max(40).optional(),
  message: z.string().max(120).nullable().optional(),
  schedule: z.record(z.string(), z.unknown()).optional(),
});
export const routineCreate: ToolDef<z.infer<typeof routineCreateArgs>> = {
  name: 'routine_create',
  label: '루틴 등록',
  description: '반복 루틴 만들기(예: 매일 오전 7시에 오늘 할 일 정리, 평일 6시에 퇴근 알림). 나에게 알리는 일만 한다. text 는 사용자 말 그대로',
  risk: 'A1',
  // 반복해서 알림 한도를 쓰므로 등록 전에 한 번 확인받는다
  external: true,
  input: routineCreateArgs,
  parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  plan(ctx, args) {
    const p = parseRoutineKo(args.text, ctx.deps.now());
    if (!p) return { title: '루틴 등록', what: '', where: '', reversible: '', refuse: say(ctx, '언제 반복할지 이해하지 못했어요. 예: 매일 오전 7시, 평일 퇴근 시간, 매월 마지막 금요일, 2시간마다(30분 이상)', '언제 반복할지 못 알아들었어. 예: 매일 오전 7시, 평일 퇴근 시간, 매월 마지막 금요일, 2시간마다') };
    return {
      title: `루틴: ${p.title}`,
      ask: say(ctx, `“${p.title}” 루틴을 ${scheduleText(p.schedule)}에 돌릴까요? 승인하면 시작할게요.`, `“${p.title}” 루틴을 ${scheduleText(p.schedule)}에 돌릴까? 승인하면 시작할게.`),
      what: `${scheduleText(p.schedule)} · ${ROUTINE_ACTION_LABEL[p.action]}${p.message ? ` “${p.message}”` : ''}`,
      where: '나에게만(웹 푸시·카톡 나에게 보내기)',
      reversible: '설정 → 루틴에서 멈추거나 지울 수 있음',
      resolvedArgs: { text: args.text, title: p.title, action: p.action, message: p.message, schedule: p.schedule as unknown as Record<string, unknown> },
    };
  },
  async run(ctx, args): Promise<ToolOutput> {
    const p = args.schedule && args.title && args.action ? { title: args.title, action: args.action, message: args.message ?? null, schedule: args.schedule } : parseRoutineKo(args.text, ctx.deps.now());
    if (!p) return { facts: { ok: false }, sensitive: [], text: say(ctx, '언제 반복할지 이해하지 못해 만들지 않았어요.', '언제 반복할지 몰라서 안 만들었어.'), sources: [] };
    try {
      const r = await createRoutine(ctx.env.DB, ctx.deps.now(), p as Parameters<typeof createRoutine>[2]);
      await pokeAgenda(ctx.env).catch(() => undefined);
      return { facts: { ok: true, id: r.id, next: r.nextRunAt }, sensitive: [], text: say(ctx, `루틴을 만들었어요: ${r.scheduleText} · ${r.title}. 다음 실행 ${when(r.nextRunAt)}.`, `루틴 만들었어: ${r.scheduleText} · ${r.title}. 다음 실행 ${when(r.nextRunAt)}.`), sources: [{ label: '설정·루틴', href: '/settings' }] };
    } catch (err) {
      if (err instanceof RoutineError) return { facts: { ok: false }, sensitive: [], text: err.message, sources: [{ label: '설정·루틴', href: '/settings' }] };
      throw err;
    }
  },
};

export const routineList: ToolDef = {
  name: 'routine_list',
  label: '루틴 목록',
  description: '등록된 반복 루틴과 다음 실행 시각',
  risk: 'A0',
  external: false,
  input: z.object({}).strict(),
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  async run(ctx): Promise<ToolOutput> {
    const list = await listRoutines(ctx.env.DB);
    if (!list.length) return { facts: { count: 0 }, sensitive: [], text: say(ctx, '등록된 루틴이 없어요. 예: “매일 오전 7시에 오늘 할 일 정리해 줘”', '등록된 루틴이 없어. 예: “매일 오전 7시에 오늘 할 일 정리해 줘”'), sources: [{ label: '설정·루틴', href: '/settings' }] };
    return {
      facts: { routines: list.map((r) => ({ title: r.title, schedule: r.scheduleText, paused: r.paused, next: r.nextRunAt })) },
      sensitive: [],
      text: [say(ctx, `루틴 ${list.length}개예요.`, `루틴 ${list.length}개야.`), ...list.map((r) => `— ${r.title} · ${r.scheduleText} · ${r.paused ? '멈춤' : `다음 ${when(r.nextRunAt)}${r.skipNext ? '(건너뜀 예정)' : ''}`}`)].join('\n'),
      sources: [{ label: '설정·루틴', href: '/settings' }],
    };
  },
};

const manageArgs = z.object({ op: z.enum(['pause', 'resume', 'skip']), query: z.string().max(80) });
export const routineManage: ToolDef<z.infer<typeof manageArgs>> = {
  name: 'routine_manage',
  label: '루틴 관리',
  description: '루틴 멈추기(pause)·다시 켜기(resume)·다음 한 번 건너뛰기(skip)',
  risk: 'A1',
  external: false,
  input: manageArgs,
  parameters: { type: 'object', properties: { op: { type: 'string', enum: ['pause', 'resume', 'skip'] }, query: { type: 'string', description: '대상 루틴을 가리키는 말' } }, required: ['op', 'query'] },
  async run(ctx, args): Promise<ToolOutput> {
    const { hit, many } = await findRoutine(ctx, args.query);
    // "약 먹기 알림 꺼줘": 되풀이하는 루틴이 아니라 한 번짜리 알림일 수 있다
    if (!hit && !many.length && args.op === 'pause' && /(알림|알람)/.test(args.query) && !/(루틴|반복)/.test(args.query)) return await reminderCancel(ctx, args.query);
    if (!hit) return { facts: { ok: false }, sensitive: [], text: many.length ? say(ctx, `어떤 루틴인지 정해 주세요.\n${many.map((r) => `— ${r.title} · ${r.scheduleText}`).join('\n')}`, `어떤 루틴인지 정해 줘.\n${many.map((r) => `— ${r.title} · ${r.scheduleText}`).join('\n')}`) : say(ctx, '등록된 루틴이 없어요.', '등록된 루틴이 없어.'), sources: [{ label: '설정·루틴', href: '/settings' }] };
    const patch = args.op === 'pause' ? { paused: true } : args.op === 'resume' ? { paused: false } : { skipNext: true };
    const r = await updateRoutine(ctx.env.DB, ctx.deps.now(), hit.id, patch);
    await pokeAgenda(ctx.env).catch(() => undefined);
    const next = when(r?.nextRunAt ?? null);
    const [formal, casual] =
      args.op === 'pause' ? ['멈췄어요', '멈췄어'] : args.op === 'resume' ? [`다시 켰어요. 다음 실행 ${next}`, `다시 켰어. 다음 실행 ${next}`] : [`다음 한 번(${when(hit.nextRunAt)})은 건너뛸게요`, `다음 한 번(${when(hit.nextRunAt)})은 건너뛸게`];
    return { facts: { ok: true, id: hit.id }, sensitive: [], text: say(ctx, `“${hit.title}” 루틴을 ${formal}.`, `“${hit.title}” 루틴 ${casual}.`), sources: [{ label: '설정·루틴', href: '/settings' }] };
  },
};

const routineDeleteArgs = z.object({ query: z.string().max(80), id: z.string().max(60).optional() });
export const routineDelete: ToolDef<z.infer<typeof routineDeleteArgs>> = {
  name: 'routine_delete',
  label: '루틴 삭제',
  description: '루틴 지우기(승인 카드로 확인)',
  risk: 'A1',
  external: true,
  input: routineDeleteArgs,
  parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  async plan(ctx, args) {
    const { hit, many } = await findRoutine(ctx, args.query);
    if (!hit) return { title: '루틴 삭제', what: '', where: '', reversible: '', refuse: many.length ? say(ctx, `어떤 루틴인지 정해 주세요.\n${many.map((r) => `— ${r.title} · ${r.scheduleText}`).join('\n')}`, `어떤 루틴인지 정해 줘.\n${many.map((r) => `— ${r.title} · ${r.scheduleText}`).join('\n')}`) : say(ctx, '등록된 루틴이 없어요.', '등록된 루틴이 없어.') };
    return { title: `루틴 삭제: ${hit.title}`, what: `${hit.scheduleText} · ${hit.title}`, where: '랭(이 앱)', reversible: '지우면 되돌릴 수 없음(다시 만들면 됨)', resolvedArgs: { query: args.query, id: hit.id } };
  },
  async run(ctx, args): Promise<ToolOutput> {
    const r = args.id ? await getRoutine(ctx.env.DB, args.id) : null;
    if (!r) return { facts: { ok: false }, sensitive: [], text: say(ctx, '그 루틴은 이미 없어요.', '그 루틴 이미 없어.'), sources: [] };
    await deleteRoutine(ctx.env.DB, r.id);
    await pokeAgenda(ctx.env).catch(() => undefined);
    return { facts: { ok: true }, sensitive: [], text: say(ctx, `“${r.title}” 루틴을 지웠어요.`, `“${r.title}” 루틴 지웠어.`), sources: [{ label: '설정·루틴', href: '/settings' }] };
  },
};

// ---------------- A1: 여러 자료 조사·비교 ----------------
const compareArgs = z.object({ urls: z.array(z.string().max(2000)).max(10).optional(), topic: z.string().max(200).optional() });
export const researchCompare: ToolDef<z.infer<typeof compareArgs>> = {
  name: 'research_compare',
  label: '자료 조사',
  description: '사용자가 준 공개 URL 여러 개(최대 5개)를 읽어 공통·상충·새 정보를 비교한 보고서를 만든다. 웹 검색은 하지 않는다',
  risk: 'A1',
  external: false,
  input: compareArgs,
  parameters: { type: 'object', properties: { urls: { type: 'array', items: { type: 'string' } }, topic: { type: 'string' } } },
  async run(ctx, args): Promise<ToolOutput> {
    const urls = [...new Set([...(args.urls ?? []), ...urlsIn(ctx.userText)])];
    const topic = (args.topic ?? ctx.userText.replace(/https?:\/\/\S+/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 120) || '주어진 자료';
    if (!urls.length)
      return {
        facts: { ok: false, urls: 0 },
        sensitive: [],
        text: say(ctx, '랭은 웹 전체 검색을 하지 않아요(무료 검색 API가 없어요). 읽을 자료의 주소(URL)를 1~5개 붙여 주시면 모아서 비교해 드릴게요.', '난 웹 전체 검색은 안 해(무료 검색 API가 없어). 읽을 자료 주소(URL)를 1~5개 붙여 주면 모아서 비교해 줄게.'),
        sources: [],
      };
    const r = await runResearch(ctx.env, ctx.deps, { urls, topic, useAi: true });
    const cand = memoryCandidate(r);
    const sources: SourceChip[] = r.docs.map((d) => ({ label: `[${d.index}] ${(d.title ?? d.host).slice(0, 40)}`, href: d.finalUrl }));
    return {
      facts: {
        topic: r.topic,
        summary: r.summary,
        docs: r.docs.map((d) => ({ index: d.index, url: d.finalUrl, title: d.title, published: d.published, key: d.key })),
        common: r.common.map((c) => c.text),
        conflicts: r.conflicts.map((c) => `${c.a.text} ↔ ${c.b.text}`),
        ideas: r.ideas,
        failed: r.failed.map((f) => f.url),
      } as unknown as Json,
      sensitive: [],
      text: reportText(r),
      sources,
      events: cand ? [{ type: 'memory_confirm', kind: 'fact', text: cand, category: 'project', importance: 'normal', expiresAt: null, conflict: null }] : [],
      alert: r.docs.length === 0,
    };
  },
};

export const RANG2_TOOLS = [dailyPlanTool, workflowStatus, changesRecent, routineCreate, routineList, routineManage, routineDelete, researchCompare];
