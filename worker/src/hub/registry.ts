// Connector & Permission Hub(랭 3.0 §4). 흩어져 있던 연동을 한 목록으로 본다. 기존 커넥터 코드는 그대로 쓰고,
// 여기서는 ① 커넥터·액션 정의(기존 도구에 연결, 새 도구를 만들지 않음) ② 상태 계산(D1·환경만, 외부 호출 없음) ③ 권한 결합만 한다.
// 권한 결합 규칙: 사용자 설정은 A0~A4 정책보다 넓게 열 수 없다. A4 는 어떤 설정으로도 열리지 않고, A3 에는 "허용"이 없다.
import { logSafe } from '../privacy/policy';
import type { ApprovalPolicy, ConnectorActionDto, ConnectorDto, ConnectorStatus, PermissionMode, Risk } from '../../../shared/types';
import type { Env } from '../env';
import { all, first, run } from '../lib/db';
import { kakaoConnected } from '../connectors/kakao';
import { calendarStatus } from '../connectors/gcal';
import { runnerOnline } from '../claude/jobs';
import { researchBudget } from '../research/compare';
import { usageToday } from '../agent/repo';
import { workflowList } from '../workflows/tracker';

export interface ActionDef {
  id: string;
  label: string;
  /** 기존 도구 레지스트리의 이름 */
  tools: string[];
  risk: Risk;
}
export interface ConnectorDef {
  id: string;
  name: string;
  category: string;
  description: string;
  authType: ConnectorDto['authType'];
  usageLimit: string | null;
  manageHref: string | null;
  actions: ActionDef[];
}

export const CONNECTORS: ConnectorDef[] = [
  {
    id: 'google_calendar',
    name: 'Google 캘린더',
    category: '일정',
    description: '기본 캘린더 읽기·빈 시간 확인·일정 만들기/바꾸기/지우기',
    authType: 'oauth',
    usageLimit: 'Calendar API 무료 할당량, 2분 캐시',
    manageHref: '/settings#calendar',
    actions: [
      { id: 'list_events', label: '일정 조회', tools: ['calendar_list'], risk: 'A0' },
      { id: 'find_free_time', label: '빈 시간 확인', tools: ['calendar_free'], risk: 'A0' },
      { id: 'create_event', label: '일정 등록', tools: ['calendar_create'], risk: 'A3' },
      { id: 'update_event', label: '일정 수정', tools: ['calendar_update'], risk: 'A3' },
      { id: 'delete_event', label: '일정 삭제', tools: ['calendar_delete'], risk: 'A3' },
    ],
  },
  {
    id: 'github_actions',
    name: 'GitHub Actions',
    category: '자동화',
    description: '허용 목록의 워크플로 재실행과 실행 결과 추적',
    authType: 'token',
    usageLimit: '토큰당 5,000회/시간, 실행당 확인 최대 30회',
    manageHref: null,
    actions: [
      { id: 'list_workflows', label: '실행 결과 조회', tools: ['workflow_status'], risk: 'A0' },
      { id: 'dispatch_workflow', label: '워크플로 재실행', tools: ['workflow_rerun'], risk: 'A2' },
    ],
  },
  {
    id: 'morningbrief',
    name: 'MorningBrief',
    category: '생활 정보',
    description: '아침 브리핑 내보내기(날씨·고정비·시장·청약) 읽기',
    authType: 'token',
    usageLimit: '5분 캐시',
    manageHref: null,
    actions: [{ id: 'read_brief', label: '브리핑 읽기', tools: ['briefing_today', 'weather', 'fixed_cost', 'market', 'cheongyak'], risk: 'A0' }],
  },
  {
    id: 'automatehq',
    name: 'AutoMateHQ',
    category: '자동화',
    description: 'HQ 운영 상태 스냅샷 읽기(Service Binding)',
    authType: 'binding',
    usageLimit: null,
    manageHref: null,
    actions: [{ id: 'read_status', label: '운영 상태 읽기', tools: ['hq_status'], risk: 'A0' }],
  },
  {
    id: 'kakao',
    name: '카카오톡 나에게 보내기',
    category: '알림',
    description: '리마인더·변화·작업 알림을 나에게만 보낸다(남에게 보내는 기능 없음)',
    authType: 'oauth',
    usageLimit: '리프레시 토큰 약 60일',
    manageHref: '/settings#push',
    actions: [],
  },
  {
    id: 'web_push',
    name: '웹 푸시',
    category: '알림',
    description: '내용 없는 푸시(서비스 워커가 내용을 가져감)',
    authType: 'none',
    usageLimit: '기기 최대 10대',
    manageHref: '/settings#push',
    actions: [],
  },
  {
    id: 'web_read',
    name: '공개 웹 읽기',
    category: '웹',
    description: '사용자가 준 공개 URL 만 안전하게 읽고 비교, 로그인이 필요한 일은 사용자에게 넘김',
    authType: 'none',
    usageLimit: '하루 읽기 한도(RESEARCH_DAILY_FETCH_LIMIT), 조사당 URL 5개',
    manageHref: null,
    actions: [
      { id: 'read_page', label: '페이지 읽기', tools: ['research'], risk: 'A1' },
      { id: 'compare_pages', label: '여러 페이지 비교', tools: ['research_compare'], risk: 'A1' },
      { id: 'guided_handoff', label: '직접 진행 안내', tools: ['handoff', 'web_handoff', 'call_script'], risk: 'A1' },
    ],
  },
  {
    id: 'claude_runner',
    name: 'PC 의 Claude',
    category: '선택 실행(로컬)',
    description: 'PC 러너가 켜져 있을 때만: 웹 검색·실제 크롬 읽기. 꺼져 있으면 claude.ai 링크',
    authType: 'runner',
    usageLimit: 'PC 가 켜져 있을 때만',
    manageHref: '/settings#claude',
    actions: [
      { id: 'ask_web', label: '웹에서 찾기', tools: ['claude_ask'], risk: 'A2' },
      { id: 'browse_chrome', label: '실제 크롬으로 읽기', tools: ['claude_browse'], risk: 'A3' },
      { id: 'read_result', label: '결과 보기', tools: ['claude_result'], risk: 'A0' },
    ],
  },
  {
    id: 'knowledge',
    name: '내 정보 출처',
    category: '기억',
    description: '포트폴리오·블로그·GitHub 공개 저장소·드라이브(읽기)',
    authType: 'none',
    usageLimit: '6시간마다 동기화',
    manageHref: '/settings#knowledge',
    actions: [{ id: 'read_knowledge', label: '내 자료 찾기', tools: ['about_me'], risk: 'A0' }],
  },
  {
    id: 'life',
    name: '생활 정보',
    category: '기억',
    description: 'Inbox·생활 장부·기념일·가격 감시(내 D1, 암호화 저장)',
    authType: 'none',
    usageLimit: '가격 확인 하루 10회·상품 20개',
    manageHref: '/life',
    actions: [
      { id: 'collect', label: '생활 정보 받기', tools: ['inbox_add'], risk: 'A1' },
      { id: 'read_life', label: '생활 장부·기념일 조회', tools: ['life_query', 'people_dates', 'price_watch_list'], risk: 'A0' },
      { id: 'price_watch', label: '가격 감시 등록', tools: ['price_watch_add'], risk: 'A1' },
    ],
  },
  {
    id: 'gmail',
    name: 'Gmail',
    category: '기억',
    description: '기본 꺼짐. 메일은 붙여 넣기·.eml 가져오기로 정리',
    authType: 'oauth',
    usageLimit: '연결 안 함',
    manageHref: '/life#mail',
    actions: [{ id: 'mail_help', label: '메일 정리 안내', tools: ['mail_status'], risk: 'A0' }],
  },
  {
    id: 'workers_ai',
    name: 'Workers AI',
    category: 'AI',
    description: '복합 요청의 함수 호출·계획(규칙으로 안 될 때만)',
    authType: 'binding',
    usageLimit: '하루 1만 뉴런, 80%부터 절약 모드',
    manageHref: null,
    actions: [],
  },
  {
    id: 'gemini',
    name: 'Gemini',
    category: 'AI',
    description: '개인 데이터 없는 일반 질문만',
    authType: 'token',
    usageLimit: 'GEMINI_DAILY_LIMIT',
    manageHref: null,
    actions: [],
  },
];

const TOOL_INDEX = new Map<string, { connector: ConnectorDef; action: ActionDef }>();
for (const c of CONNECTORS) for (const a of c.actions) for (const t of a.tools) TOOL_INDEX.set(t, { connector: c, action: a });
export const actionForTool = (tool: string) => TOOL_INDEX.get(tool) ?? null;
export const connectorById = (id: string) => CONNECTORS.find((c) => c.id === id) ?? null;

// ---------------- 권한 ----------------
export function defaultMode(risk: Risk): PermissionMode {
  if (risk === 'A4') return 'deny';
  return risk === 'A2' || risk === 'A3' ? 'ask' : 'allow';
}
/** 고를 수 있는 모드: A3 는 허용 없음(항상 승인), A4 는 거부뿐 */
export function modesFor(risk: Risk): PermissionMode[] {
  if (risk === 'A4') return ['deny'];
  if (risk === 'A3') return ['ask', 'deny'];
  return ['allow', 'ask', 'deny'];
}

/**
 * 기본 정책(policy.ts)과 사용자 권한을 합친다. 결과는 기본보다 넓어질 수 없다.
 * - blocked(A4) 는 그대로 blocked
 * - deny → blocked, ask → required
 * - allow: A0·A1 은 기본 그대로, A2 는 기존 "A2 허용 목록"과 같은 뜻(자동 실행), A3 는 허용이 없으므로 required
 */
export function combinePolicy(base: ApprovalPolicy, risk: Risk, mode: PermissionMode): ApprovalPolicy {
  if (base === 'blocked' || risk === 'A4') return 'blocked';
  if (mode === 'deny') return 'blocked';
  if (mode === 'ask') return 'required';
  if (risk === 'A2') return 'none';
  if (risk === 'A3') return 'required';
  return base;
}

interface PermRow {
  connector_id: string;
  action_id: string;
  mode: PermissionMode;
  expires_at: string | null;
  once: number;
}
interface StateRow {
  connector_id: string;
  enabled: number;
  last_connected_at: string | null;
  last_checked_at: string | null;
  last_error: string | null;
  last_error_at: string | null;
}

/** 유효한 사용자 권한(만료됐거나 허용 목록 밖이면 null) */
function effective(row: PermRow | null | undefined, risk: Risk, now: Date): PermRow | null {
  if (!row) return null;
  if (row.expires_at && new Date(row.expires_at) <= now) return null;
  if (!modesFor(risk).includes(row.mode)) return null;
  return row;
}

export interface HubDecision {
  policy: ApprovalPolicy;
  /** 허브 때문에 막혔거나 승인이 필요해졌을 때 사용자에게 보일 이유 */
  reason: string | null;
  connectorId: string | null;
  actionId: string | null;
  /** 한 번만 허용을 썼다(실행 뒤 되돌린다) */
  consumeOnce: boolean;
}

/** 도구 하나에 대한 최종 정책. 커넥터에 속하지 않은 도구(기억·리마인더·작업 등 내부 기능)는 기본 정책 그대로 */
export async function hubPolicy(env: Env, now: Date, tool: string, risk: Risk, base: ApprovalPolicy): Promise<HubDecision> {
  const hit = actionForTool(tool);
  if (!hit) return { policy: base, reason: null, connectorId: null, actionId: null, consumeOnce: false };
  const { connector, action } = hit;
  let state: StateRow | null;
  let perm: PermRow | null;
  try {
    state = await first<StateRow>(env.DB, `SELECT * FROM connector_state WHERE connector_id = ?`, connector.id);
    perm = await first<PermRow>(env.DB, `SELECT * FROM connector_permissions WHERE connector_id = ? AND action_id = ?`, connector.id, action.id);
  } catch {
    // 마이그레이션 0006 적용 전(테이블 없음): 기존 정책 그대로(2.0 동작 보존)
    return { policy: base, reason: null, connectorId: connector.id, actionId: action.id, consumeOnce: false };
  }
  if (state && state.enabled === 0) return { policy: 'blocked', reason: `${connector.name} 연결을 꺼 두었어요. 설정 → 연결된 서비스에서 켤 수 있어요.`, connectorId: connector.id, actionId: action.id, consumeOnce: false };
  const row = effective(perm, action.risk, now);
  const mode = row?.mode ?? defaultMode(action.risk);
  const policy = combinePolicy(base, risk, mode);
  const reason = mode === 'deny' ? `${connector.name}의 “${action.label}” 권한을 거부로 두었어요. 설정 → 연결된 서비스에서 바꿀 수 있어요.` : null;
  return { policy, reason, connectorId: connector.id, actionId: action.id, consumeOnce: !!row?.once && policy !== 'blocked' };
}

/** 한 번만 허용을 썼으면 기본값으로 돌린다 */
export async function consumeOnce(env: Env, d: HubDecision): Promise<void> {
  if (!d.consumeOnce || !d.connectorId || !d.actionId) return;
  await run(env.DB, `DELETE FROM connector_permissions WHERE connector_id = ? AND action_id = ? AND once = 1`, d.connectorId, d.actionId);
}

/** 승인 후 실행 직전 검사: 카드를 만든 뒤 권한을 거부로 바꿨거나 커넥터를 껐으면 실행하지 않는다 */
export async function permissionRevoked(env: Env, now: Date, tool: string, risk: Risk): Promise<string | null> {
  const d = await hubPolicy(env, now, tool, risk, 'required');
  return d.policy === 'blocked' ? (d.reason ?? '권한이 없어 실행하지 않았어요.') : null;
}

export class PermissionError extends Error {}

export async function setPermission(env: Env, now: Date, connectorId: string, actionId: string, input: { mode: PermissionMode | null; expiresAt?: string | null; once?: boolean }): Promise<void> {
  const c = connectorById(connectorId);
  const a = c?.actions.find((x) => x.id === actionId);
  if (!c || !a) throw new PermissionError('없는 커넥터 또는 액션입니다.');
  if (input.mode === null) {
    await run(env.DB, `DELETE FROM connector_permissions WHERE connector_id = ? AND action_id = ?`, connectorId, actionId);
    return;
  }
  if (!modesFor(a.risk).includes(input.mode)) throw new PermissionError(a.risk === 'A3' ? '외부 변경(A3)은 항상 승인이 필요해서 “허용”으로 바꿀 수 없어요.' : '이 작업에는 고를 수 없는 권한입니다.');
  if (input.expiresAt && new Date(input.expiresAt) <= now) throw new PermissionError('만료 시각은 지금보다 뒤여야 합니다.');
  await run(
    env.DB,
    `INSERT INTO connector_permissions (connector_id, action_id, mode, expires_at, once, updated_at) VALUES (?,?,?,?,?,?)
     ON CONFLICT(connector_id, action_id) DO UPDATE SET mode=excluded.mode, expires_at=excluded.expires_at, once=excluded.once, updated_at=excluded.updated_at`,
    connectorId,
    actionId,
    input.mode,
    input.expiresAt ?? null,
    input.once ? 1 : 0,
    now.toISOString(),
  );
}

export async function setConnectorEnabled(env: Env, now: Date, connectorId: string, enabled: boolean): Promise<void> {
  if (!connectorById(connectorId)) throw new PermissionError('없는 커넥터입니다.');
  await run(
    env.DB,
    `INSERT INTO connector_state (connector_id, enabled, updated_at) VALUES (?,?,?) ON CONFLICT(connector_id) DO UPDATE SET enabled=excluded.enabled, updated_at=excluded.updated_at`,
    connectorId,
    enabled ? 1 : 0,
    now.toISOString(),
  );
}

/** 커넥터 실행 결과를 남긴다(실패가 다른 커넥터로 번지지 않게 이 커넥터만 "일시적 오류"로 표시) */
export async function noteConnectorResult(env: Env, now: Date, tool: string, ok: boolean, error?: string): Promise<void> {
  const hit = actionForTool(tool);
  if (!hit) return;
  const at = now.toISOString();
  try {
    if (ok)
      await run(
        env.DB,
        `INSERT INTO connector_state (connector_id, enabled, last_connected_at, last_checked_at, last_error, last_error_at, updated_at) VALUES (?,1,?,?,NULL,NULL,?)
         ON CONFLICT(connector_id) DO UPDATE SET last_connected_at=excluded.last_connected_at, last_checked_at=excluded.last_checked_at, last_error=NULL, last_error_at=NULL, updated_at=excluded.updated_at`,
        hit.connector.id,
        at,
        at,
        at,
      );
    else
      await run(
        env.DB,
        `INSERT INTO connector_state (connector_id, enabled, last_checked_at, last_error, last_error_at, updated_at) VALUES (?,1,?,?,?,?)
         ON CONFLICT(connector_id) DO UPDATE SET last_checked_at=excluded.last_checked_at, last_error=excluded.last_error, last_error_at=excluded.last_error_at, updated_at=excluded.updated_at`,
        hit.connector.id,
        at,
        (error ?? '실패').slice(0, 200),
        at,
        at,
      );
  } catch (err) {
    console.error('connector_note_failed', logSafe((err as Error)?.message ?? String(err)));
  }
}

// ---------------- 상태(D1·환경만, 외부 호출 없음) ----------------
const RECENT_ERROR_MS = 24 * 3600_000;

export async function connectorStatusOf(env: Env, now: Date, id: string, state: StateRow | undefined): Promise<ConnectorStatus> {
  if (state && state.enabled === 0) return 'disabled';
  const recentError = state?.last_error_at && now.getTime() - new Date(state.last_error_at).getTime() < RECENT_ERROR_MS && (!state.last_connected_at || state.last_error_at > state.last_connected_at);
  const demo = env.APP_MODE === 'demo';
  let base: ConnectorStatus;
  switch (id) {
    case 'google_calendar': {
      const s = await calendarStatus(env);
      base = s.connected ? 'connected' : s.needsReauth ? 'auth_expired' : 'needs_connection';
      if (base === 'connected' && s.lastError && now.getTime() - new Date(s.lastError.at).getTime() < RECENT_ERROR_MS) base = 'temporary_error';
      break;
    }
    case 'github_actions':
      base = demo || (env.RANG_DISPATCH_TOKEN && workflowList(env).length) ? 'connected' : 'needs_connection';
      break;
    case 'morningbrief':
      base = demo || (env.RANG_READ_TOKEN && env.RANG_SHARE_KEY) ? 'connected' : 'needs_connection';
      break;
    case 'automatehq':
      base = demo || (env.HQ && env.RANG_LINK_SECRET) ? 'connected' : 'needs_connection';
      break;
    case 'kakao': {
      const k = await kakaoConnected(env);
      base = !k.connected ? 'needs_connection' : k.refreshExp && new Date(k.refreshExp) <= now ? 'auth_expired' : k.lastError && now.getTime() - new Date(k.lastError.at).getTime() < RECENT_ERROR_MS ? 'temporary_error' : 'connected';
      break;
    }
    case 'web_push': {
      const n = (await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM push_subscriptions`))?.n ?? 0;
      base = env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && n > 0 ? 'connected' : 'needs_connection';
      break;
    }
    case 'web_read':
      base = (await researchBudget(env, now)).left > 0 ? 'connected' : 'rate_limited';
      break;
    case 'claude_runner': {
      const r = await runnerOnline(env, now);
      base = r.online ? 'connected' : 'needs_connection';
      break;
    }
    case 'knowledge':
      base = 'connected';
      break;
    case 'life':
      base = 'connected';
      break;
    case 'gmail':
      // Gmail 연결은 구현하지 않았다(기본 꺼짐, docs/RANG4_GMAIL.md)
      base = 'needs_connection';
      break;
    case 'workers_ai': {
      const u = await usageToday(env.DB, now);
      base = !env.AI ? 'needs_connection' : u.neurons >= Number(env.NEURON_DAILY_LIMIT ?? 10_000) * 0.8 ? 'rate_limited' : 'connected';
      break;
    }
    case 'gemini': {
      const u = await usageToday(env.DB, now);
      base = !env.GEMINI_API_KEY ? 'needs_connection' : u.gemini_requests >= Number(env.GEMINI_DAILY_LIMIT ?? 200) * 0.8 ? 'rate_limited' : 'connected';
      break;
    }
    default:
      base = 'needs_connection';
  }
  if (base === 'connected' && recentError) return 'temporary_error';
  return base;
}

/** 설정 화면용 전체 목록. 한 커넥터의 상태 계산이 실패해도 나머지는 보인다(격리) */
export async function listConnectors(env: Env, now: Date): Promise<ConnectorDto[]> {
  const states = new Map((await all<StateRow>(env.DB, `SELECT * FROM connector_state`)).map((s) => [s.connector_id, s]));
  const perms = await all<PermRow>(env.DB, `SELECT * FROM connector_permissions`);
  const out: ConnectorDto[] = [];
  for (const c of CONNECTORS) {
    const st = states.get(c.id);
    let status: ConnectorStatus;
    try {
      status = await connectorStatusOf(env, now, c.id, st);
    } catch {
      status = 'temporary_error';
    }
    const actions: ConnectorActionDto[] = c.actions.map((a) => {
      const row = effective(
        perms.find((p) => p.connector_id === c.id && p.action_id === a.id),
        a.risk,
        now,
      );
      return { id: a.id, label: a.label, tools: a.tools, risk: a.risk, modes: modesFor(a.risk), mode: row?.mode ?? defaultMode(a.risk), custom: !!row, expiresAt: row?.expires_at ?? null, once: !!row?.once };
    });
    out.push({
      id: c.id,
      name: c.name,
      category: c.category,
      description: c.description,
      authType: c.authType,
      status,
      enabled: st ? st.enabled === 1 : true,
      usageLimit: c.usageLimit,
      lastConnectedAt: st?.last_connected_at ?? null,
      lastCheckedAt: st?.last_checked_at ?? null,
      lastError: st?.last_error ?? null,
      manageHref: c.manageHref,
      actions,
    });
  }
  return out;
}
