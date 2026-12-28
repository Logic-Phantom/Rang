// 랭 → Claude 클라우드(루틴) 맡기기: PC 의 Claude 를 쓸 수 없을 때 질문과 웹 조사를 대신 한다(DECISIONS D-62, D-76).
// - 루틴 호출은 시작만 알려 주고 끝났는지는 알려 주지 않는다 → 작업마다 1회용 토큰을 만들어 회신 주소와 함께 보낸다(해시만 저장).
// - 호출에는 중복 방지 키가 없다 → 한 작업은 한 번만 부르고, 같은 질문이 진행 중이면 새로 부르지 않는다.
// - 기억·생활·금액·식별 번호는 보내지 않는다(privacy/policy 의 claude_routine). 승인 카드를 거쳤어도 같다.
// - 모델과 강도는 호출로 정할 수 없다. 루틴 설정에서 정한다(docs/CLAUDE_ROUTINE.md).
// 공식 문서(2026-12-22 확인): https://platform.claude.com/docs/en/api/claude-code/routines-fire , https://code.claude.com/docs/en/routines
import type { ClaudeJobOrigin } from '../../../shared/types';
import type { AppDeps, Env, FetchFn } from '../env';
import { first, run } from '../lib/db';
import { fromKst, kstParts, newId } from '../lib/time';
import { egress } from '../privacy/policy';
import { withContext, type Turn } from '../agent/ask';
import { randomToken, sha256Hex, timingSafeEqual } from '../security/crypto';
import { CLOUD_TTL_MS, runnerOnline, RunnerPrivacyBlocked, type ClaudeMode } from './jobs';

/** 랭이 스스로 두는 하루 상한. 공식 한도는 루틴마다 시간당 30회이고, 구독 사용량을 함께 쓴다 */
export const ROUTINE_DAILY_LIMIT = 30;
/** 회신 본문 상한(결과 6000자 + 출처 8개면 충분) */
export const CALLBACK_MAX_BYTES = 64 * 1024;
const FIRE_URL = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9]+\/fire$/;

/** 오늘(KST) 한도를 다 써서, 또는 설정이 없어서 클라우드로 보내지 못함 */
export class RoutineUnavailable extends Error {}

function kstDayStart(now: Date): Date {
  const p = kstParts(now);
  return fromKst(p.y, p.m, p.d);
}

const callbackBase = (env: Env) => (env.PUBLIC_BASE_URL?.startsWith('https://') ? env.PUBLIC_BASE_URL.replace(/\/$/, '') : null);

export function routineEnabled(env: Env): boolean {
  return env.APP_MODE === 'live' && !!env.CLAUDE_ROUTINE_TOKEN && FIRE_URL.test(env.CLAUDE_ROUTINE_FIRE_URL ?? '') && !!callbackBase(env);
}

export function routineLimit(env: Env): number {
  const n = Number(env.CLAUDE_ROUTINE_DAILY_LIMIT ?? ROUTINE_DAILY_LIMIT);
  return Number.isInteger(n) && n >= 0 ? n : ROUTINE_DAILY_LIMIT;
}

/** 오늘(KST) 남은 호출 수. 실패한 호출도 센다 */
export async function routineStatus(env: Env, now: Date): Promise<{ enabled: boolean; left: number; limit: number }> {
  const limit = routineLimit(env);
  if (!routineEnabled(env)) return { enabled: false, left: 0, limit };
  const n = (await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM claude_jobs WHERE executor = 'cloud' AND created_at >= ?`, kstDayStart(now).toISOString()))?.n ?? 0;
  return { enabled: true, left: Math.max(0, limit - n), limit };
}

export type ClaudeTarget = 'pc' | 'cloud' | null;
/** 지금 맡기면 누가 처리하나. PC 가 켜져 있으면 PC, 꺼져 있으면 웹 조사만 클라우드(크롬은 PC 필요) */
export async function claudeTarget(env: Env, now: Date, mode: ClaudeMode): Promise<ClaudeTarget> {
  if ((await runnerOnline(env, now)).online) return 'pc';
  if (mode === 'web' && (await routineStatus(env, now)).left > 0) return 'cloud';
  return null;
}

/** 이 질문을 맡길 수 있는 곳(앞에서부터 차례로). 막혔으면 이유 */
export async function claudeTargets(env: Env, now: Date, prompt: string): Promise<{ list: ('pc' | 'cloud')[]; blocked: string | null }> {
  const up: ('pc' | 'cloud')[] = [];
  if ((await runnerOnline(env, now)).online) up.push('pc');
  if ((await routineStatus(env, now)).left > 0) up.push('cloud');
  const checked = up.map((t) => ({ t, e: egress(t === 'pc' ? 'pc_runner' : 'claude_routine', prompt) }));
  return { list: checked.filter((x) => x.e.allowed).map((x) => x.t), blocked: checked.find((x) => !x.e.allowed)?.e.reason ?? null };
}

/** 루틴에 보내는 글. 저장된 프롬프트(docs/CLAUDE_ROUTINE.md)가 이 형식을 읽는다 */
export function routineText(input: { prompt: string; callbackUrl: string; token: string }): string {
  return JSON.stringify({ question: input.prompt, callback_url: input.callbackUrl, callback_token: input.token });
}

type FireResult = { state: 'started'; sessionUrl: string | null } | { state: 'unknown' } | { state: 'failed'; error: string };

/** 루틴 시작. 응답 본문·토큰은 오류에 넣지 않는다. 시간 초과는 시작됐을 수도 있어 'unknown' */
export async function fireRoutine(fetchFn: FetchFn, url: string, token: string, text: string): Promise<FireResult> {
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(20_000),
      redirect: 'manual', // Workers 는 'error' 를 지원하지 않는다. 3xx 는 아래에서 실패로 본다
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    return name === 'TimeoutError' || name === 'AbortError' ? { state: 'unknown' } : { state: 'failed', error: 'Claude 클라우드에 연결하지 못함' };
  }
  if (res.status === 200) {
    const body = (await res.json().catch(() => ({}))) as { claude_code_session_url?: unknown };
    const s = body.claude_code_session_url;
    return { state: 'started', sessionUrl: typeof s === 'string' && /^https:\/\/claude\.ai\/[^\s<>"]+$/.test(s) ? s.slice(0, 300) : null };
  }
  const why: Record<number, string> = { 400: '루틴이 멈춰 있거나 요청이 거부됨', 401: '루틴 토큰이 맞지 않음', 403: '루틴을 쓸 권한이 없음', 404: '루틴을 찾을 수 없음', 429: '시간당 호출 한도를 넘음' };
  return { state: 'failed', error: `Claude 클라우드 시작 실패: ${why[res.status] ?? '서버 오류'}(${res.status})` };
}

/** 클라우드에 맡긴다. 돌려주는 값은 작업 id(시작에 실패했으면 작업은 failed 로 닫혀 있다) */
export async function enqueueCloudJob(env: Env, deps: AppDeps, input: { taskId: string | null; prompt: string; origin?: ClaudeJobOrigin; /** 대화에서 물었으면 최근 대화(지금 말 포함) */ recent?: Turn[] }): Promise<string> {
  const now = deps.now();
  if (!routineEnabled(env)) throw new RoutineUnavailable('Claude 클라우드가 설정되지 않았어요.');
  const e = egress('claude_routine', input.prompt);
  if (!e.allowed) throw new RunnerPrivacyBlocked(e.reason ?? '개인 자료가 있어 Claude 클라우드로 보내지 않았어요.');
  const prompt = e.text.slice(0, 1500);
  const id = newId('cj');
  const token = randomToken(32);
  const at = now.toISOString();
  // 한 문장으로: 오늘 한도 안이고, 같은 질문이 진행 중이 아닐 때만 만든다(동시에 두 번 눌러도 한 번만 호출)
  const made = (
    await run(
      env.DB,
      `INSERT INTO claude_jobs (id, task_id, mode, prompt, status, created_at, claimed_at, executor, callback_token_hash, callback_expires_at, origin)
       SELECT ?, ?, 'web', ?, 'running', ?, ?, 'cloud', ?, ?, ?
       WHERE (SELECT COUNT(*) FROM claude_jobs WHERE executor = 'cloud' AND created_at >= ?) < ?
         AND NOT EXISTS (SELECT 1 FROM claude_jobs WHERE executor = 'cloud' AND status = 'running' AND prompt = ?)`,
      id,
      input.taskId,
      prompt,
      at,
      at,
      await sha256Hex(token),
      new Date(now.getTime() + CLOUD_TTL_MS).toISOString(),
      input.origin ?? 'chat',
      kstDayStart(now).toISOString(),
      routineLimit(env),
      prompt,
    )
  ).meta.changes;
  if (!made) {
    const same = await first<{ id: string; task_id: string | null }>(env.DB, `SELECT id, task_id FROM claude_jobs WHERE executor = 'cloud' AND status = 'running' AND prompt = ?`, prompt);
    // 대화에서 바로 물은 것끼리는 진행 중인 답을 함께 기다린다. 승인 카드는 카드마다 결과가 있어야 해서 거절한다
    if (same && !input.taskId) return same.id;
    throw new RoutineUnavailable(same ? '같은 질문을 Claude 클라우드가 이미 찾고 있어요.' : `오늘 Claude 클라우드에 맡길 수 있는 ${routineLimit(env)}번을 다 썼어요.`);
  }
  const text = routineText({ prompt: withContext(now, input.recent ?? [], 'claude_routine', prompt), callbackUrl: `${callbackBase(env)}/api/claude/routine/${id}/result`, token });
  const fired = await fireRoutine(deps.fetch, env.CLAUDE_ROUTINE_FIRE_URL!, env.CLAUDE_ROUTINE_TOKEN!, text);
  // 작업(승인 카드)과 알림은 부른 쪽이 이 결과를 보고 닫는다(여기서 닫으면 두 번 알린다)
  if (fired.state === 'failed') await run(env.DB, `UPDATE claude_jobs SET status = 'failed', error = ?, finished_at = ?, callback_token_hash = NULL WHERE id = ? AND status = 'running'`, fired.error, deps.now().toISOString(), id);
  else if (fired.state === 'started' && fired.sessionUrl) await run(env.DB, `UPDATE claude_jobs SET session_url = ? WHERE id = ?`, fired.sessionUrl, id);
  return id;
}

/** 회신 인증: 그 작업의 1회용 토큰만. 모르는 작업·틀린 토큰·이미 쓴 토큰·만료를 구분해 알려 주지 않는다 */
export async function callbackAuthorized(env: Env, now: Date, id: string, header: string | null | undefined): Promise<boolean> {
  if (!header?.startsWith('Bearer ')) return false;
  const row = await first<{ callback_token_hash: string | null; callback_expires_at: string | null }>(
    env.DB,
    `SELECT callback_token_hash, callback_expires_at FROM claude_jobs WHERE id = ? AND executor = 'cloud'`,
    id,
  );
  if (!row?.callback_token_hash || !row.callback_expires_at || Date.parse(row.callback_expires_at) <= now.getTime()) return false;
  return timingSafeEqual(await sha256Hex(header.slice(7).trim()), row.callback_token_hash);
}

/** 본문을 상한까지만 읽는다(Content-Length 를 속여도). 넘으면 null */
export async function readLimited(req: Request, max = CALLBACK_MAX_BYTES): Promise<string | null> {
  if (Number(req.headers.get('content-length') ?? 0) > max) return null;
  const reader = req.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let size = 0;
  let out = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out + decoder.decode();
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    out += decoder.decode(value, { stream: true });
  }
}
