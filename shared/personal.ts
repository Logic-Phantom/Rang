// 랭 5.0(R50-04) 개인화와 모드 — 공용 타입

export const MODES = ['general', 'focus', 'work', 'outing', 'sleep', 'meeting', 'saving', 'privacy'] as const;
export type Mode = (typeof MODES)[number];
/** 활동 모드는 한 번에 하나(새로 켜면 바뀜), 덧씌우는 모드(절약·프라이버시)는 함께 켤 수 있다 */
export const ACTIVITY_MODES = ['focus', 'work', 'outing', 'sleep', 'meeting'] as const satisfies readonly Mode[];
export const OVERLAY_MODES = ['saving', 'privacy'] as const satisfies readonly Mode[];
export const MODE_LABEL: Record<Mode, string> = { general: '일반', focus: '집중', work: '업무', outing: '외출', sleep: '수면', meeting: '회의', saving: '절약', privacy: '프라이버시' };
export const MODE_DESC: Record<Mode, string> = {
  general: '제한 없음',
  focus: '긴급(P0)·직접 정한 알림만 보내고 나머지는 끝날 때 유효한 것만 요약',
  work: '참고(P2) 알림을 모아 두고 끝날 때 요약',
  outing: '제한 없음(외출 중 표시)',
  sleep: '긴급·직접 정한 알림만, 음성 끔',
  meeting: '긴급·직접 정한 알림만, 음성 끔(말하던 것도 멈춤)',
  saving: 'AI 호출과 시간마다 하는 상황 계산을 멈추고 정해진 요청만 처리',
  privacy: '민감 화면·음성·알림 내용을 가림',
};

export interface ActiveMode {
  mode: Exclude<Mode, 'general'>;
  since: string;
  /** null = 직접 끌 때까지 */
  until: string | null;
}

/** 켜진 모드를 합친 실제 정책: 가장 제한적인 쪽이 이긴다 */
export interface ModePolicy {
  /** 'none' 그대로 / 'p2' 참고만 보류 / 'non_urgent' P0·직접 정한 알림 외 보류 */
  holdAlerts: 'none' | 'p2' | 'non_urgent';
  tts: boolean;
  ai: boolean;
  background: boolean;
  maskNotify: boolean;
  maskScreens: boolean;
}

export interface ModeSummaryDto {
  mode: Exclude<Mode, 'general'>;
  since: string;
  endedAt: string;
  /** 끝날 때 다시 확인해서 아직 유효한 것 */
  remaining: { id: string; kind: string; title: string; priority: string; dueAt: string | null }[];
  /** 모드 중 해결되거나 마감이 지나 닫은 것의 수 */
  closed: number;
  text: string;
}

export interface ModeStateDto {
  active: ActiveMode[];
  policy: ModePolicy;
  lastSummary: ModeSummaryDto | null;
  on: boolean;
}

// ---------------- 행동 관찰 ----------------
export interface ObservePrefsDto {
  /** 기본 꺼짐 */
  on: boolean;
  /** 서로 다른 평일 며칠 반복이면 제안할지(기본 3) */
  minDays: number;
  /** 마지막 관찰 뒤 며칠이 지나면 지울지 */
  expireDays: number;
}
export const DEFAULT_OBSERVE_PREFS: ObservePrefsDto = { on: false, minDays: 3, expireDays: 30 };

export interface ObservationDto {
  id: string;
  label: string;
  kind: 'routine_intent';
  count: number;
  days: string[];
  firstAt: string;
  lastAt: string;
  status: 'watching' | 'proposed' | 'confirmed' | 'rejected';
  evidence: string;
  /** 제안 기준: 서로 다른 평일 minDays 일 */
  criterion: string;
  expiresAt: string;
  memoryId: string | null;
}
