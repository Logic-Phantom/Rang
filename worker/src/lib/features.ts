// 랭 4.1~6.0 기능 플래그와 스키마 확인.
// - 새 표가 없으면(마이그레이션 전) 그 기능만 끄고 이유를 돌려준다(화면·답변에 표시).
// - 롤백: settings 'rang6.features' 에 { "<기능>": false } 를 넣으면 새 쓰기를 멈추고 기존 경로로 돈다.
import type { Db } from './db';
import { first } from './db';
import { getSetting, putSetting } from './kv';

export const FEATURES = {
  verify: { label: '실행 검증·단계 의존성', table: 'external_effects', migration: '0009_rang41.sql' },
  jobs: { label: '스케줄 복구', table: 'agenda_jobs', migration: '0009_rang41.sql' },
  backup: { label: '백업과 복구', table: 'backup_log', migration: '0009_rang41.sql' },
  evals: { label: '평가 기록', table: 'eval_runs', migration: '0009_rang41.sql' },
  inbox_multi: { label: 'Inbox 다중 등록', table: 'inbox_links', migration: '0010_rang45.sql' },
  timeline: { label: '통합 타임라인', table: 'inbox_links', migration: '0010_rang45.sql' },
  dialog: { label: '연속 대화 초안', table: 'dialog_drafts', migration: '0010_rang45.sql' },
  alerts: { label: '통합 알림', table: 'alert_items', migration: '0010_rang45.sql' },
  evening: { label: '저녁 정리', table: 'evening_reviews', migration: '0010_rang45.sql' },
  insight: { label: '상황 판단', table: 'insight_dismissals', migration: '0011_rang50.sql' },
  automation: { label: '조건부 자동화', table: 'automations', migration: '0011_rang50.sql' },
  personal: { label: '개인화와 모드', table: 'observations', migration: '0011_rang50.sql' },
  projects: { label: '프로젝트 관리', table: 'projects', migration: '0011_rang50.sql' },
  reports: { label: '월간·연간 보고서', table: 'monthly_rollups', migration: '0012_rang60.sql' },
  goaltrack: { label: '목표 추적과 반복 문제', table: 'goal_step_meta', migration: '0012_rang60.sql' },
  relations: { label: '관계 조회', table: 'relations', migration: '0012_rang60.sql' },
  ops: { label: '개인 운영(인박스·건강검진·결정과 약속)', table: 'record_history', migration: '0015_personal_ops.sql' },
} as const;
export type FeatureName = keyof typeof FEATURES;
export const FEATURES_KEY = 'rang6.features';

// 표 존재 여부는 DB 바인딩마다 한 번만 확인한다(표는 배포 중에 사라지지 않는다. 생기는 것은 다음 확인 때 반영)
const tableCache = new WeakMap<object, Map<string, boolean>>();

export async function tableExists(db: Db, table: string): Promise<boolean> {
  let m = tableCache.get(db);
  if (!m) tableCache.set(db, (m = new Map()));
  if (m.get(table) === true) return true;
  const r = await first<{ n: number }>(db, `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?`, table).catch(() => null);
  const ok = (r?.n ?? 0) > 0;
  if (ok) m.set(table, true);
  return ok;
}

export interface FeatureState {
  name: FeatureName;
  label: string;
  on: boolean;
  /** 꺼진 이유(사용자에게 그대로 보여 줌) */
  reason: string | null;
}

export async function featureState(db: Db, name: FeatureName): Promise<FeatureState> {
  const f = FEATURES[name];
  if (!(await tableExists(db, f.table))) return { name, label: f.label, on: false, reason: `${f.label}: 데이터 표가 아직 없어요(마이그레이션 ${f.migration} 적용 전). 이 기능만 꺼 두었어요.` };
  const flags = await getSetting<Partial<Record<FeatureName, boolean>>>(db, FEATURES_KEY, {}).catch(() => ({}) as Partial<Record<FeatureName, boolean>>);
  if (flags[name] === false) return { name, label: f.label, on: false, reason: `${f.label}: 설정에서 꺼 두었어요(롤백 플래그).` };
  return { name, label: f.label, on: true, reason: null };
}

export async function featureOn(db: Db, name: FeatureName): Promise<boolean> {
  return (await featureState(db, name)).on;
}

export async function allFeatures(db: Db): Promise<FeatureState[]> {
  return Promise.all((Object.keys(FEATURES) as FeatureName[]).map((n) => featureState(db, n)));
}

export async function setFeature(db: Db, now: Date, name: FeatureName, on: boolean): Promise<void> {
  const flags = await getSetting<Partial<Record<FeatureName, boolean>>>(db, FEATURES_KEY, {});
  await putSetting(db, FEATURES_KEY, { ...flags, [name]: on }, now);
}
