// R45-04 통합 알림·저녁 정리 공용 타입.
export const ALERT_PRIORITIES = ['P0', 'P1', 'P2', 'P3', 'P4'] as const;
export type AlertPriority = (typeof ALERT_PRIORITIES)[number];
export const ALERT_PRIORITY_LABEL: Record<AlertPriority, string> = {
  P0: '긴급',
  P1: '중요',
  P2: '묶음',
  P3: '앱 안',
  P4: '기록만',
};
export type AlertStatus = 'open' | 'snoozed' | 'resolved' | 'dismissed' | 'handled';
export const ALERT_STATUS_LABEL: Record<AlertStatus, string> = {
  open: '열림',
  snoozed: '미룸',
  resolved: '해결됨',
  dismissed: '이번만 무시',
  handled: '처리함',
};

/** 사건을 이룬 원본 한 줄(같은 원인 ID 로 묶인 것들). 원문 대신 짧은 제목·근거만 */
/** 랭보다 먼저 같은 내용을 카톡으로 보내는 곳: 모닝브리핑 · HQ(D-84) */
export type Via = 'brief' | 'hq';

export interface AlertSourceRef {
  kind: string;
  ref: string | null;
  title: string;
  detail: string | null;
  at: string;
  /** 있으면 그쪽 카톡으로 이미 온 내용 */
  via?: Via;
}

export interface AlertDto {
  id: string;
  causeKey: string;
  kind: string;
  kindLabel: string;
  priority: AlertPriority;
  title: string;
  detail: string | null;
  sources: AlertSourceRef[];
  dueAt: string | null;
  status: AlertStatus;
  snoozeUntil: string | null;
  firstAt: string;
  lastAt: string;
  occurrences: number;
  deliveredAt: string | null;
  /** 발송 실패(채널이 받지 않음) — 사용자가 무시한 것과 다르다 */
  deliveryError: string | null;
  /** 보냈는데 아무 조치 없이 같은 원인이 다시 온 횟수 */
  ignoredCount: number;
  taskId: string | null;
  href: string | null;
}

export const ALERT_ACTIONS = ['snooze30', 'tomorrow', 'ignore', 'mute_kind', 'priority', 'handled', 'to_task'] as const;
export type AlertAction = (typeof ALERT_ACTIONS)[number];
export const ALERT_ACTION_LABEL: Record<AlertAction, string> = {
  snooze30: '30분 뒤',
  tomorrow: '내일',
  ignore: '이번만 무시',
  mute_kind: '이 종류 끄기',
  priority: '중요도 바꾸기',
  handled: '이미 처리',
  to_task: '작업으로',
};

export interface AlertKindPrefDto {
  kind: string;
  label: string;
  muted: boolean;
  /** 사용자가 정한 중요도(없으면 기본값) */
  priority: AlertPriority | null;
  defaultPriority: AlertPriority;
}

// ---------------- 저녁 정리 ----------------
export interface EveningItemDto {
  /** 다시 계획할 때 쓰는 키(task:<id> | cal:<id>) */
  key: string;
  title: string;
  at: string | null;
  source: string;
  /** 고를 수 있는지(외부 일정은 승인 카드로) */
  replannable: boolean;
  external: boolean;
}
export interface EveningReviewDto {
  day: string;
  createdAt: string;
  updatedAt: string;
  planned: EveningItemDto[];
  done: EveningItemDto[];
  remaining: EveningItemDto[];
  tomorrow: EveningItemDto[];
  deadlines: EveningItemDto[];
  /** 갱신 오류·오래된 데이터(출처·마지막 시각) */
  errors: { source: string; text: string }[];
  /** 이미 다시 계획한 것: key → 결과(같은 날 다시 눌러도 중복 0) */
  replanned: Record<string, { kind: 'moved' | 'card'; taskId: string | null; at: string }>;
}
export interface EveningPrefsDto {
  on: boolean;
  /** "21:00"(KST) */
  time: string;
}
export const DEFAULT_EVENING_PREFS: EveningPrefsDto = { on: true, time: '21:00' };
