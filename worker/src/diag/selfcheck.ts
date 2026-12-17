// 자기 진단(랭 3.0 §8). 결과에는 비밀값·토큰을 절대 넣지 않는다(설정 여부만 true/false 로 판단).
// quick: D1·환경·저장된 상태만(외부 호출 0) — Agenda 가 12시간마다. full: 사용자가 "상태 점검해 줘"라고 할 때만 HQ·브리핑을 실제로 읽는다.
// 비밀값 재발급·권한 변경·데이터 삭제 같은 복구는 자동으로 하지 않고 해결 방법만 적는다.
import type { DiagnosticsDto, HealthCheckDto, HealthState } from '../../../shared/types';
import type { AppDeps, Env } from '../env';
import { first } from '../lib/db';
import { getSetting, putSetting } from '../lib/kv';
import { usageToday } from '../agent/repo';
import { calendarStatus } from '../connectors/gcal';
import { kakaoConnected } from '../connectors/kakao';
import { loadHq } from '../connectors/hq';
import { loadBrief } from '../connectors/morningbrief';
import { workflowList } from '../workflows/tracker';
import { researchBudget } from '../research/compare';
import { redact } from '../security/redact';

export const DIAG_KEY = 'diag.last';
export const DIAG_INTERVAL_MS = 12 * 3600_000;
const HOUSEKEEPING_KEY = 'agenda.last_housekeeping';

const RANK: Record<HealthState, number> = { healthy: 0, unknown: 1, degraded: 2, disconnected: 3, error: 4 };

export function overallOf(checks: HealthCheckDto[]): HealthState {
  // 연결 안 된 선택 기능(카카오·캘린더 등)은 전체를 "오류"로 만들지 않는다 → 핵심(D1·Worker) 오류만 error
  const core = checks.filter((c) => ['workers', 'd1'].includes(c.key));
  if (core.some((c) => c.state === 'error')) return 'error';
  const worst = checks.filter((c) => c.state !== 'unknown').reduce<HealthState>((a, c) => (RANK[c.state] > RANK[a] ? c.state : a), 'healthy');
  return worst === 'disconnected' || worst === 'error' ? 'degraded' : worst;
}

/** 출력 전 마지막 방어선: 혹시 섞여 들어온 토큰 모양을 가린다 */
const clean = (c: HealthCheckDto): HealthCheckDto => ({ ...c, detail: redact(c.detail, 200), fix: c.fix ? redact(c.fix, 200) : null });

export async function runDiagnostics(env: Env, deps: AppDeps, mode: 'quick' | 'full'): Promise<DiagnosticsDto> {
  const now = deps.now();
  const checks: HealthCheckDto[] = [];
  const add = (c: HealthCheckDto) => checks.push(clean(c));
  const guard = async (key: string, label: string, fn: () => Promise<HealthCheckDto>) => {
    try {
      add(await fn());
    } catch (err) {
      add({ key, label, state: 'error', detail: `확인 중 오류: ${(err as Error).message}`, fix: null });
    }
  };

  add({ key: 'workers', label: 'Workers API', state: 'healthy', detail: `응답 중(${env.APP_MODE === 'demo' ? '데모' : '운영'} 모드)`, fix: null });
  await guard('d1', 'D1', async () => {
    const t = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('agent_tasks','goals','suggestions','activity_log','workflow_executions')`);
    const ok = (t?.n ?? 0) === 5;
    return { key: 'd1', label: 'D1', state: ok ? 'healthy' : 'degraded', detail: ok ? '읽기·쓰기 정상, 3.0 표 있음' : `3.0 표 ${t?.n ?? 0}/5 — 마이그레이션 0006 미적용`, fix: ok ? null : '`npm run db:migrate:remote`로 0006_rang3.sql 을 적용하세요(새 표만 만듭니다).' };
  });
  await guard('durable_objects', 'Durable Objects', async () => ({ key: 'durable_objects', label: 'Durable Objects', state: env.AGENDA ? 'healthy' : 'disconnected', detail: env.AGENDA ? 'Agenda 바인딩 있음' : 'Agenda 바인딩 없음', fix: env.AGENDA ? null : 'wrangler.jsonc 의 durable_objects 바인딩을 확인하세요.' }));
  await guard('agenda', 'Agenda 알람', async () => {
    const last = await getSetting<string | null>(env.DB, HOUSEKEEPING_KEY, null);
    if (!last) return { key: 'agenda', label: 'Agenda 알람', state: 'unknown', detail: '아직 정리 기록이 없어요(처음 실행 전일 수 있음)', fix: null };
    const hours = (now.getTime() - new Date(last).getTime()) / 3600_000;
    return hours <= 7 ? { key: 'agenda', label: 'Agenda 알람', state: 'healthy', detail: `마지막 정리 ${Math.round(hours * 10) / 10}시간 전`, fix: null } : { key: 'agenda', label: 'Agenda 알람', state: 'degraded', detail: `마지막 정리 ${Math.round(hours)}시간 전(6시간마다 돌아야 함)`, fix: '콘솔을 한 번 열면 알람을 다시 겁니다(/api/readouts → ensure).' };
  });
  const u = await usageToday(env.DB, now);
  const neuronLimit = Number(env.NEURON_DAILY_LIMIT ?? 10_000);
  const geminiLimit = Number(env.GEMINI_DAILY_LIMIT ?? 200);
  add({ key: 'workers_ai', label: 'Workers AI', state: !env.AI ? 'disconnected' : u.neurons >= neuronLimit * 0.8 ? 'degraded' : 'healthy', detail: env.AI ? `오늘 ${Math.round(u.neurons)}/${neuronLimit} 뉴런(추정)` : 'AI 바인딩 없음', fix: env.AI && u.neurons >= neuronLimit * 0.8 ? '절약 모드: 규칙 기반으로 계속 동작합니다. 내일(KST) 초기화.' : null });
  add({ key: 'gemini', label: 'Gemini 설정', state: !env.GEMINI_API_KEY ? 'disconnected' : u.gemini_requests >= geminiLimit * 0.8 ? 'degraded' : 'healthy', detail: env.GEMINI_API_KEY ? `키 설정됨 · 오늘 ${u.gemini_requests}/${geminiLimit}회` : '키 없음(일반 질문은 Workers AI·규칙으로)', fix: null });
  await guard('calendar', 'Google 캘린더', async () => {
    const s = await calendarStatus(env);
    if (!s.configured) return { key: 'calendar', label: 'Google 캘린더', state: 'disconnected', detail: 'OAuth 클라이언트 미설정', fix: 'SETUP 3-1 대로 GOOGLE_CLIENT_ID·GOOGLE_CLIENT_SECRET 을 등록하세요.' };
    if (s.needsReauth) return { key: 'calendar', label: 'Google 캘린더', state: 'disconnected', detail: '다시 연결 필요(권한 취소·장기 미사용)', fix: '설정 → 캘린더 → 다시 연결' };
    if (!s.connected) return { key: 'calendar', label: 'Google 캘린더', state: 'disconnected', detail: '연결 전', fix: '설정 → 캘린더 → 연결' };
    const recentErr = s.lastError && now.getTime() - new Date(s.lastError.at).getTime() < 24 * 3600_000;
    return { key: 'calendar', label: 'Google 캘린더', state: recentErr ? 'degraded' : 'healthy', detail: recentErr ? `최근 오류: ${s.lastError!.detail}` : '연결됨', fix: null };
  });
  add({ key: 'github', label: 'GitHub 연결', state: env.APP_MODE === 'demo' || (env.RANG_DISPATCH_TOKEN && workflowList(env).length) ? 'healthy' : 'disconnected', detail: env.RANG_DISPATCH_TOKEN ? `재실행 대상 ${workflowList(env).length}개, 토큰 설정됨` : '재실행 토큰 없음', fix: env.RANG_DISPATCH_TOKEN ? null : 'RANG_DISPATCH_TOKEN 을 등록하세요(SETUP).' });

  if (mode === 'full') {
    await guard('automatehq', 'AutoMateHQ', async () => {
      const hq = await loadHq(env, deps);
      return { key: 'automatehq', label: 'AutoMateHQ', state: hq.available ? (hq.openIncidents.length ? 'degraded' : 'healthy') : 'disconnected', detail: hq.available ? (hq.openIncidents.length ? `열린 장애 ${hq.openIncidents.length}건` : '스냅샷 정상') : (hq.reason ?? '읽기 실패'), fix: hq.available ? null : 'Service Binding(HQ)·RANG_LINK_SECRET 을 확인하세요.' };
    });
    await guard('morningbrief', 'MorningBrief', async () => {
      const b = await loadBrief(env, deps);
      const late = Object.values(b.services).filter((s) => s && s.state !== 'ok').length;
      return { key: 'morningbrief', label: 'MorningBrief', state: b.available ? (late ? 'degraded' : 'healthy') : 'disconnected', detail: b.available ? (late ? `오늘 늦거나 빠진 서비스 ${late}개` : '오늘 내보내기 정상') : (b.reason ?? '읽기 실패'), fix: b.available ? null : '토큰 만료면 GitHub 에서 rang-read 를 재발급해 직접 등록하세요(랭이 하지 않음).' };
    });
  } else {
    add({ key: 'automatehq', label: 'AutoMateHQ', state: env.APP_MODE === 'demo' || (env.HQ && env.RANG_LINK_SECRET) ? 'unknown' : 'disconnected', detail: env.HQ && env.RANG_LINK_SECRET ? '설정됨(빠른 점검은 실제로 읽지 않음)' : '바인딩·비밀 없음', fix: null });
    add({ key: 'morningbrief', label: 'MorningBrief', state: env.APP_MODE === 'demo' || (env.RANG_READ_TOKEN && env.RANG_SHARE_KEY) ? 'unknown' : 'disconnected', detail: env.RANG_READ_TOKEN ? '설정됨(빠른 점검은 실제로 읽지 않음)' : '토큰 없음', fix: null });
  }
  await guard('kakao', '카카오', async () => {
    const k = await kakaoConnected(env);
    if (!k.connected) return { key: 'kakao', label: '카카오', state: 'disconnected', detail: '연결 전', fix: '설정 → 알림 → 카카오 연결' };
    const recent = k.lastError && now.getTime() - new Date(k.lastError.at).getTime() < 24 * 3600_000;
    return { key: 'kakao', label: '카카오', state: recent ? 'degraded' : 'healthy', detail: recent ? `최근 발송 실패(HTTP ${k.lastError!.status})` : `연결됨${k.refreshExp ? ` · ${k.refreshExp.slice(0, 10)}까지` : ''}`, fix: recent ? '설정 → 알림에서 다시 연결(동의 화면의 메시지 권한 확인)' : null };
  });
  await guard('push', '웹 푸시', async () => {
    const n = (await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM push_subscriptions`))?.n ?? 0;
    const keys = !!env.VAPID_PUBLIC_KEY && !!env.VAPID_PRIVATE_KEY;
    return { key: 'push', label: '웹 푸시', state: !keys ? 'disconnected' : n ? 'healthy' : 'disconnected', detail: keys ? `구독 기기 ${n}대` : 'VAPID 키 없음', fix: keys && !n ? '휴대폰에서 홈 화면에 추가 → 설정 → 알림 → 켜기' : null };
  });
  const rb = await researchBudget(env, now);
  const result: DiagnosticsDto = {
    at: now.toISOString(),
    mode,
    overall: overallOf(checks),
    checks,
    usage: { neurons: Math.round(u.neurons), neuronLimit, gemini: u.gemini_requests, geminiLimit, fetches: rb.used, fetchLimit: rb.limit },
  };
  await putSetting(env.DB, DIAG_KEY, result, now);
  return result;
}

export async function lastDiagnostics(env: Env): Promise<DiagnosticsDto | null> {
  return getSetting<DiagnosticsDto | null>(env.DB, DIAG_KEY, null);
}

export async function nextDiagnosticsAt(env: Env): Promise<number> {
  const last = await lastDiagnostics(env);
  return last ? new Date(last.at).getTime() + DIAG_INTERVAL_MS : 0;
}

export function diagnosticsText(d: DiagnosticsDto): string {
  const label: Record<HealthState, string> = { healthy: '정상', degraded: '저하', disconnected: '연결 안 됨', error: '오류', unknown: '확인 불가' };
  const bad = d.checks.filter((c) => c.state !== 'healthy');
  return [
    `전체: ${label[d.overall]} (${d.checks.length}개 항목 중 정상 ${d.checks.length - bad.length}개)`,
    ...d.checks.map((c) => `— ${c.label}: ${label[c.state]} · ${c.detail}`),
    ...(bad.some((c) => c.fix) ? ['해결 방법:', ...bad.filter((c) => c.fix).map((c) => `— ${c.label}: ${c.fix}`)] : []),
    '비밀값 재발급·권한 변경·데이터 삭제는 제가 하지 않아요.',
  ].join('\n');
}
