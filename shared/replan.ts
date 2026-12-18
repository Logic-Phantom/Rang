// R50-02 일정 재계획: 고정 일정 + 완충(준비·이동·휴식)을 뺀 가용 구간에서 후보 최대 3개.
export interface ReplanRequest {
  title: string;
  /** 요청한 범위(KST 를 UTC ISO 로) */
  windowStart: string;
  windowEnd: string;
  durationMin: number;
  splittable: boolean;
  /** 고정 일정 앞·뒤 완충(분). 사용자가 말했거나 설정한 값만 */
  bufferBeforeMin: number;
  bufferAfterMin: number;
  deadline: string | null;
}
export interface ReplanPart {
  start: string;
  end: string;
}
export interface ReplanCandidate {
  no: number;
  parts: ReplanPart[];
  /** 만들 일정 수(변경 건수) */
  changes: number;
  /** 요청 범위 밖이면 true(사용자 동의 필요) */
  outsideWindow: boolean;
  violations: string[];
  note: string;
}
export interface ReplanProposalDto {
  id: string;
  request: ReplanRequest;
  candidates: ReplanCandidate[];
  /** 범위 안에 후보가 없을 때의 이유와 다른 선택지(범위 연장·분할·다른 날) */
  shortfall: { reason: string; extend: ReplanCandidate | null; split: ReplanCandidate | null; otherDay: ReplanCandidate | null } | null;
  /** 계산에 쓴 고정 일정과 버전(바뀌면 이 제안만 다시 계산) */
  evidence: { eventId: string; etag: string | null; title: string; start: string; end: string }[];
  computedAt: string;
  expiresAt: string;
}
