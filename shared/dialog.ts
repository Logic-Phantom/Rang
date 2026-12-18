// R45-03 연속 대화: 세션별 최근 목록·선택 대상·초안·미결 질문. 화면과 음성이 같은 상태를 쓴다.

/** 목록 한 줄. slot 은 아직 일정이 아닌 빈 시간 후보(id = 생활 장부 id). ref 는 원본의 안정 ID(cal:<이벤트 id>) — 목록 순서가 바뀌어도 같은 대상을 가리킨다 */
export interface DialogItem {
  ref: string;
  kind: 'event' | 'slot';
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  etag: string | null;
  /** slot: 이 시각 전에 끝나야 한다(반품 기한) */
  until?: string;
  /** 생활 장부에서 시작한 일정이면 그 기록 id */
  lifeId?: string;
}

/** 아직 실행하지 않은 변경값. 바뀔 때마다 이전 승인 카드는 취소하고 새 카드를 만든다 */
export interface DialogDraft {
  ref: string;
  tool: 'calendar_update' | 'calendar_create' | 'calendar_delete';
  start: string | null;
  end: string | null;
  remindBeforeMin: number | null;
  /** 지금 이 초안을 보여 주는 승인 카드 */
  taskId: string | null;
}

export interface DialogStateDto {
  list: DialogItem[];
  selectedRef: string | null;
  draft: DialogDraft | null;
  /** 되묻는 중인 질문(답을 기다림) */
  pending: { question: string; options: string[] } | null;
  version: number;
  expiresAt: string;
}

/** 문맥 만료(서버). 음성의 "이어 말하기 8초"(src/voice/speech.ts FOLLOW_UP_MS)와는 별개다 */
export const DIALOG_TTL_MS = 10 * 60_000;
