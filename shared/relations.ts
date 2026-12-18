// 랭 6.0(R60-03) 관계 조회와 개발 인수인계 — 공용 타입.

export const NODE_TYPES = ['project', 'goal', 'task', 'life', 'price', 'person', 'date', 'memory', 'inbox', 'workflow'] as const;
export type NodeType = (typeof NODE_TYPES)[number];
export const NODE_LABEL: Record<NodeType, string> = { project: '프로젝트', goal: '목표', task: '작업', life: '생활 장부', price: '가격 감시', person: '사람', date: '중요한 날', memory: '기억', inbox: 'Inbox 원본', workflow: '자동화' };

/** 명시적으로 저장된 연결(앞 7개)과 사용자가 직접 이은 것(related) */
export const REL_LABEL = {
  project_goal: '프로젝트의 목표',
  project_workflow: '프로젝트의 자동화',
  goal_task: '목표에서 만든 작업',
  step_task: '목표 단계의 작업',
  inbox_result: '원본에서 만든 기록',
  person_date: '사람의 날짜',
  related: '직접 이음',
} as const;
export type RelType = keyof typeof REL_LABEL;

export interface RelNodeDto {
  type: NodeType;
  id: string;
  title: string;
  href: string;
  depth: number;
}
export interface RelEdgeDto {
  relType: RelType;
  a: { type: NodeType; id: string };
  b: { type: NodeType; id: string };
  evidence: string;
  confirmed: boolean;
  validUntil: string | null;
}
export interface RelGraphDto {
  root: RelNodeDto;
  nodes: RelNodeDto[];
  edges: RelEdgeDto[];
  /** 건수·깊이 제한에 걸려 더 있을 수 있음 */
  truncated: boolean;
  /** 지워졌거나 만료됐거나 꺼져 있어 뺀 연결 수 */
  hidden: number;
  /** 사용자가 끊어 둔 연결(되돌릴 수 있음) */
  cut: (RelEdgeDto & { title: string })[];
}

/** 인수인계에 사용자가 적는 항목. project_events 의 note(ref='handoff:종류')로 저장한다 */
export const HANDOFF_NOTES = ['branch', 'change', 'file', 'decision', 'test_cmd', 'repro', 'risk', 'done_when'] as const;
export type HandoffNoteKind = (typeof HANDOFF_NOTES)[number];
export const HANDOFF_NOTE_LABEL: Record<HandoffNoteKind, string> = { branch: '브랜치', change: '구현 내용', file: '변경 파일', decision: '결정 사항', test_cmd: '테스트 명령', repro: '재현 절차', risk: '위험', done_when: '완료 기준' };

export interface HandoffDto {
  projectId: string;
  name: string;
  checkedAt: string;
  markdown: string;
  /** 비밀·개인정보로 보여 가린 곳 수 */
  redacted: number;
  /** 확인 못 한 항목 */
  unknown: string[];
  notes: { id: string; kind: HandoffNoteKind; text: string; at: string }[];
}
