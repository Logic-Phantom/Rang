// 작업함에서 바로 맡기기(DECISIONS D-66): 주소나 메모를 남기고 처리 방식을 사용자가 고른다.
// - quick(빠른 요약): Claude 클라우드(루틴). 하루 횟수·개인정보 정책은 대화에서 맡길 때와 같다.
// - deep(원문 정독): PC 러너가 켜질 때까지 줄에 둔다(7일). 다시 켜지면 하나씩 처리한다.
// 두 방식은 서로 대신하지 않는다. 클라우드가 막힌 사이트를 우회하지도, PC 가 꺼졌다고 몰래 클라우드로 보내지도 않는다.
import type { CaptureMode, ClaudeJobDto } from '../../../shared/types';
import type { AppDeps, Env } from '../env';
import { first, run } from '../lib/db';
import { newId } from '../lib/time';
import { CONTACT, egress } from '../privacy/policy';
import { getJob, RunnerPrivacyBlocked } from './jobs';
import { enqueueCloudJob, RoutineUnavailable } from './routine';

/** PC 러너를 기다리는 기한 */
export const CAPTURE_TTL_MS = 7 * 86_400_000;
/** 줄에 세워 둘 수 있는 수(러너가 돌아왔을 때 한꺼번에 몰리지 않게) */
export const CAPTURE_QUEUE_MAX = 20;

export class CaptureRejected extends Error {}

/** 줄에 세우고 작업을 돌려준다. 같은 글이 이미 기다리거나 진행 중이면 새로 만들지 않고 그 작업을 준다 */
export async function captureJob(env: Env, deps: AppDeps, input: { prompt: string; how: CaptureMode }): Promise<ClaudeJobDto> {
  const id = input.how === 'quick' ? await enqueueCloudJob(env, deps, { taskId: null, prompt: input.prompt, origin: 'capture' }) : await enqueueDeep(env, deps.now(), input.prompt);
  return (await getJob(env, id))!;
}

async function enqueueDeep(env: Env, now: Date, text: string): Promise<string> {
  if (!env.RANG_RUNNER_TOKEN) throw new CaptureRejected('PC 러너가 아직 설정되지 않았어요.');
  // 어디로 가는지 적힌 화면에서 사용자가 직접 쓴 글을 직접 보낸 것이라 승인 카드와 같은 정책(식별 번호는 가리고 비밀번호·인증번호는 막음)
  const e = egress('pc_runner_approved', text);
  if (!e.allowed) throw new RunnerPrivacyBlocked(e.reason ?? '개인 자료가 있어 PC 러너로 보내지 않았어요.');
  // 며칠 동안 줄에 남는 글이라 연락처도 저장 전에 가린다(대화에서 바로 맡길 때보다 엄격)
  const prompt = e.text.replace(new RegExp(CONTACT.source, 'g'), '[연락처 가림]').slice(0, 1500);
  const id = newId('cj');
  const made = (
    await run(
      env.DB,
      `INSERT INTO claude_jobs (id, task_id, mode, prompt, status, created_at, executor, origin, queue_expires_at)
       SELECT ?, NULL, 'web', ?, 'queued', ?, 'pc', 'capture', ?
       WHERE (SELECT COUNT(*) FROM claude_jobs WHERE origin = 'capture' AND executor = 'pc' AND status = 'queued') < ?
         AND NOT EXISTS (SELECT 1 FROM claude_jobs WHERE origin = 'capture' AND executor = 'pc' AND status IN ('queued','running') AND prompt = ?)`,
      id,
      prompt,
      now.toISOString(),
      new Date(now.getTime() + CAPTURE_TTL_MS).toISOString(),
      CAPTURE_QUEUE_MAX,
      prompt,
    )
  ).meta.changes;
  if (made) return id;
  const same = await first<{ id: string }>(env.DB, `SELECT id FROM claude_jobs WHERE origin = 'capture' AND executor = 'pc' AND status IN ('queued','running') AND prompt = ?`, prompt);
  if (same) return same.id;
  throw new CaptureRejected(`기다리는 일이 ${CAPTURE_QUEUE_MAX}개라 더 받지 않아요. PC 를 켜거나 기다리는 일을 취소해 주세요.`);
}

/** 작업함에서 맡긴 일을 취소한다. 이미 시작했으면 끝나도 결과를 받지 않는다. 승인 카드에서 온 일은 카드에서 취소한다 */
export async function cancelCapture(env: Env, now: Date, id: string): Promise<'ok' | 'not_found' | 'conflict'> {
  const changed = (
    await run(env.DB, `UPDATE claude_jobs SET status = 'cancelled', finished_at = ?, callback_token_hash = NULL WHERE id = ? AND origin = 'capture' AND status IN ('queued','running')`, now.toISOString(), id)
  ).meta.changes;
  if (changed) return 'ok';
  return (await first(env.DB, `SELECT 1 AS x FROM claude_jobs WHERE id = ? AND origin = 'capture'`, id)) ? 'conflict' : 'not_found';
}

export { RoutineUnavailable, RunnerPrivacyBlocked };
