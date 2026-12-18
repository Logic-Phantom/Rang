// 랭 5.0(R50-05) 프로젝트 관리 — 공용 타입
export const PROJECT_EVENT_KINDS = ['commit', 'merge', 'test', 'deploy', 'ops_check', 'note'] as const;
export type ProjectEventKind = (typeof PROJECT_EVENT_KINDS)[number];
export const PROJECT_EVENT_LABEL: Record<ProjectEventKind, string> = { commit: '커밋', merge: '병합', test: '테스트', deploy: '배포', ops_check: '운영 확인', note: '메모' };
export type ProjectEventStatus = 'ok' | 'failed' | 'pending' | 'unknown';
export const PROJECT_STATUS_LABEL: Record<ProjectEventStatus, string> = { ok: '성공', failed: '실패', pending: '진행 중', unknown: '미확인' };

export interface ProjectEventDto {
  id: string;
  kind: ProjectEventKind;
  status: ProjectEventStatus;
  ref: string | null;
  detail: string | null;
  at: string;
}

export interface ProjectDocDto {
  title: string;
  url: string;
}

/** 한 항목의 상태: 어디서 왔는지(기록·자동화·HQ)와 확인 못 한 이유를 함께 */
export interface ProjectSignal {
  label: string;
  status: ProjectEventStatus;
  at: string | null;
  detail: string;
  source: 'record' | 'workflow' | 'hq' | 'goal' | 'none';
}

export interface ProjectDto {
  id: string;
  name: string;
  aliases: string[];
  status: 'active' | 'paused' | 'done';
  goalId: string | null;
  repo: string | null;
  workflowKey: string | null;
  hqKey: string | null;
  deployUrl: string | null;
  docs: ProjectDocDto[];
  nextAction: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectOverviewDto extends ProjectDto {
  goal: { id: string; title: string; progress: string | null; nextAction: string | null } | null;
  /** 커밋·병합·테스트·배포·운영 확인을 따로 */
  stages: Record<Exclude<ProjectEventKind, 'note'>, ProjectSignal>;
  workflow: ProjectSignal | null;
  hq: ProjectSignal | null;
  /** 배포 뒤 운영 확인이 없거나 더 오래됨 */
  opsUnverified: boolean;
  /** 확인할 수 없는 것(비공개 저장소·로컬 미커밋 변경 등)과 이유 */
  cannotVerify: string[];
  recommend: { action: string; why: string } | null;
  /** 마지막으로 성공을 확인한 것(테스트·운영 확인). 프로젝트를 닫아도 남는다 */
  lastVerified: { label: string; at: string; detail: string | null } | null;
  events: ProjectEventDto[];
}
