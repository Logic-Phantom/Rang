// R45-04 알림 정책(순수 함수). 모든 발송 후보가 여기서 "지금 보냄 / 묶음 / 기다림 / 앱 안 / 기록만"으로 갈린다.
// P0 긴급 · P1 중요 · P2 묶음 · P3 앱 안 · P4 기록만.
// - 조용한 시간: P0 도 기본은 기다린다. 사용자가 "중요 장애는 밤에도"(criticalAtNight)를 켠 경우만 예외
// - 사용자가 시각을 정한 것(리마인더·루틴·저녁 정리)은 그 시각에 보낸다(explicit)
// - 하루 상한을 넘은 P1 은 묶음으로 내린다
import type { AlertPriority } from '../../../shared/alerts';

export const DAILY_CAP = 12;
export const BUNDLE_INTERVAL_MS = 3 * 3600_000;
/** 같은 원인이라도 이보다 오래 떨어지면 다른 사건 */
export const INCIDENT_WINDOW_MS = 12 * 3600_000;
/** 보냈는데 조치 없이 이만큼 다시 오면 앱 안으로 내린다(P2 이하) */
export const IGNORE_DEMOTE_AFTER = 3;

export const KIND_LABEL: Record<string, string> = {
  incident: '자동화 장애',
  automation_failed: '자동화 실패',
  automation: '조건부 자동화',
  workflow_failed: 'GitHub 실행 실패',
  brief_missing: '브리핑 지연',
  hq_incident: 'HQ 장애',
  integration_error: '연동 오류',
  auth_error: '인증 만료',
  oauth: '다시 연결 필요',
  change: '변화',
  market: '시장 변동',
  fixedcost: '고정비',
  cheongyak: '청약',
  task_waiting: '작업 확인 필요',
  task_failed: '작업 실패',
  task_done: '작업 완료',
  routine: '루틴',
  claude: 'Claude 결과',
  life_due: '생활 마감',
  price: '가격 감시',
  reminder: '리마인더',
  evening_review: '저녁 정리',
  info: '참고',
  health: '자동화 건강검진',
  commitment: '약속 확인',
  decision: '결정 재검토',
};

export const DEFAULT_PRIORITY: Record<string, AlertPriority> = {
  incident: 'P1',
  hq_incident: 'P0',
  automation_failed: 'P1',
  automation: 'P1',
  workflow_failed: 'P1',
  brief_missing: 'P2',
  integration_error: 'P2',
  auth_error: 'P1',
  oauth: 'P1',
  change: 'P2',
  market: 'P2',
  fixedcost: 'P2',
  cheongyak: 'P2',
  task_waiting: 'P1',
  task_failed: 'P1',
  task_done: 'P3',
  routine: 'P1',
  claude: 'P1',
  life_due: 'P1',
  price: 'P2',
  reminder: 'P1',
  evening_review: 'P1',
  info: 'P4',
  health: 'P3',
  commitment: 'P3',
  decision: 'P3',
};

/** 앱 안에만 보이는 종류(D-67). 중요도를 올려도 푸시·카카오로 보내지 않는다 */
export const APP_ONLY_KINDS: ReadonlySet<string> = new Set(['health', 'commitment', 'decision']);

/** 밖으로 보낼 근거가 하나라도 있는 알림(SQL 조건). 원본이 모두 모닝브리핑·HQ 카톡으로 이미 온 것(via, D-84)이거나 앱 안 전용이면 앱 안에만 둔다 */
export const SENDABLE_SQL = `(json_array_length(source_refs) = 0 OR EXISTS (SELECT 1 FROM json_each(source_refs) s WHERE json_extract(s.value, '$.via') IS NULL AND json_extract(s.value, '$.kind') NOT IN (${[...APP_ONLY_KINDS].map((k) => `'${k}'`).join(',')})))`;

export const RANK: Record<AlertPriority, number> = { P0: 0, P1: 1, P2: 2, P3: 3, P4: 4 };
export const higher = (a: AlertPriority, b: AlertPriority): AlertPriority => (RANK[a] <= RANK[b] ? a : b);

export type Decision = 'send' | 'bundle' | 'hold_quiet' | 'app' | 'log' | 'muted' | 'snoozed';

export interface DecideInput {
  priority: AlertPriority;
  explicit: boolean;
  muted: boolean;
  snoozedUntil: Date | null;
  now: Date;
  quiet: boolean;
  /** 사용자가 켠 "중요 장애는 조용한 시간에도" */
  p0AtNight: boolean;
  sentToday: number;
}

export function decide(i: DecideInput): Decision {
  if (i.muted) return 'muted';
  if (i.snoozedUntil && i.snoozedUntil > i.now) return 'snoozed';
  if (i.priority === 'P4') return 'log';
  if (i.priority === 'P3') return 'app';
  if (i.explicit) return 'send';
  if (i.priority === 'P0') return i.quiet && !i.p0AtNight ? 'hold_quiet' : 'send';
  if (i.quiet) return 'hold_quiet';
  if (i.priority === 'P1') return i.sentToday >= DAILY_CAP ? 'bundle' : 'send';
  return 'bundle';
}
