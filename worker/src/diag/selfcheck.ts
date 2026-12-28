// 자기 진단(랭 3.0 §8). 결과에는 비밀값·토큰을 절대 넣지 않는다(설정 여부만 true/false 로 판단).
// quick: D1·환경·저장된 상태만(외부 호출 0) — Agenda 가 12시간마다. full: 사용자가 "상태 점검해 줘"라고 할 때만 HQ·브리핑을 실제로 읽는다.
// 근거가 없으면 정상으로 적지 않는다(D-69). full 도 읽기만 한다: 일정·실행 이력·HQ·브리핑 조회. 쓰기·재실행·발송은 부르지 않는다.
// 비밀값 재발급·권한 변경·데이터 삭제 같은 복구는 자동으로 하지 않고 해결 방법만 적는다.
import type { DiagnosticsDto, HealthCheckDto, HealthState } from '../../../shared/types';
import type { AppDeps, Env } from '../env';
import { first } from '../lib/db';
import { getSetting, putSetting } from '../lib/kv';
import { usageToday } from '../agent/repo';
import { CalendarNotConnected, calendarStatus, listEvents } from '../connectors/gcal';
import { kakaoConnected } from '../connectors/kakao';
import { loadHq } from '../connectors/hq';
import { loadBrief } from '../connectors/morningbrief';
import { GEMINI_LAST_KEY, type GeminiLast } from '../agent/providers/gemini';
import { runnerOnline } from '../claude/jobs';
import { routineStatus } from '../claude/routine';
import { fmtKst, kstDay } from '../lib/time';
import { GH, ghJson, workflowList } from '../workflows/tracker';
import { researchBudget } from '../research/compare';
import { redact } from '../security/redact';

export const DIAG_KEY = 'diag.last';
export const DIAG_INTERVAL_MS = 12 * 3600_000;
/** 마지막 성공이 이보다 오래되면 지금도 된다고 보지 않는다 */
export const FRESH_MS = 24 * 3600_000;
/** 카카오 갱신 토큰은 남은 기간이 한 달 아래일 때 쓰면 연장된다. 2주까지 줄었으면 연장이 안 되고 있는 것 */
export const KAKAO_WARN_MS = 14 * 86400_000;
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
  const demo = env.APP_MODE === 'demo';
  const checks: HealthCheckDto[] = [];
  const prev = await lastDiagnostics(env).catch(() => null);
  const add = (c: HealthCheckDto) => checks.push(clean({ ...c, lastOkAt: c.lastOkAt ?? prev?.checks.find((p) => p.key === c.key)?.lastOkAt ?? null }));
  const fresh = (at: string | null | undefined) => !!at && now.getTime() - Date.parse(at) < FRESH_MS;
  /** 이 커넥터를 실제로 쓴 마지막 결과 */
  const used = (id: string) => first<{ last_connected_at: string | null; last_error: string | null; last_error_at: string | null }>(env.DB, `SELECT last_connected_at, last_error, last_error_at FROM connector_state WHERE connector_id = ?`, id).catch(() => null);
  const guard = async (key: string, label: string, fn: () => Promise<HealthCheckDto>) => {
    try {
      add(await fn());
    } catch (err) {
      add({ key, label, state: 'error', detail: `확인 중 오류: ${(err as Error).message}`, fix: null, basis: '점검 실패' });
    }
  };

  add({ key: 'workers', label: 'Workers API', state: 'healthy', detail: `응답 중(${env.APP_MODE === 'demo' ? '데모' : '운영'} 모드)`, fix: null, basis: '이 응답 자체', lastOkAt: now.toISOString() });
  await guard('d1', 'D1', async () => {
    const t = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('agent_tasks','goals','suggestions','activity_log','workflow_executions')`);
    const ok = (t?.n ?? 0) === 5;
    return { key: 'd1', label: 'D1', state: ok ? 'healthy' : 'degraded', detail: ok ? '읽기 정상, 3.0 표 있음' : `3.0 표 ${t?.n ?? 0}/5 — 마이그레이션 0006 미적용`, fix: ok ? null : '`npm run db:migrate:remote`로 0006_rang3.sql 을 적용하세요(새 표만 만듭니다).', basis: '방금 표 목록 조회', lastOkAt: ok ? now.toISOString() : null };
  });
  await guard('durable_objects', 'Durable Objects', async () => ({ key: 'durable_objects', label: 'Durable Objects', state: env.AGENDA ? 'healthy' : 'disconnected', detail: env.AGENDA ? 'Agenda 바인딩 있음' : 'Agenda 바인딩 없음', fix: env.AGENDA ? null : 'wrangler.jsonc 의 durable_objects 바인딩을 확인하세요.', basis: '바인딩 유무. 실제 동작은 Agenda 알람 항목에서 확인' }));
  await guard('agenda', 'Agenda 알람', async () => {
    const last = await getSetting<string | null>(env.DB, HOUSEKEEPING_KEY, null);
    if (!last) return { key: 'agenda', label: 'Agenda 알람', state: 'unknown', detail: '아직 정리 기록이 없어요(처음 실행 전일 수 있음)', fix: null, basis: '마지막 정리 기록' };
    const hours = (now.getTime() - new Date(last).getTime()) / 3600_000;
    return hours <= 7 ? { key: 'agenda', label: 'Agenda 알람', state: 'healthy', detail: `마지막 정리 ${Math.round(hours * 10) / 10}시간 전`, fix: null, basis: '마지막 정리 기록', lastOkAt: last } : { key: 'agenda', label: 'Agenda 알람', state: 'degraded', detail: `마지막 정리 ${Math.round(hours)}시간 전(6시간마다 돌아야 함)`, fix: '콘솔을 한 번 열면 알람을 다시 겁니다(/api/readouts → ensure).', basis: '마지막 정리 기록', lastOkAt: last };
  });
  const u = await usageToday(env.DB, now);
  const neuronLimit = Number(env.NEURON_DAILY_LIMIT ?? 10_000);
  const geminiLimit = Number(env.GEMINI_DAILY_LIMIT ?? 200);
  // 공급자의 실제 한도는 읽을 길이 없다. 랭이 센 값만으로는 남은 양을 확정하지 않는다
  const COUNTED = '랭이 직접 센 추정치. 공급자의 실제 한도와 남은 양은 확인 불가';
  add({ key: 'workers_ai', label: 'Workers AI', state: !env.AI ? 'disconnected' : u.neurons >= neuronLimit * 0.8 ? 'degraded' : u.neurons > 0 ? 'healthy' : 'unknown', detail: env.AI ? `오늘 추정 ${Math.round(u.neurons)}/${neuronLimit} 뉴런${u.neurons > 0 ? '' : '. 오늘 쓴 적이 없어 동작은 확인 못 함'}` : 'AI 바인딩 없음', fix: env.AI && u.neurons >= neuronLimit * 0.8 ? '절약 모드: 규칙 기반으로 계속 동작합니다. 내일(KST) 초기화.' : null, basis: COUNTED });
  // 실패한 호출도 세므로 횟수만으로 정상이라고 하지 않는다. 마지막 호출의 결과로 판단하고, 지금 점검이면 키로 모델 정보를 한 번 읽는다(글은 만들지 않음)
  await guard('gemini', 'Gemini', async () => {
    const base = { key: 'gemini', label: 'Gemini' };
    if (!env.GEMINI_API_KEY) return { ...base, state: 'disconnected', detail: '키 없음(일반 질문은 Claude·Workers AI 로)', fix: null, basis: '저장된 설정' };
    const count = `오늘 추정 ${u.gemini_requests}/${geminiLimit}회(실패한 호출 포함)`;
    if (u.gemini_requests >= geminiLimit * 0.8) return { ...base, state: 'degraded', detail: count, fix: null, basis: COUNTED };
    const FIX = 'Google AI Studio 에서 키가 살아 있는지 확인하고, 막혔으면 새 키를 만들어 npx wrangler secret put GEMINI_API_KEY 로 바꾸세요.';
    if (mode === 'full' && !demo) {
      const status = await deps.fetch(`https://generativelanguage.googleapis.com/v1beta/models/${env.GEMINI_MODEL ?? 'gemini-flash-lite-latest'}`, { headers: { 'x-goog-api-key': env.GEMINI_API_KEY } }).then((r) => r.status, () => 0);
      if (status === 200) return { ...base, state: 'healthy', detail: `키와 모델 확인됨. ${count}`, fix: null, basis: '방금 모델 정보 조회', lastOkAt: now.toISOString() };
      return { ...base, state: status ? 'degraded' : 'unknown', detail: status ? `키로 모델을 읽지 못함(HTTP ${status})` : '연결 오류로 확인하지 못함', fix: status ? FIX : '잠시 뒤 다시 점검하세요.', basis: '방금 모델 정보 조회' };
    }
    const last = await getSetting<GeminiLast | null>(env.DB, GEMINI_LAST_KEY, null);
    if (last && !last.ok) return { ...base, state: 'degraded', detail: `마지막 호출(${fmtKst(new Date(last.at))}) 실패: ${last.why ?? '이유 모름'}`, fix: FIX, basis: '마지막 호출 결과' };
    return fresh(last?.at) ? { ...base, state: 'healthy', detail: `최근 호출 성공. ${count}`, fix: null, basis: '24시간 안의 호출 성공', lastOkAt: last!.at } : { ...base, state: 'unknown', detail: `키 설정됨. ${count}`, fix: null, basis: COUNTED };
  });

  await guard('calendar', 'Google 캘린더', async () => {
    const base = { key: 'calendar', label: 'Google 캘린더' };
    const s = await calendarStatus(env);
    const reconnect = { ...base, state: 'disconnected' as const, detail: '다시 연결 필요(권한 취소·장기 미사용)', fix: '설정 → 캘린더 → 다시 연결' };
    if (!s.configured) return { ...base, state: 'disconnected', detail: 'OAuth 클라이언트 미설정', fix: 'SETUP 3-1 대로 GOOGLE_CLIENT_ID·GOOGLE_CLIENT_SECRET 을 등록하세요.', basis: '저장된 설정' };
    if (s.needsReauth) return { ...reconnect, lastOkAt: (await used('google_calendar'))?.last_connected_at, basis: '마지막 호출 결과' };
    if (!s.connected) return { ...base, state: 'disconnected', detail: '연결 전', fix: '설정 → 캘린더 → 연결', basis: '저장된 설정' };
    if (demo) return { ...base, state: 'healthy', detail: '데모 캘린더', fix: null, basis: '데모 자료' };
    if (mode === 'full') {
      try {
        await listEvents(env, deps, now, new Date(now.getTime() + 86400_000), { fresh: true });
        return { ...base, state: 'healthy', detail: '일정 읽기 성공. 만들기·바꾸기·지우기는 점검하지 않음', fix: null, basis: '방금 일정 조회', lastOkAt: now.toISOString() };
      } catch (err) {
        if (err instanceof CalendarNotConnected) return { ...reconnect, basis: '방금 일정 조회' };
        return { ...base, state: 'degraded', detail: `일정 읽기 실패: ${(err as Error).message}`, fix: '잠시 뒤 다시 점검하세요.', basis: '방금 일정 조회', lastOkAt: (await used('google_calendar'))?.last_connected_at };
      }
    }
    const c = await used('google_calendar');
    if (c?.last_error) return { ...base, state: 'degraded', detail: `최근 오류: ${c.last_error}`, fix: null, basis: '마지막 호출 결과', lastOkAt: c.last_connected_at };
    return fresh(c?.last_connected_at)
      ? { ...base, state: 'healthy', detail: '연결됨', fix: null, basis: '24시간 안의 호출 성공', lastOkAt: c!.last_connected_at }
      : { ...base, state: 'unknown', detail: '연결 정보는 있지만 24시간 안에 성공한 호출이 없음', fix: '지금 점검을 누르면 일정을 한 번 읽어 확인합니다.', basis: '저장된 설정', lastOkAt: c?.last_connected_at };
  });
  await guard('github', 'GitHub 연결', async () => {
    const base = { key: 'github', label: 'GitHub 연결' };
    if (demo) return { ...base, state: 'healthy', detail: '데모', fix: null, basis: '데모 자료' };
    const list = workflowList(env);
    if (!env.RANG_DISPATCH_TOKEN) return { ...base, state: 'disconnected', detail: '재실행 토큰 없음', fix: 'RANG_DISPATCH_TOKEN 을 등록하세요(SETUP).', basis: '저장된 설정' };
    if (!list.length) return { ...base, state: 'disconnected', detail: '재실행 대상 없음', fix: 'RANG_WORKFLOWS 를 확인하세요.', basis: '저장된 설정' };
    const RENEW = '토큰 만료일은 알 수 없음. 만료 없음으로 만들었다면 정기적으로 권한을 살펴보세요.';
    if (mode === 'full') {
      const res = await Promise.all(list.map(async (w) => ({ label: w.label, status: await ghJson(env, deps, `${GH}/repos/${w.repo}/actions/workflows/${encodeURIComponent(w.workflow)}/runs?per_page=1`).then((r) => r.status, () => 0) })));
      const bad = res.filter((r) => r.status !== 200);
      const ok = res.length - bad.length;
      const lastOkAt = ok ? now.toISOString() : (await used('github_actions'))?.last_connected_at;
      if (!bad.length) return { ...base, state: 'healthy', detail: `실행 이력 읽기 ${ok}/${res.length} 성공. 재실행 권한은 점검하지 않음`, fix: RENEW, basis: '방금 실행 이력 조회', lastOkAt };
      const denied = bad.some((r) => [401, 403, 404].includes(r.status));
      return { ...base, state: ok ? 'degraded' : denied ? 'error' : 'unknown', detail: `실행 이력 읽기 ${ok}/${res.length} 성공. 실패: ${bad.map((r) => `${r.label}(${r.status ? `HTTP ${r.status}` : '연결 오류'})`).join(', ')}`, fix: denied ? 'GitHub 에서 토큰의 만료와 저장소별 Actions 권한을 확인하세요.' : '잠시 뒤 다시 점검하세요.', basis: '방금 실행 이력 조회', lastOkAt };
    }
    const c = await used('github_actions');
    if (c?.last_error) return { ...base, state: 'degraded', detail: `최근 오류: ${c.last_error}`, fix: 'GitHub 에서 토큰의 만료와 권한을 확인하세요.', basis: '마지막 호출 결과', lastOkAt: c.last_connected_at };
    return fresh(c?.last_connected_at)
      ? { ...base, state: 'healthy', detail: `재실행 대상 ${list.length}개, 최근 조회 성공`, fix: null, basis: '24시간 안의 호출 성공. 저장소별 권한은 지금 점검에서 확인', lastOkAt: c!.last_connected_at }
      : { ...base, state: 'unknown', detail: '토큰은 있지만 24시간 안에 성공한 조회가 없음', fix: '지금 점검을 누르면 실행 이력을 읽어 확인합니다.', basis: '저장된 설정', lastOkAt: c?.last_connected_at };
  });
  await guard('claude_runner', 'Claude(PC)', async () => {
    const base = { key: 'claude_runner', label: 'Claude(PC)', basis: '러너가 물어 온 시각과 마지막 결과' };
    const r = await runnerOnline(env, now);
    if (!r.enabled) return { ...base, state: 'disconnected', detail: '미설정', fix: '선택 기능입니다. docs/SETUP.md 3-2.' };
    if (r.problem === 'login') return { ...base, state: 'degraded', detail: 'PC 의 Claude 로그인이 만료됨. 질문은 클라우드의 Claude 가 대신 답함', fix: 'PC 의 저장소 폴더에서 npm run runner -- --login 을 실행하세요.', lastOkAt: null };
    // 꺼져 있는 것은 고장이 아니다(클라우드가 대신 한다)
    return r.online ? { ...base, state: 'healthy', detail: '켜져 있음', fix: null, lastOkAt: r.seenAt } : { ...base, state: 'unknown', detail: 'PC 또는 러너가 꺼져 있음. 질문은 클라우드의 Claude 가 대신 답함', fix: null, lastOkAt: r.seenAt };
  });
  await guard('claude_routine', 'Claude 클라우드(루틴)', async () => {
    const base = { key: 'claude_routine', label: 'Claude 클라우드(루틴)' };
    if (!(await routineStatus(env, now)).enabled) return { ...base, state: 'disconnected', detail: '미설정', fix: '선택 기능입니다. 쓰려면 docs/CLAUDE_ROUTINE.md 순서대로 등록하세요.', basis: '저장된 설정' };
    const j = await first<{ status: string; created_at: string; error: string | null }>(env.DB, `SELECT status, created_at, error FROM claude_jobs WHERE executor = 'cloud' ORDER BY created_at DESC LIMIT 1`);
    const lastOkAt = (await first<{ t: string | null }>(env.DB, `SELECT MAX(finished_at) AS t FROM claude_jobs WHERE executor = 'cloud' AND status = 'done'`))?.t ?? null;
    const basis = '마지막 호출과 회신 기록. 점검하려고 루틴을 부르지는 않음';
    if (!j) return { ...base, state: 'unknown', detail: '설정됨. 호출 기록이 없어 동작은 확인 못 함', fix: null, basis, lastOkAt };
    const when = fmtKst(new Date(j.created_at));
    if (j.status === 'done') return { ...base, state: 'healthy', detail: `마지막 호출(${when})의 회신을 받음`, fix: null, basis, lastOkAt };
    if (j.status === 'running') return { ...base, state: 'unknown', detail: `회신을 기다리는 중(${when} 시작)`, fix: null, basis, lastOkAt };
    if (j.status === 'failed') return { ...base, state: 'degraded', detail: `마지막 호출(${when}) 실패: ${j.error ?? '이유 모름'}`, fix: 'claude.ai 의 루틴이 켜져 있는지, 토큰과 네트워크 허용 주소가 맞는지 확인하세요.', basis, lastOkAt };
    return { ...base, state: 'unknown', detail: `마지막 호출(${when})이 끝나지 않고 닫힘`, fix: null, basis, lastOkAt };
  });

  if (mode === 'full') {
    await guard('automatehq', 'AutoMateHQ', async () => {
      const hq = await loadHq(env, deps);
      return { key: 'automatehq', label: 'AutoMateHQ', state: hq.available ? (hq.openIncidents.length ? 'degraded' : 'healthy') : 'disconnected', detail: hq.available ? (hq.openIncidents.length ? `열린 장애 ${hq.openIncidents.length}건` : '스냅샷 정상') : (hq.reason ?? '읽기 실패'), fix: hq.available ? null : 'Service Binding(HQ)·RANG_LINK_SECRET 을 확인하세요.', basis: '방금 스냅샷 조회', lastOkAt: hq.available ? now.toISOString() : null };
    });
    await guard('morningbrief', 'MorningBrief', async () => {
      const b = await loadBrief(env, deps);
      const late = Object.values(b.services).filter((s) => s && s.state !== 'ok').length;
      return { key: 'morningbrief', label: 'MorningBrief', state: b.available ? (late ? 'degraded' : 'healthy') : 'disconnected', detail: b.available ? (late ? `오늘 늦거나 빠진 서비스 ${late}개` : '오늘 내보내기 정상') : (b.reason ?? '읽기 실패'), fix: b.available ? null : '토큰 만료면 GitHub 에서 rang-read 를 재발급해 직접 등록하세요(랭이 하지 않음).', basis: '방금 내보내기 조회', lastOkAt: b.available ? now.toISOString() : null };
    });
  } else {
    add({ key: 'automatehq', label: 'AutoMateHQ', state: env.APP_MODE === 'demo' || (env.HQ && env.RANG_LINK_SECRET) ? 'unknown' : 'disconnected', detail: env.HQ && env.RANG_LINK_SECRET ? '설정됨(빠른 점검은 실제로 읽지 않음)' : '바인딩·비밀 없음', fix: null, basis: '저장된 설정' });
    add({ key: 'morningbrief', label: 'MorningBrief', state: env.APP_MODE === 'demo' || (env.RANG_READ_TOKEN && env.RANG_SHARE_KEY) ? 'unknown' : 'disconnected', detail: env.RANG_READ_TOKEN ? '설정됨(빠른 점검은 실제로 읽지 않음)' : '토큰 없음', fix: null, basis: '저장된 설정' });
  }
  const kakao = await kakaoConnected(env).catch(() => null);
  const kakaoExpired = !!kakao?.refreshExp && Date.parse(kakao.refreshExp) <= now.getTime();
  await guard('kakao', '카카오', async () => {
    const base = { key: 'kakao', label: '카카오' };
    if (!kakao?.connected) return { ...base, state: 'disconnected', detail: '연결 전', fix: '설정 → 알림 → 카카오 연결', basis: '저장된 설정' };
    // 카카오가 접수한 시각. 기기가 받았는지는 카카오가 알려 주지 않는다
    const lastOkAt = (await first<{ t: string | null }>(env.DB, `SELECT MAX(created_at) AS t FROM notifications WHERE kakao_accepted = 1`).catch(() => null))?.t ?? null;
    const until = kakao.refreshExp ? kstDay(new Date(kakao.refreshExp)) : null;
    const again = '설정 → 알림에서 다시 연결(동의 화면의 메시지 권한 확인)';
    const basis = '저장된 만료일과 마지막 발송 기록. 받았는지는 확인 불가';
    if (kakaoExpired) return { ...base, state: 'disconnected', detail: `연결이 ${until}에 만료됨`, fix: again, basis, lastOkAt };
    // 실패 기록은 다음 성공 때 지워지므로, 남아 있으면 아직 해결되지 않은 것이다
    if (kakao.lastError) return { ...base, state: 'degraded', detail: `${fmtKst(new Date(kakao.lastError.at))} 발송 실패(${kakao.lastError.status > 0 ? `HTTP ${kakao.lastError.status}` : '연결·토큰 오류'}) 뒤 성공 없음${until ? `. ${until}까지` : ''}`, fix: again, basis, lastOkAt };
    if (kakao.refreshExp && Date.parse(kakao.refreshExp) - now.getTime() < KAKAO_WARN_MS) return { ...base, state: 'degraded', detail: `연결이 ${until}에 만료 예정`, fix: again, basis, lastOkAt };
    return lastOkAt ? { ...base, state: 'healthy', detail: `연결됨${until ? `. ${until}까지` : ''}`, fix: null, basis, lastOkAt } : { ...base, state: 'unknown', detail: `연결됨${until ? `. ${until}까지` : ''}. 보낸 기록이 없어 동작은 확인 못 함`, fix: null, basis };
  });
  await guard('push', '웹 푸시', async () => {
    const base = { key: 'push', label: '웹 푸시', basis: '등록된 기기 수와 기기가 내용을 가져간 기록' };
    if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return { ...base, state: 'disconnected', detail: 'VAPID 키 없음', fix: null };
    const n = (await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM push_subscriptions`))?.n ?? 0;
    const lastOkAt = (await first<{ t: string | null }>(env.DB, `SELECT MAX(delivered_at) AS t FROM notifications`).catch(() => null))?.t ?? null;
    const only = kakao?.connected && !kakaoExpired ? '알림이 카카오로만 감. 카카오가 끊기면 받을 곳이 없음' : '지금 알림을 받을 곳이 없음';
    if (!n) return { ...base, state: 'disconnected', detail: `받을 기기 0대. ${only}`, fix: '휴대폰에서 홈 화면에 추가 → 설정 → 알림 → 켜기', lastOkAt };
    return lastOkAt ? { ...base, state: 'healthy', detail: `등록된 기기 ${n}대`, fix: null, lastOkAt } : { ...base, state: 'unknown', detail: `등록된 기기 ${n}대. 기기가 받은 기록은 아직 없음`, fix: null };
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
