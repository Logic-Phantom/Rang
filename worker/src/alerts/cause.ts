// R45-04 변화(change_events) → 알림 후보. 같은 원인 ID 는 근거가 있을 때만 붙인다.
// 근거: 같은 서비스 키 — GitHub 워크플로 key(source "workflow:<key>") = 브리핑 서비스 key(fingerprint "brief:missing:<key>")
//       = HQ 프로젝트(설정 'alerts.links' 의 "hq:<id>": "<key>", 없으면 프로젝트 이름에 서비스 이름·key 가 들어 있을 때).
// 근거가 없으면 동시간대라도 합치지 않는다(각자 다른 원인 ID).
import type { Env } from '../env';
import { getSetting } from '../lib/kv';
import { coveredBy } from '../notify/elsewhere';
import { workflowList } from '../workflows/tracker';
import type { AlertCandidate } from './store';

export interface ChangeLike {
  source: string;
  category: string;
  kind: string;
  severity: 'critical' | 'normal' | 'info';
  title: string;
  detail?: string | null;
  ref?: string | null;
  fingerprint: string;
}

const BRIEF_SERVICES: Record<string, string> = { jarvis: '자비스', fixedcost: '고정비', chiply: '칩플리', cheongyak: '청약' };

export interface ServiceMap {
  /** key → 표시 이름 */
  labels: Record<string, string>;
  /** "hq:<projectId>" → key(사용자 지정) */
  links: Record<string, string>;
}

export async function serviceMap(env: Env): Promise<ServiceMap> {
  const labels: Record<string, string> = { ...BRIEF_SERVICES };
  for (const w of workflowList(env)) labels[w.key] = labels[w.key] ?? w.label;
  const links = await getSetting<Record<string, string>>(env.DB, 'alerts.links', {}).catch(() => ({}));
  return { labels, links };
}

function hqService(map: ServiceMap, projectId: string | null | undefined, title: string): string | null {
  if (projectId && map.links[`hq:${projectId}`]) return map.links[`hq:${projectId}`]!;
  const name = title.replace(/\s*(자동화 실패 전환|확인 필요 상태|정상 복구)$/, '').toLowerCase();
  for (const [key, label] of Object.entries(map.labels)) {
    const head = label.split(/[\s(]/)[0]!.toLowerCase();
    if (name.includes(key.toLowerCase()) || (head.length >= 2 && name.includes(head))) return key;
  }
  return null;
}

/** 후보로 만들거나, 해결(성공·복구)이면 { resolve } 로 돌려준다. 치명(critical) 변화는 P0 — 사용자가 켠 "중요 장애는 밤에도"가 그대로 적용된다 */
export function changeToAlert(c: ChangeLike, map: ServiceMap): { candidate: AlertCandidate } | { resolve: string } | null {
  const r = changeToAlertBase(c, map);
  if (r && 'candidate' in r && c.severity === 'critical' && !r.candidate.priority) r.candidate.priority = 'P0';
  if (r && 'candidate' in r) r.candidate.via = coveredBy(c) ?? undefined;
  return r;
}
function changeToAlertBase(c: ChangeLike, map: ServiceMap): { candidate: AlertCandidate } | { resolve: string } | null {
  const incident = (key: string) => `${map.labels[key] ?? key} 장애`;
  // GitHub 실행
  if (c.source.startsWith('workflow:')) {
    const key = c.source.slice('workflow:'.length);
    const cause = map.labels[key] ? `svc:${key}` : `wf:${key}`;
    if (c.kind === 'run_completed') return { resolve: cause };
    if (/^run_/.test(c.kind)) return { candidate: { kind: 'workflow_failed', causeKey: cause, title: c.title, detail: c.detail ?? null, ref: c.ref ?? null, incidentTitle: incident(key) } };
  }
  if (c.source === 'hq') {
    if (c.kind === 'ok_to_failed' || c.kind === 'failed' || c.kind === 'recovered') {
      const key = hqService(map, c.ref, c.title);
      const cause = key ? `svc:${key}` : `hq:project:${c.ref ?? c.title}`;
      if (c.kind === 'recovered') return { resolve: cause };
      return { candidate: { kind: 'automation_failed', causeKey: cause, title: c.title, detail: c.detail ?? null, ref: c.ref ?? null, incidentTitle: key ? incident(key) : undefined } };
    }
    if (c.kind === 'attention') {
      const key = hqService(map, c.ref, c.title);
      return { candidate: { kind: 'change', causeKey: key ? `svc:${key}` : `hq:project:${c.ref ?? c.title}`, title: c.title, detail: c.detail ?? null, ref: c.ref ?? null, incidentTitle: key ? incident(key) : undefined } };
    }
    if (c.kind === 'incident') {
      // 어느 프로젝트의 장애인지 알면 프로젝트마다 알림 하나(복구 때 함께 닫힘). 치명이 아니면 묶어서 보낸다(잠깐 늦은 실행마다 울리지 않게)
      const project = /:p(\d+)$/.exec(c.fingerprint)?.[1];
      const key = project ? hqService(map, project, c.title.split(' — ')[0]!) : null;
      const causeKey = key ? `svc:${key}` : project ? `hq:project:${project}` : `hq:incident:${c.ref ?? c.fingerprint}`;
      return { candidate: { kind: 'hq_incident', causeKey, title: c.title, ref: c.ref ?? null, priority: c.severity === 'critical' ? 'P0' : 'P2', incidentTitle: key ? incident(key) : undefined } };
    }
    if (c.kind === 'integration_error') return { candidate: { kind: 'integration_error', causeKey: 'hq:unavailable', title: c.title, detail: c.detail ?? null } };
    if (c.kind === 'token_expiring') return { candidate: { kind: 'auth_error', causeKey: `hq:token:${c.title}`, title: c.title, detail: c.detail ?? null } };
  }
  if (c.source === 'brief') {
    const key = /^brief:missing:([a-z]+):/.exec(c.fingerprint)?.[1];
    if (key && c.kind === 'missed_run') return { candidate: { kind: 'brief_missing', causeKey: `svc:${key}`, title: c.title, detail: c.detail ?? null, incidentTitle: incident(key) } };
    if (key && c.kind === 'auth_error') return { candidate: { kind: 'auth_error', causeKey: `brief:auth:${key}`, title: c.title, detail: c.detail ?? null } };
    return { candidate: { kind: 'integration_error', causeKey: 'brief:unavailable', title: c.title, detail: c.detail ?? null } };
  }
  if (c.severity === 'info') return { candidate: { kind: 'info', causeKey: `chg:${c.fingerprint}`, title: c.title, detail: c.detail ?? null, ref: c.ref ?? null } };
  if (c.kind === 'oauth_reauth' || c.kind === 'oauth_expiring') return { candidate: { kind: 'oauth', causeKey: `oauth:${c.source}:${c.kind}`, title: c.title, detail: c.detail ?? null, priority: c.severity === 'critical' ? 'P1' : 'P2' } };
  const kind = c.category === 'market' ? 'market' : c.category === 'fixedcost' ? 'fixedcost' : c.category === 'cheongyak' ? 'cheongyak' : c.kind === 'integration_error' ? 'integration_error' : 'change';
  return { candidate: { kind, causeKey: `chg:${c.fingerprint}`, title: c.title, detail: c.detail ?? null, ref: c.ref ?? null, } };
}
