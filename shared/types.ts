// 프런트·Worker 공용 정의(타입·상수만 — zod 스키마는 shared/schemas.ts, 프런트 번들에 넣지 않음).
// 문자열 값은 D1에 그대로 저장되므로 바꾸지 않는다.

// ---------------- 얼굴 상태 ----------------
export const FACE_STATES = ['idle', 'listening', 'thinking', 'working', 'speaking', 'alert'] as const;
export type FaceState = (typeof FACE_STATES)[number];
export const FACE_STATE_LABEL: Record<FaceState, string> = {
  idle: '대기',
  listening: '듣는 중',
  thinking: '생각 중',
  working: '작업 중',
  speaking: '말하는 중',
  alert: '확인 필요',
};

// ---------------- 위험 등급 (AutoMateHQ policy.ts 와 같은 정의) ----------------
export const RISK_LEVELS = ['A0', 'A1', 'A2', 'A3', 'A4'] as const;
export type Risk = (typeof RISK_LEVELS)[number];
export const RISK_RANK: Record<Risk, number> = { A0: 0, A1: 1, A2: 2, A3: 3, A4: 4 };
export const RISK_LABEL: Record<Risk, string> = {
  A0: '읽기 전용',
  A1: '나에게만 영향',
  A2: '등록된 자동화 실행',
  A3: '외부 변경',
  A4: '차단',
};
export type ApprovalPolicy = 'none' | 'required' | 'blocked';

// ---------------- 작업 ----------------
export const TASK_STATUSES = ['planned', 'awaiting_approval', 'running', 'done', 'failed', 'cancelled'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  planned: '계획됨',
  awaiting_approval: '승인 대기',
  running: '실행 중',
  done: '완료',
  failed: '실패',
  cancelled: '취소됨',
};

export interface TaskEventDto {
  at: string;
  kind: string;
  text: string;
}
export interface TaskDto {
  id: string;
  title: string;
  status: TaskStatus;
  risk: Risk;
  /** 승인 카드 문구: 무엇을 / 어디에 / 되돌릴 수 있는지 */
  what: string;
  where: string;
  reversible: string;
  dueAt: string | null;
  createdAt: string;
  events: TaskEventDto[];
}

// ---------------- 출처 칩 ----------------
export interface SourceChip {
  label: string;
  href: string | null;
}

// ---------------- 기억 ----------------
export const MEMORY_KINDS = ['preference', 'person', 'plan', 'fact'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export const MEMORY_KIND_LABEL: Record<MemoryKind, string> = {
  preference: '취향',
  person: '사람',
  plan: '계획',
  fact: '사실',
};
export interface MemoryDto {
  id: string;
  kind: MemoryKind;
  text: string;
  source: 'user_said' | 'user_confirmed';
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

// ---------------- 대화 스트림(SSE) ----------------
export type ChatEvent =
  | { type: 'state'; state: FaceState; tool?: string }
  | { type: 'delta'; text: string }
  | { type: 'sources'; sources: SourceChip[] }
  | { type: 'approval'; task: TaskDto }
  | { type: 'memory_confirm'; kind: MemoryKind; text: string }
  | { type: 'handoff'; title: string; links: SourceChip[]; checklist: string[] }
  | { type: 'budget'; saving: boolean }
  | { type: 'done'; provider: string };


// ---------------- 판독값(오늘 데이터) ----------------
export interface Readout {
  key: string;
  label: string;
  value: string;
  /** ok | stale(오늘 것 아님) | missing */
  state: 'ok' | 'stale' | 'missing';
  href: string | null;
}

// ---------------- 설정 ----------------
export interface SettingsDto {
  honorific: string;
  speech: 'formal' | 'casual';
  wakeWord: boolean;
  tts: boolean;
  glyphSet: 'latin' | 'hangul';
  renderMode: 'ascii' | 'dither' | 'mixed';
}
export const DEFAULT_SETTINGS: SettingsDto = {
  honorific: '',
  speech: 'formal',
  wakeWord: false,
  tts: true,
  glyphSet: 'latin',
  renderMode: 'mixed',
};
