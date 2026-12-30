// AutoMateHQ 커넥터: Service Binding 으로만 부르는 읽기 전용 스냅샷(GET /api/v1/rang/snapshot).
// HQ 쪽 추가 코드는 integrations/automatehq 참조. 공유 비밀 RANG_LINK_SECRET 을 헤더로 보낸다.
import { logSafe } from '../privacy/policy';
import type { AppDeps, Env } from '../env';

export interface HqSnapshot {
  available: boolean;
  reason: string | null;
  generatedAt: string | null;
  projects: { id: number; name: string; status: string; href: string | null }[];
  openIncidents: { id: number; title: string; severity: string; since: string; projectId?: number | null; projectName?: string | null }[];
  recentPublications: { id: number; channel: string; title: string; status: string; at: string; href: string | null }[];
  expiringTokens: { name: string; expiresAt: string }[];
}

const HQ_BASE = 'https://automatehq.dlacoaud96.workers.dev';

function empty(reason: string): HqSnapshot {
  return { available: false, reason, generatedAt: null, projects: [], openIncidents: [], recentPublications: [], expiringTokens: [] };
}

function demo(now: Date): HqSnapshot {
  const ago = (h: number) => new Date(now.getTime() - h * 3600_000).toISOString();
  return {
    available: true,
    reason: null,
    generatedAt: now.toISOString(),
    projects: [
      { id: 15, name: '쇼츠 자동 게시', status: 'healthy', href: `${HQ_BASE}/projects/15` },
      { id: 16, name: '릴스 자동 게시', status: 'degraded', href: `${HQ_BASE}/projects/16` },
    ],
    openIncidents: [{ id: 3, title: '릴스 업로드 1건 재시도 중', severity: 'warning', since: ago(5) }],
    recentPublications: [
      { id: 101, channel: '유튜브 쇼츠', title: '어제 쇼츠', status: 'published', at: ago(14), href: `${HQ_BASE}/publications` },
      { id: 102, channel: '인스타그램 릴스', title: '어제 릴스', status: 'retrying', at: ago(13), href: `${HQ_BASE}/publications` },
    ],
    expiringTokens: [],
  };
}

export async function loadHq(env: Env, deps: AppDeps): Promise<HqSnapshot> {
  if (env.APP_MODE === 'demo') return demo(deps.now());
  if (!env.HQ || !env.RANG_LINK_SECRET) return empty('HQ 연결이 아직 설정되지 않았어요(Service Binding·RANG_LINK_SECRET).');
  try {
    const res = await env.HQ.fetch('https://hq.internal/api/v1/rang/snapshot', { headers: { 'x-rang-link': env.RANG_LINK_SECRET } });
    if (!res.ok) return empty(`HQ 스냅샷을 읽지 못했어요(HTTP ${res.status}).`);
    const body = (await res.json()) as { ok: boolean; data?: Omit<HqSnapshot, 'available' | 'reason'> };
    if (!body.ok || !body.data) return empty('HQ 스냅샷 형식이 올바르지 않아요.');
    // 장애·프로젝트 칸이 없는 것을 "장애 없음"으로 읽지 않는다
    if (!Array.isArray(body.data.projects) || !Array.isArray(body.data.openIncidents)) return empty('HQ 스냅샷 형식이 올바르지 않아요.');
    return { available: true, reason: null, ...body.data, recentPublications: body.data.recentPublications ?? [], expiringTokens: body.data.expiringTokens ?? [] };
  } catch (err) {
    console.error('hq_snapshot_failed', logSafe((err as Error).message));
    return empty('HQ에 연결하지 못했어요.');
  }
}

export const hqLink = (path = '') => `${HQ_BASE}${path}`;
