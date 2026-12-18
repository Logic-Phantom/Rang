// R41-01 실행 후 검증: 도구가 "됐다"고 해도 캐시를 거치지 않고 다시 읽어 핵심 필드를 비교한다.
// verified(확인됨) | mismatch(다름) | unknown(확인 불가) | pending(외부 실행 추적 중) | not_needed(읽기·내부)
import type { AppDeps, Env } from '../env';
import { getEvent } from '../connectors/gcal';
import { first } from '../lib/db';
import type { ToolOutput } from '../agent/tools/types';

export type VerifyStatus = 'verified' | 'mismatch' | 'unknown' | 'pending' | 'not_needed';
export interface Verification {
  status: VerifyStatus;
  detail: string;
}

const sameInstant = (a?: string | null, b?: string | null) => !!a && !!b && new Date(a).getTime() === new Date(b).getTime();

/** 이 도구 결과를 다시 확인해야 하는지(외부 쓰기·내부 저장) */
export const VERIFIED_TOOLS = new Set(['calendar_create', 'calendar_update', 'calendar_delete', 'workflow_rerun', 'reminder', 'inbox_add', 'schedule_apply']);

export async function verifyAfterRun(env: Env, deps: AppDeps, tool: string, args: Record<string, unknown>, out: ToolOutput): Promise<Verification> {
  const f = (out.facts && typeof out.facts === 'object' && !Array.isArray(out.facts) ? out.facts : {}) as Record<string, unknown>;
  if (!VERIFIED_TOOLS.has(tool)) return { status: 'not_needed', detail: '읽기·안내 단계' };
  if (f.ok === false) return { status: f.unknown ? 'unknown' : 'mismatch', detail: f.unknown ? '외부 처리 여부 확인 불가' : '도구가 실패를 보고함' };
  try {
    switch (tool) {
      case 'calendar_create':
      case 'calendar_update': {
        const id = String(f.eventId ?? args.eventId ?? '');
        if (!id) return { status: 'unknown', detail: '일정 id 가 응답에 없어 확인할 수 없음' };
        const e = await getEvent(env, deps, id);
        if (!e) return { status: 'mismatch', detail: '다시 조회했더니 일정이 없음' };
        const wantTitle = typeof args.title === 'string' ? args.title : null;
        const diffs: string[] = [];
        if (wantTitle && e.title !== wantTitle) diffs.push('제목');
        if (typeof args.start === 'string' && !args.allDay && !sameInstant(e.start, args.start)) diffs.push('시작 시각');
        if (typeof args.end === 'string' && !args.allDay && !sameInstant(e.end, args.end)) diffs.push('끝 시각');
        return diffs.length ? { status: 'mismatch', detail: `다시 조회한 일정의 ${diffs.join('·')}이(가) 요청과 다름` } : { status: 'verified', detail: '캐시 없이 다시 조회해 id·제목·시각 일치 확인' };
      }
      case 'schedule_apply': {
        const ids = Array.isArray(f.eventIds) ? (f.eventIds as string[]) : [];
        const parts = Array.isArray(args.parts) ? (args.parts as { start: string; end: string }[]) : [];
        if (!ids.length || ids.length !== parts.length) return { status: 'unknown', detail: '만든 일정 수를 확인할 수 없음' };
        const got = await Promise.all(ids.map((id) => getEvent(env, deps, id)));
        const bad = got.filter((e, i) => !e || !sameInstant(e.start, parts[i]!.start) || !sameInstant(e.end, parts[i]!.end)).length;
        return bad ? { status: 'mismatch', detail: `다시 조회한 일정 ${bad}개가 없거나 시각이 다름` } : { status: 'verified', detail: `캐시 없이 다시 조회해 일정 ${ids.length}개의 시각 일치 확인` };
      }
      case 'calendar_delete': {
        const id = String(args.eventId ?? '');
        const e = id ? await getEvent(env, deps, id) : null;
        return e ? { status: 'mismatch', detail: '삭제했다고 응답했지만 다시 조회하니 일정이 남아 있음' } : { status: 'verified', detail: '다시 조회해 일정이 없는 것을 확인' };
      }
      case 'workflow_rerun':
        // 실행 추적기가 실제 run 과 연결해 끝을 확인한다(모호하면 unknown 으로 남김)
        return f.pending ? { status: 'pending', detail: '실행 요청 접수됨 · 실제 run 추적 중' } : { status: 'unknown', detail: '실제 run 을 특정하지 못함' };
      case 'reminder': {
        // 예약 행은 도구 실행 직후 같은 요청에서 만든다(scheduleReminderIfNeeded). 여기서는 해석 성공만 본다
        if (f.scheduled === false) return { status: 'mismatch', detail: '알림 시각을 해석하지 못해 예약 안 됨' };
        const r = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM tasks WHERE tool = 'reminder' AND due_at = ? AND status IN ('planned','done')`, String(f.at ?? ''));
        return (r?.n ?? 0) > 0 ? { status: 'verified', detail: '예약 행 확인' } : { status: 'pending', detail: '예약 행 생성 대기' };
      }
      case 'inbox_add': {
        const id = typeof f.id === 'string' ? f.id : null;
        if (!id) return { status: f.duplicate ? 'verified' : 'not_needed', detail: f.duplicate ? '이미 받아 둔 항목' : '저장 없음' };
        const r = await first<{ id: string }>(env.DB, `SELECT id FROM inbox_items WHERE id = ?`, id);
        return r ? { status: 'verified', detail: 'Inbox 행 확인' } : { status: 'mismatch', detail: 'Inbox 행이 없음' };
      }
    }
  } catch (err) {
    return { status: 'unknown', detail: `다시 조회하지 못함: ${(err as Error).message}`.slice(0, 160) };
  }
  return { status: 'not_needed', detail: '' };
}

export const VERIFY_LABEL: Record<VerifyStatus, string> = {
  verified: '확인됨',
  mismatch: '결과 다름',
  unknown: '확인 불가',
  pending: '추적 중',
  not_needed: '확인 불필요',
};
