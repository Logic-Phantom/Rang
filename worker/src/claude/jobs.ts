// 랭 → Claude 맡기기(DECISIONS D-28).
// 1) 바로: claude.ai 를 질문이 채워진 채 여는 링크(사용자의 Claude 구독, 추가 비용 0, 결과는 랭으로 안 돌아옴)
// 2) 맡기기: 승인 카드 → 줄(claude_jobs) → 사용자 PC 의 러너(scripts/claude-runner.mjs)가 가져가 Claude Code 로 처리 → 결과를 랭에 돌려줌
//    러너는 RANG_RUNNER_TOKEN 으로만 들어온다. PC 가 꺼져 있으면(90초 넘게 소식 없음) 웹 조사는 3)으로, 안 되면 1)만 안내한다.
// 3) 클라우드: PC 가 꺼져 있을 때 웹 조사를 Claude 루틴으로 보낸다(claude/routine.ts). 같은 표를 쓰되 executor='cloud' 이고 러너는 가져가지 않는다.
import { egress } from '../privacy/policy';
import type { ClaudeExecutor, ClaudeJobDto, ClaudeJobOrigin, ClaudeJobStatus, ClaudeMode, SourceChip } from '../../../shared/types';
import { addTaskEvent, setTaskStatus } from '../agent/repo';
import type { AppDeps, Env } from '../env';
import { all, first, run } from '../lib/db';
import { getSetting, putSetting } from '../lib/kv';
import { kstDay, newId } from '../lib/time';
import { notifyMe } from '../notify/notify';
import { sendAlert } from '../alerts/deliver';
import { timingSafeEqual } from '../security/crypto';

export type { ClaudeJobDto, ClaudeJobStatus, ClaudeMode };

export const RUNNER_SEEN_KEY = 'claude.runner_seen_at';
/** 러너가 이만큼 소식이 없으면 꺼진 것으로 본다(러너는 30초마다 묻는다) */
export const RUNNER_ONLINE_MS = 90_000;
/** 줄에 선 뒤 이 안에 아무도 가져가지 않으면 만료(PC 가 꺼졌거나 러너가 멈춤) */
export const QUEUE_TTL_MS = 30 * 60_000;
/** 가져간 뒤 이 안에 결과가 없으면 실패(러너가 죽음). 러너 쪽 제한(10분)보다 넉넉히 */
export const RUN_TTL_MS = 15 * 60_000;
/** 클라우드에 맡긴 뒤 이 안에 회신이 없으면 실패. 루틴은 시작이 늦을 수 있어 PC 보다 길게. 회신 토큰도 이때 만료된다 */
export const CLOUD_TTL_MS = 30 * 60_000;
export const RESULT_MAX = 6000;
/** PC 의 Claude 로그인이 만료됨: 러너가 살아 있어도 일을 맡기지 않는다(D-77) */
export const RUNNER_PROBLEM_KEY = 'claude.runner_problem';
/** 러너가 직접 알린 게 아니라 실패한 결과로 알았을 때, 이만큼 지나면 다시 맡겨 본다 */
const PROBLEM_RETRY_MS = 6 * 3600_000;
export const LOGIN_ERROR = /(failed to authenticate|oauth\s*(session|token)|please run \/login|not logged in|invalid authentication|authentication_error|로그인이? (만료|필요))/i;
interface RunnerProblem {
  why: 'login';
  at: string;
  /** report: 러너가 알림(풀렸다고 할 때까지). result: 실패한 결과로 짐작 */
  by: 'report' | 'result';
}
const KEEP_DAYS = 30;

export interface ClaudeJobRow {
  id: string;
  task_id: string | null;
  mode: ClaudeMode;
  prompt: string;
  status: ClaudeJobStatus;
  result_text: string | null;
  sources_json: string;
  error: string | null;
  created_at: string;
  claimed_at: string | null;
  finished_at: string | null;
  executor: ClaudeExecutor;
  session_url: string | null;
  origin: ClaudeJobOrigin;
  queue_expires_at: string | null;
}
export const jobDto = (r: ClaudeJobRow): ClaudeJobDto => ({
  id: r.id,
  taskId: r.task_id,
  mode: r.mode,
  prompt: r.prompt,
  status: r.status,
  result: r.result_text,
  sources: safeSources(r.sources_json),
  error: r.error,
  createdAt: r.created_at,
  finishedAt: r.finished_at,
  executor: r.executor,
  sessionUrl: r.session_url,
  origin: r.origin,
  waitUntil: r.status === 'queued' ? r.queue_expires_at : null,
  askUrl: claudeAskUrl(r.prompt),
});
function safeSources(json: string): SourceChip[] {
  try {
    return cleanSources(JSON.parse(json));
  } catch {
    return [];
  }
}

/** 바로 묻기 링크: claude.ai 새 대화에 질문을 채운다(보내지는 않는다). 사용자가 한 말만 넣는다 */
export function claudeAskUrl(prompt: string): string {
  // 랭 4.1: URL(브라우저 기록·Referer 에 남음)에는 개인 내용을 넣지 않는다 → 그런 요청이면 빈 새 대화만 연다
  const e = egress('url_query', prompt);
  return e.allowed ? `https://claude.ai/new?q=${encodeURIComponent(prompt.trim().slice(0, 1500))}` : 'https://claude.ai/new';
}

/** 크롬을 써야 하는 말인가: 실제 브라우저·로그인된 계정·특정 사이트 화면을 보라는 요청 */
export function wantsChrome(text: string): boolean {
  return /(크롬|브라우저|로그인\s*(된|한|해\s*둔)|내\s*계정|확장\s*(으로|프로그램)|화면\s*(보고|에서))/.test(text);
}

/** 러너 인증: Authorization: Bearer <RANG_RUNNER_TOKEN>. 토큰이 없으면 이 기능 전체를 끈다 */
export function runnerAuthorized(env: Env, header: string | null | undefined): boolean {
  const token = env.RANG_RUNNER_TOKEN;
  if (!token || token.length < 32 || !header?.startsWith('Bearer ')) return false;
  return timingSafeEqual(header.slice(7).trim(), token);
}

export async function runnerOnline(env: Env, now: Date): Promise<{ online: boolean; seenAt: string | null; enabled: boolean; problem: 'login' | null }> {
  const enabled = !!env.RANG_RUNNER_TOKEN;
  const seenAt = await getSetting<string | null>(env.DB, RUNNER_SEEN_KEY, null);
  const p = await getSetting<RunnerProblem | null>(env.DB, RUNNER_PROBLEM_KEY, null);
  const problem = p && (p.by === 'report' || now.getTime() - Date.parse(p.at) < PROBLEM_RETRY_MS) ? p.why : null;
  const online = enabled && !problem && !!seenAt && now.getTime() - new Date(seenAt).getTime() < RUNNER_ONLINE_MS;
  return { online, seenAt, enabled, problem };
}

/** PC 의 Claude 로그인 상태를 적는다. 만료는 한 번만 알리고, 풀리면 기록을 지운다 */
export async function setRunnerProblem(env: Env, deps: AppDeps, by: RunnerProblem['by'] | null): Promise<void> {
  const prev = await getSetting<RunnerProblem | null>(env.DB, RUNNER_PROBLEM_KEY, null);
  const now = deps.now();
  if (!by) {
    if (prev) await run(env.DB, `DELETE FROM settings WHERE key = ?`, RUNNER_PROBLEM_KEY);
    return;
  }
  if (prev?.by === 'report' && by === 'report') return;
  await putSetting(env.DB, RUNNER_PROBLEM_KEY, { why: 'login', at: now.toISOString(), by } satisfies RunnerProblem, now);
  if (prev) return;
  const body = 'PC 의 Claude 로그인이 만료됐어요. 그동안은 클라우드의 Claude 가 대신 답해요. PC 에서 다시 로그인하면 돼요.';
  await sendAlert(env, deps, { kind: 'claude', causeKey: `claude:login:${kstDay(now)}`, title: body }, () => notifyMe(env, deps, body, '/settings'));
}

/** 랭 4.1: PC 러너로 보내면 안 되는 내용(생활 자료·기억·금액·식별 번호) */
export class RunnerPrivacyBlocked extends Error {}

export async function enqueueJob(env: Env, now: Date, input: { taskId: string | null; mode: ClaudeMode; prompt: string }): Promise<string> {
  // 승인 카드를 거친 요청(taskId 있음)과 자동 질문을 다른 정책으로 본다
  const e = egress(input.taskId ? 'pc_runner_approved' : 'pc_runner', input.prompt);
  if (!e.allowed) throw new RunnerPrivacyBlocked(e.reason ?? '개인 자료가 있어 PC 러너로 보내지 않았어요.');
  input = { ...input, prompt: e.text };
  const id = newId('cj');
  await run(env.DB, `INSERT INTO claude_jobs (id, task_id, mode, prompt, status, created_at) VALUES (?,?,?,?, 'queued', ?)`, id, input.taskId, input.mode, input.prompt.slice(0, 1500), now.toISOString());
  return id;
}

/** 대화창이 결과를 기다리는 시간. 이 안에 끝난 대화 질문은 대화에 바로 답했으므로 따로 알리지 않는다 */
export const INLINE_WAIT_MS = 120_000;
/** 러너가 한 번 물을 때 서버가 일을 기다려 주는 최대 시간(롱 폴링) */
export const RUNNER_WAIT_MAX_S = 20;

export async function getJob(env: Env, id: string): Promise<ClaudeJobDto | null> {
  const r = await first<ClaudeJobRow>(env.DB, `SELECT * FROM claude_jobs WHERE id = ?`, id);
  return r ? jobDto(r) : null;
}

/** PC 가 가져가지 않은 대화 질문을 줄에서 뺀다(클라우드로 넘기려고). 그새 가져갔으면 false */
export async function withdrawJob(env: Env, now: Date, id: string): Promise<boolean> {
  return (await run(env.DB, `UPDATE claude_jobs SET status = 'cancelled', error = 'PC 가 가져가지 않아 클라우드로 넘김', finished_at = ? WHERE id = ? AND status = 'queued'`, now.toISOString(), id)).meta.changes > 0;
}

/** 지금 가져갈 수 있는 일. 작업함에서 맡긴 정독은 한 번에 하나씩만 → 쌓인 일이 많아도 대화 질문이 들어갈 자리가 남는다 */
const CLAIMABLE = `status = 'queued' AND executor = 'pc' AND (origin = 'chat' OR NOT EXISTS (SELECT 1 FROM claude_jobs r WHERE r.status = 'running' AND r.executor = 'pc' AND r.origin = 'capture'))`;

/** 줄에 선 일이 생길 때까지 기다렸다가 가져간다(최대 waitS 초, 1.5초마다 가볍게 확인). 러너가 30초씩 쉬지 않고 바로 받게 한다 */
export async function claimNextJobWaiting(env: Env, deps: AppDeps, waitS: number, sleep: (ms: number) => Promise<void>): Promise<ClaudeJobRow | null> {
  const job = await claimNextJob(env, deps);
  if (job || waitS <= 0) return job;
  const until = Date.now() + Math.min(waitS, RUNNER_WAIT_MAX_S) * 1000;
  while (Date.now() < until) {
    await sleep(1500);
    if (await first(env.DB, `SELECT 1 AS x FROM claude_jobs WHERE ${CLAIMABLE} LIMIT 1`)) return claimNextJob(env, deps);
  }
  return null;
}

/** 러너가 다음 일을 가져간다(대화에서 온 것 먼저, 그다음 오래된 순으로 하나, 원자적으로). 묻는 것 자체가 "켜져 있음" 신호 */
export async function claimNextJob(env: Env, deps: AppDeps): Promise<ClaudeJobRow | null> {
  const now = deps.now();
  await putSetting(env.DB, RUNNER_SEEN_KEY, now.toISOString(), now);
  await expireJobs(env, deps);
  for (let i = 0; i < 3; i++) {
    const next = await first<ClaudeJobRow>(env.DB, `SELECT * FROM claude_jobs WHERE ${CLAIMABLE} ORDER BY origin = 'capture', created_at LIMIT 1`);
    if (!next) return null;
    const claimed = (await run(env.DB, `UPDATE claude_jobs SET status = 'running', claimed_at = ? WHERE id = ? AND ${CLAIMABLE}`, now.toISOString(), next.id)).meta.changes > 0;
    if (claimed) {
      if (next.task_id) await addTaskEvent(env.DB, now, next.task_id, 'claimed', 'PC 의 Claude 가 시작함');
      return { ...next, status: 'running', claimed_at: now.toISOString() };
    }
  }
  return null;
}

/** https 링크만, 8개까지, 이름은 짧게 */
export function cleanSources(raw: unknown): SourceChip[] {
  if (!Array.isArray(raw)) return [];
  const out: SourceChip[] = [];
  for (const s of raw as { href?: unknown; label?: unknown }[]) {
    const href = typeof s?.href === 'string' ? s.href.trim() : '';
    if (!/^https:\/\/[^\s<>"]+$/i.test(href) || href.length > 2000) continue;
    let label = typeof s?.label === 'string' && s.label.trim() ? s.label.trim() : '';
    if (!label) {
      try {
        label = new URL(href).hostname.replace(/^www\./, '');
      } catch {
        continue;
      }
    }
    if (out.some((o) => o.href === href)) continue;
    out.push({ label: label.replace(/[\r\n]+/g, ' ').slice(0, 60), href });
    if (out.length >= 8) break;
  }
  return out;
}

/** 러너(또는 루틴 회신)가 결과를 돌려준다. 이미 끝났거나 만료·취소된 일은 받지 않는다(409). 회신 토큰은 상태와 한 문장으로 지워 한 번만 쓴다 */
export async function finishJob(
  env: Env,
  deps: AppDeps,
  id: string,
  input: { ok: boolean; text?: string; sources?: unknown; error?: string },
  executor: ClaudeExecutor = 'pc',
): Promise<'ok' | 'not_found' | 'conflict'> {
  const now = deps.now();
  const row = await first<ClaudeJobRow>(env.DB, `SELECT * FROM claude_jobs WHERE id = ? AND executor = ?`, id, executor);
  if (!row) return 'not_found';
  const text = (input.text ?? '').replace(/\r\n/g, '\n').trim().slice(0, RESULT_MAX);
  const sources = cleanSources(input.sources);
  const ok = input.ok && !!text;
  const status: ClaudeJobStatus = ok ? 'done' : 'failed';
  const error = ok ? null : (input.error || '결과가 비어 있음').slice(0, 300);
  const changed = (
    await run(
      env.DB,
      `UPDATE claude_jobs SET status = ?, result_text = ?, sources_json = ?, error = ?, finished_at = ?, callback_token_hash = NULL WHERE id = ? AND status = 'running'`,
      status,
      ok ? text : null,
      JSON.stringify(sources),
      error,
      now.toISOString(),
      id,
    )
  ).meta.changes;
  if (!changed) return 'conflict';
  if (executor === 'pc') {
    if (ok) await setRunnerProblem(env, deps, null);
    else if (LOGIN_ERROR.test(error ?? '')) await setRunnerProblem(env, deps, 'result');
  }
  const head = firstLine(text);
  if (row.task_id) {
    await setTaskStatus(env.DB, now, row.task_id, ok ? 'done' : 'failed', { jobId: id, sources: sources.length });
    await addTaskEvent(env.DB, now, row.task_id, ok ? 'done' : 'failed', ok ? `Claude 결과: ${head}` : `Claude 실패: ${error}`);
  }
  // 대화에서 바로 물은 것(task 없음)이 기다리는 시간 안에 끝났으면 대화에 이미 답했다
  const inlineAnswered = !row.task_id && row.origin === 'chat' && now.getTime() - Date.parse(row.created_at) <= INLINE_WAIT_MS;
  if (!inlineAnswered) {
    const body = ok ? `Claude 가 찾았어요: ${head}` : `Claude 작업 실패: ${error}`;
    await sendAlert(env, deps, { kind: 'claude', causeKey: `claude:${id}`, title: body.slice(0, 160) }, () => notifyMe(env, deps, body, '/tasks'));
  }
  return 'ok';
}

/** 대화창이 답을 받지 못한 채 끊겼으면(휴대폰 화면이 꺼짐 등) 알림으로 보낸다. 결과가 온 지 몇 초 뒤에 부른다 */
export async function notifyIfUnread(env: Env, deps: AppDeps, id: string): Promise<boolean> {
  const job = await first<ClaudeJobRow>(env.DB, `SELECT * FROM claude_jobs WHERE id = ? AND status = 'done' AND task_id IS NULL AND origin = 'chat'`, id);
  if (!job?.result_text || Date.parse(job.finished_at ?? '') - Date.parse(job.created_at) > INLINE_WAIT_MS) return false;
  const shown = await first(env.DB, `SELECT 1 AS x FROM conversation_turns WHERE role = 'rang' AND intent = 'claude' AND created_at >= ? AND instr(text, ?) > 0 LIMIT 1`, job.created_at, job.result_text.slice(0, 40));
  if (shown) return false;
  const body = `Claude 가 찾았어요: ${firstLine(job.result_text)}`;
  await sendAlert(env, deps, { kind: 'claude', causeKey: `claude:${id}`, title: body.slice(0, 160) }, () => notifyMe(env, deps, body, '/tasks'));
  return true;
}

export function firstLine(text: string): string {
  const line =
    text
      .split('\n')
      .map((l) => l.replace(/^[#>*\-\s]+/, '').trim())
      .find(Boolean) ?? '';
  return line.length > 80 ? `${line.slice(0, 80)}…` : line;
}

/** 오래 기다린 일·오래 걸린 일을 닫는다(PC 꺼짐·러너 멈춤). Agenda 와 러너 요청 때 부른다 */
export async function expireJobs(env: Env, deps: AppDeps): Promise<number> {
  const now = deps.now();
  const stale = await all<ClaudeJobRow>(
    env.DB,
    `SELECT * FROM claude_jobs WHERE (status = 'queued' AND queue_expires_at IS NULL AND created_at < ?) OR (status = 'queued' AND queue_expires_at <= ?) OR (status = 'running' AND executor = 'pc' AND claimed_at < ?) OR (status = 'running' AND executor = 'cloud' AND claimed_at < ?)`,
    new Date(now.getTime() - QUEUE_TTL_MS).toISOString(),
    now.toISOString(),
    new Date(now.getTime() - RUN_TTL_MS).toISOString(),
    new Date(now.getTime() - CLOUD_TTL_MS).toISOString(),
  );
  for (const j of stale) {
    const queued = j.status === 'queued';
    const why = j.executor === 'cloud' ? 'Claude 클라우드가 30분 안에 결과를 보내지 않음' : queued ? j.queue_expires_at ? 'PC 가 7일 동안 켜지지 않아 닫음' : 'PC 의 Claude 가 30분 안에 가져가지 않음(PC 꺼짐?)' : 'PC 의 Claude 가 15분 안에 끝내지 못함';
    const changed = (await run(env.DB, `UPDATE claude_jobs SET status = ?, error = ?, finished_at = ? WHERE id = ? AND status = ?`, queued ? 'expired' : 'failed', why, now.toISOString(), j.id, j.status)).meta.changes;
    if (!changed || (!j.task_id && j.origin === 'chat')) continue;
    if (j.task_id) {
      await setTaskStatus(env.DB, now, j.task_id, 'failed', { jobId: j.id });
      await addTaskEvent(env.DB, now, j.task_id, 'failed', why);
    }
    const body = `Claude 작업을 못 했어요: ${why}. 작업함에서 claude.ai 로 바로 물어볼 수 있어요.`;
    await sendAlert(env, deps, { kind: 'claude', causeKey: `claude:${j.id}`, title: body.slice(0, 160) }, () => notifyMe(env, deps, body, '/tasks'));
  }
  return stale.length;
}

/** Agenda: 다음에 만료를 확인할 시각(없으면 Infinity) */
export async function nextJobDeadline(env: Env): Promise<number> {
  const q = await first<{ t: string | null }>(env.DB, `SELECT MIN(created_at) AS t FROM claude_jobs WHERE status = 'queued' AND queue_expires_at IS NULL`);
  const w = await first<{ t: string | null }>(env.DB, `SELECT MIN(queue_expires_at) AS t FROM claude_jobs WHERE status = 'queued'`);
  const r = await first<{ t: string | null }>(env.DB, `SELECT MIN(claimed_at) AS t FROM claude_jobs WHERE status = 'running' AND executor = 'pc'`);
  const cl = await first<{ t: string | null }>(env.DB, `SELECT MIN(claimed_at) AS t FROM claude_jobs WHERE status = 'running' AND executor = 'cloud'`);
  const a = q?.t ? new Date(q.t).getTime() + QUEUE_TTL_MS : Infinity;
  const b = r?.t ? new Date(r.t).getTime() + RUN_TTL_MS : Infinity;
  const c = cl?.t ? new Date(cl.t).getTime() + CLOUD_TTL_MS : Infinity;
  const d = w?.t ? new Date(w.t).getTime() : Infinity;
  return Math.min(a, b, c, d) + 1000;
}

export async function listJobs(env: Env, limit = 20): Promise<ClaudeJobDto[]> {
  return (await all<ClaudeJobRow>(env.DB, `SELECT * FROM claude_jobs ORDER BY created_at DESC LIMIT ?`, limit)).map(jobDto);
}

/** 작업을 취소하면 줄에서도 뺀다(이미 시작했으면 러너가 끝내도 결과를 받지 않음) */
export async function cancelJobForTask(env: Env, now: Date, taskId: string): Promise<void> {
  await run(env.DB, `UPDATE claude_jobs SET status = 'cancelled', finished_at = ? WHERE task_id = ? AND status IN ('queued','running')`, now.toISOString(), taskId);
}

export async function pruneJobs(env: Env, now: Date): Promise<void> {
  await run(env.DB, `DELETE FROM claude_jobs WHERE status NOT IN ('queued','running') AND created_at < ?`, new Date(now.getTime() - KEEP_DAYS * 86_400_000).toISOString());
}
