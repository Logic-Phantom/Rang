// 랭 4.1 R41-02 데이터 최신성(프론트·워커 공용, 순수 함수).
// 출처·관측 시각·수집 시각·유효기간·수집 오류를 함께 두고 최신/지연/만료/확인 불가를 구분한다.
// 비어 있음(값 없음)·0·미확인·만료는 서로 다르다: 값이 0 이어도 fresh 일 수 있고, 값이 있어도 expired 일 수 있다.

export type FreshState = 'fresh' | 'delayed' | 'expired' | 'unknown';

export interface Freshness {
  /** 사람이 읽는 출처(예: MorningBrief·AutoMateHQ·상품 페이지) */
  source: string;
  /** 값이 실제로 관측된 시각(원천 데이터 생성 시각). 없으면 null → unknown */
  observedAt: string | null;
  /** 랭이 가져온 시각 */
  fetchedAt: string | null;
  /** 이 시각이 지나면 expired */
  validUntil: string | null;
  state: FreshState;
  /** 마지막 수집 오류(있으면) */
  error: string | null;
}

export interface FreshPolicy {
  /** 이 안이면 fresh */
  freshMs: number;
  /** 이걸 넘으면 expired (그 사이는 delayed) */
  expireMs: number;
}

/** 출처별 기본 기준(브리핑은 하루 1회 생성, HQ 는 수 분, 시세는 장중 수 분, 가격 감시는 하루 1회) */
export const FRESH_POLICY: Record<string, FreshPolicy> = {
  brief: { freshMs: 26 * 3600_000, expireMs: 50 * 3600_000 },
  hq: { freshMs: 30 * 60_000, expireMs: 6 * 3600_000 },
  quote: { freshMs: 30 * 60_000, expireMs: 3 * 86400_000 },
  cheongyak: { freshMs: 26 * 3600_000, expireMs: 7 * 86400_000 },
  fixedcost: { freshMs: 26 * 3600_000, expireMs: 35 * 86400_000 },
  price: { freshMs: 36 * 3600_000, expireMs: 7 * 86400_000 },
};

export function freshnessOf(source: string, observedAt: string | null | undefined, now: Date, policy: FreshPolicy, extra: { fetchedAt?: string | null; error?: string | null } = {}): Freshness {
  const base = { source, observedAt: observedAt ?? null, fetchedAt: extra.fetchedAt ?? null, error: extra.error ?? null };
  if (!observedAt || Number.isNaN(new Date(observedAt).getTime())) return { ...base, validUntil: null, state: 'unknown' };
  const t = new Date(observedAt).getTime();
  const age = now.getTime() - t;
  const validUntil = new Date(t + policy.expireMs).toISOString();
  const state: FreshState = age <= policy.freshMs ? 'fresh' : age <= policy.expireMs ? 'delayed' : 'expired';
  return { ...base, validUntil, state };
}

export const FRESH_LABEL: Record<FreshState, string> = { fresh: '최신', delayed: '지연', expired: '만료', unknown: '확인 불가' };

/** 이 데이터로 "지금 ~이다"(가격 도달·정상화 등)를 단정해도 되는지 */
export const canAssertNow = (f: Pick<Freshness, 'state'>) => f.state === 'fresh';

/** 사람이 읽는 한 줄: "MorningBrief · 12/15 07:10 관측 · 지연" */
export function freshLine(f: Freshness, fmt: (iso: string) => string): string {
  return [f.source, f.observedAt ? `${fmt(f.observedAt)} 관측` : '관측 시각 없음', FRESH_LABEL[f.state], f.error ? `오류: ${f.error}` : null].filter(Boolean).join(' · ');
}
