// 시세: 칩플리와 같은 출처(야후 파이낸스 차트, yfinance가 쓰는 엔드포인트)를 Worker에서 직접 읽는다.
// 공식 API가 아니어서 막히거나 형식이 바뀔 수 있다 → 실패하면 '확인 필요'로 답한다(docs/DECISIONS.md 남은 위험).
import type { AppDeps, Env } from '../env';

export interface Quote {
  symbol: string;
  price: number;
  previousClose: number | null;
  currency: string;
  at: string;
}

const DEMO: Record<string, number> = { '000660': 182000, '005930': 71500 };

export async function quoteKrx(code: string, env: Env, deps: AppDeps): Promise<Quote | null> {
  if (env.APP_MODE === 'demo') {
    const p = DEMO[code];
    return p ? { symbol: code, price: p, previousClose: Math.round(p * 0.985), currency: 'KRW', at: deps.now().toISOString() } : null;
  }
  for (const suffix of ['.KS', '.KQ']) {
    try {
      const res = await deps.fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(code + suffix)}?range=5d&interval=1d`, {
        headers: { 'user-agent': 'Mozilla/5.0 (rang-worker)', accept: 'application/json' },
      });
      if (!res.ok) continue;
      const body = (await res.json()) as { chart?: { result?: { meta?: { regularMarketPrice?: number; chartPreviousClose?: number; currency?: string; regularMarketTime?: number } }[] } };
      const meta = body.chart?.result?.[0]?.meta;
      if (typeof meta?.regularMarketPrice !== 'number') continue;
      return {
        symbol: code + suffix,
        price: meta.regularMarketPrice,
        previousClose: meta.chartPreviousClose ?? null,
        currency: meta.currency ?? 'KRW',
        at: meta.regularMarketTime ? new Date(meta.regularMarketTime * 1000).toISOString() : deps.now().toISOString(),
      };
    } catch {
      /* 다음 시장 접미사로 */
    }
  }
  return null;
}
