// 가격 감시(랭 4.0 §5). 공개 상품 페이지의 구조화 데이터(JSON-LD Product/Offer, og/product 가격 메타)만 읽는다.
// 로그인·CAPTCHA·차단은 우회하지 않는다. robots.txt 가 막으면 읽지 않는다. 실패하면 알림을 만들지 않고 마지막 성공 값을 "현재"로 보이지 않는다.
// 비교·판정은 일반 코드(AI 없음). 한 번에 몇 개씩만 확인하고 남은 것은 다음 알람으로 넘긴다(하위 요청 한도).
import { addUsage, usageToday } from '../agent/repo';
import type { AppDeps, Env } from '../env';
import { all, first, run } from '../lib/db';
import { kstDay, newId } from '../lib/time';
import { checkUrl, FetchBlocked } from '../research/safeFetch';
import { findAmounts } from './money';
import { claimAlert, getLifePrefs, type PriceRow } from './store';

export const PRICE_BATCH = 5;
const UA = 'Mozilla/5.0 (compatible; rang-price/4.0; personal price check)';

export interface ParsedPrice {
  priceMinor: number;
  currency: string;
  shipMinor: number | null;
  inStock: boolean | null;
  method: 'jsonld' | 'meta';
  name: string | null;
}

const minorOf = (v: unknown, currency: string): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(/[^\d.]/g, '')) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  return currency === 'KRW' || currency === 'JPY' ? Math.round(n) : Math.round(n * 100);
};

function walk(node: unknown, out: Record<string, unknown>[]): void {
  if (Array.isArray(node)) node.forEach((n) => walk(n, out));
  else if (node && typeof node === 'object') {
    const o = node as Record<string, unknown>;
    const t = o['@type'];
    if (t === 'Product' || (Array.isArray(t) && t.includes('Product'))) out.push(o);
    if (o['@graph']) walk(o['@graph'], out);
  }
}

/** 페이지 HTML → 가격. 구조화 데이터가 없으면 null(본문 숫자를 추측해 가격으로 쓰지 않는다) */
export function parsePrice(html: string): ParsedPrice | null {
  const products: Record<string, unknown>[] = [];
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      walk(JSON.parse(m[1]!.trim()), products);
    } catch {
      /* 깨진 JSON-LD 는 건너뛴다 */
    }
  }
  for (const p of products) {
    const offersRaw = p.offers;
    const offers = (Array.isArray(offersRaw) ? offersRaw : offersRaw ? [offersRaw] : []) as Record<string, unknown>[];
    for (const o of offers) {
      const currency = String(o.priceCurrency ?? 'KRW').toUpperCase();
      const price = minorOf(o.price ?? o.lowPrice ?? (o.priceSpecification as Record<string, unknown> | undefined)?.price, currency);
      if (price == null) continue;
      const avail = String(o.availability ?? '');
      const ship = o.shippingDetails as Record<string, unknown> | undefined;
      const shipRate = ship?.shippingRate as Record<string, unknown> | undefined;
      return {
        priceMinor: price,
        currency,
        shipMinor: shipRate ? minorOf(shipRate.value, currency) ?? (Number(shipRate.value) === 0 ? 0 : null) : null,
        inStock: /InStock|LimitedAvailability|PreOrder/i.test(avail) ? true : /OutOfStock|SoldOut|Discontinued/i.test(avail) ? false : null,
        method: 'jsonld',
        name: typeof p.name === 'string' ? p.name.slice(0, 80) : null,
      };
    }
  }
  const meta = (prop: string) => new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`, 'i').exec(html)?.[1] ?? new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${prop}["']`, 'i').exec(html)?.[1] ?? null;
  const amount = meta('product:price:amount') ?? meta('og:price:amount');
  if (amount) {
    const currency = (meta('product:price:currency') ?? meta('og:price:currency') ?? 'KRW').toUpperCase();
    const price = minorOf(amount, currency) ?? findAmounts(`${amount}원`)[0]?.minor ?? null;
    if (price != null) {
      const avail = meta('product:availability') ?? meta('og:availability') ?? '';
      return { priceMinor: price, currency, shipMinor: null, inStock: /in\s?stock|instock/i.test(avail) ? true : /out\s?of\s?stock|oos/i.test(avail) ? false : null, method: 'meta', name: meta('og:title') };
    }
  }
  return null;
}

/** robots.txt 에서 User-agent: * 의 Disallow 를 본다(간단 구현: 접두어 일치) */
export function robotsAllows(robots: string, path: string): boolean {
  let applies = false;
  const rules: { allow: boolean; p: string }[] = [];
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = /^(user-agent|disallow|allow)\s*:\s*(.*)$/i.exec(line);
    if (!m) continue;
    const k = m[1]!.toLowerCase();
    if (k === 'user-agent') applies = m[2]!.trim() === '*';
    else if (applies && m[2]!.trim()) rules.push({ allow: k === 'allow', p: m[2]!.trim().replace(/\*$/, '') });
  }
  const hit = rules.filter((r) => path.startsWith(r.p)).sort((a, b) => b.p.length - a.p.length)[0];
  return !hit || hit.allow;
}

export interface Evaluated {
  alerts: { fingerprint: string; title: string }[];
}

/** 이전 값과 새 값 비교 → 알릴 것(목표 도달·크게 내림·오름·배송비·재고). 순수 함수 */
export function evaluatePrice(prev: Pick<PriceRow, 'id' | 'last_price_minor' | 'last_ship_minor' | 'last_in_stock' | 'target_minor'>, cur: ParsedPrice, name: string, day: string): Evaluated {
  const alerts: Evaluated['alerts'] = [];
  const won = (n: number) => (cur.currency === 'KRW' ? `${n.toLocaleString('ko-KR')}원` : `${(n / 100).toFixed(2)} ${cur.currency}`);
  if (prev.target_minor != null && cur.priceMinor <= prev.target_minor && (prev.last_price_minor == null || prev.last_price_minor > prev.target_minor)) {
    alerts.push({ fingerprint: `price:${prev.id}:target:${cur.priceMinor}`, title: `목표 가격 도달: ${name} ${won(cur.priceMinor)}` });
  } else if (prev.last_price_minor != null && prev.last_price_minor > 0) {
    const pct = ((cur.priceMinor - prev.last_price_minor) / prev.last_price_minor) * 100;
    if (Math.abs(pct) >= 5) alerts.push({ fingerprint: `price:${prev.id}:move:${cur.priceMinor}:${day}`, title: `가격 ${pct < 0 ? '내림' : '오름'}: ${name} ${won(prev.last_price_minor)} → ${won(cur.priceMinor)}` });
  }
  if (cur.shipMinor != null && prev.last_ship_minor != null && cur.shipMinor !== prev.last_ship_minor) alerts.push({ fingerprint: `price:${prev.id}:ship:${cur.shipMinor}`, title: `배송비 변경: ${name} ${won(prev.last_ship_minor)} → ${won(cur.shipMinor)}` });
  if (cur.inStock != null && prev.last_in_stock != null && !!prev.last_in_stock !== cur.inStock) alerts.push({ fingerprint: `price:${prev.id}:stock:${cur.inStock ? 1 : 0}:${day}`, title: `재고 ${cur.inStock ? '다시 있음' : '품절'}: ${name}` });
  return { alerts };
}

/** 오늘 가격 감시에 쓴 읽기 수(조사와 같은 usage_daily.fetches 안에서, 가격 몫 상한은 settings 로 따로 센다) */
const PRICE_FETCH_KEY = (day: string) => `price.fetches.${day}`;
export async function priceUsedToday(env: Env, now: Date): Promise<number> {
  return Number((await first<{ value: string }>(env.DB, `SELECT value FROM settings WHERE key = ?`, PRICE_FETCH_KEY(kstDay(now))))?.value ?? 0);
}

async function fetchText(deps: AppDeps, url: string, headers: Record<string, string>): Promise<Response> {
  checkUrl(url); // 내부망·사용자 정보 URL 차단(기존 조사와 같은 검사)
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    return await deps.fetch(url, { method: 'GET', redirect: 'follow', signal: ctl.signal, headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1', ...headers } });
  } finally {
    clearTimeout(timer);
  }
}

export interface CheckOutcome {
  id: string;
  result: string;
  alerts: { fingerprint: string; title: string }[];
}

/** 상품 하나 확인. 실패해도 last_price_minor 를 바꾸지 않는다 */
export async function checkPriceItem(env: Env, deps: AppDeps, r: PriceRow, name: string): Promise<CheckOutcome> {
  const now = deps.now();
  const at = now.toISOString();
  const day = at.slice(0, 10);
  const fail = async (result: string) => {
    const fc = r.fail_count + 1;
    // 연속 실패는 간격을 늘리고(최대 7일), 5번 실패하면 멈춘다
    const backoffH = Math.min(24 * 7, r.check_hours * 2 ** Math.min(fc - 1, 3));
    await run(env.DB, `UPDATE price_watch_items SET last_try_at = ?, last_result = ?, fail_count = ?, status = CASE WHEN ? >= 5 THEN 'paused' ELSE status END, next_check_at = ?, updated_at = ? WHERE id = ?`, at, result, fc, fc, new Date(now.getTime() + backoffH * 3600_000).toISOString(), at, r.id);
    return { id: r.id, result, alerts: [] };
  };
  try {
    const u = new URL(r.url);
    try {
      const robots = await fetchText(deps, `${u.origin}/robots.txt`, {});
      if (robots.ok && !robotsAllows((await robots.text()).slice(0, 50_000), u.pathname)) return fail('robots');
    } catch {
      /* robots.txt 를 못 읽으면 허용으로 본다(일반 관례) */
    }
    const headers: Record<string, string> = {};
    if (r.etag) headers['if-none-match'] = r.etag;
    if (r.last_modified) headers['if-modified-since'] = r.last_modified;
    const res = await fetchText(deps, r.url, headers);
    if (res.status === 304 && r.last_price_minor != null) {
      await run(env.DB, `UPDATE price_watch_items SET last_try_at = ?, last_ok_at = ?, last_result = 'not_modified', fail_count = 0, next_check_at = ?, updated_at = ? WHERE id = ?`, at, at, new Date(now.getTime() + r.check_hours * 3600_000).toISOString(), at, r.id);
      return { id: r.id, result: 'not_modified', alerts: [] };
    }
    if (res.status === 401 || res.status === 403 || res.status === 429) return fail('blocked');
    if (!res.ok) return fail(`http_${res.status}`);
    const html = (await res.text()).slice(0, 1_500_000);
    if (/captcha|robot\s*check|access\s*denied|봇\s*감지|자동\s*입력\s*방지/i.test(html.slice(0, 20_000))) return fail('blocked');
    const parsed = parsePrice(html);
    if (!parsed) return fail('no_price');
    const ev = evaluatePrice(r, parsed, name, day);
    await run(env.DB, `INSERT INTO price_observations (id, item_id, observed_at, price_minor, ship_minor, in_stock, method) VALUES (?,?,?,?,?,?,?)`, newId('pob'), r.id, at, parsed.priceMinor, parsed.shipMinor, parsed.inStock == null ? null : parsed.inStock ? 1 : 0, parsed.method);
    await run(
      env.DB,
      `UPDATE price_watch_items SET currency = ?, last_price_minor = ?, last_ship_minor = ?, last_in_stock = ?, last_ok_at = ?, last_try_at = ?, last_result = 'ok', fail_count = 0, etag = ?, last_modified = ?, next_check_at = ?, updated_at = ? WHERE id = ?`,
      parsed.currency,
      parsed.priceMinor,
      parsed.shipMinor,
      parsed.inStock == null ? null : parsed.inStock ? 1 : 0,
      at,
      at,
      res.headers.get('etag'),
      res.headers.get('last-modified'),
      new Date(now.getTime() + r.check_hours * 3600_000).toISOString(),
      at,
      r.id,
    );
    return { id: r.id, result: 'ok', alerts: ev.alerts };
  } catch (err) {
    return fail(err instanceof FetchBlocked ? `blocked_${err.code}` : 'error');
  }
}

/** 수동 입력 가격(사용자가 본 값) */
export async function observeManual(env: Env, now: Date, id: string, priceMinor: number): Promise<void> {
  const at = now.toISOString();
  await run(env.DB, `INSERT INTO price_observations (id, item_id, observed_at, price_minor, method) VALUES (?,?,?,?, 'manual')`, newId('pob'), id, at, priceMinor);
  await run(env.DB, `UPDATE price_watch_items SET last_price_minor = ?, last_ok_at = ?, last_result = 'manual', updated_at = ? WHERE id = ?`, priceMinor, at, at, id);
}

/** 기한이 된 상품을 몇 개 확인한다. 알릴 것은 지문으로 한 번만 */
export async function runPriceChecks(env: Env, deps: AppDeps, names: (r: PriceRow) => Promise<string>): Promise<{ checked: number; alerts: { fingerprint: string; title: string }[] }> {
  const now = deps.now();
  const prefs = await getLifePrefs(env);
  const day = kstDay(now);
  const used = Number((await first<{ value: string }>(env.DB, `SELECT value FROM settings WHERE key = ?`, PRICE_FETCH_KEY(day)))?.value ?? 0);
  const researchLeft = Number(env.RESEARCH_DAILY_FETCH_LIMIT ?? 30) - (await usageToday(env.DB, now)).fetches;
  const room = Math.min(PRICE_BATCH, prefs.priceDailyFetches - used, Math.max(0, researchLeft));
  if (room <= 0) return { checked: 0, alerts: [] };
  // 랭 4.1: 오래 기다린 항목부터(예정 시각 → 마지막 시도 시각), 상품마다 하루(KST) 최대 1회
  const dayStart = new Date(`${day}T00:00:00+09:00`).toISOString();
  const due = await all<PriceRow>(
    env.DB,
    `SELECT * FROM price_watch_items WHERE status = 'active' AND (next_check_at IS NULL OR next_check_at <= ?) AND (last_try_at IS NULL OR last_try_at < ?)
     ORDER BY COALESCE(next_check_at, '') , COALESCE(last_try_at, ''), created_at LIMIT ?`,
    now.toISOString(),
    dayStart,
    room,
  );
  const alerts: { fingerprint: string; title: string }[] = [];
  for (const r of due) {
    const out = await checkPriceItem(env, deps, r, await names(r));
    for (const a of out.alerts) if (await claimAlert(env.DB, now, { fingerprint: a.fingerprint, kind: 'price', refId: r.id, dueDate: null })) alerts.push(a);
  }
  if (due.length) {
    await addUsage(env.DB, now, { fetches: due.length });
    await run(env.DB, `INSERT INTO settings (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, PRICE_FETCH_KEY(day), String(used + due.length), now.toISOString());
  }
  return { checked: due.length, alerts };
}

export async function nextPriceCheckAt(env: Env): Promise<string | null> {
  return (await first<{ t: string | null }>(env.DB, `SELECT MIN(next_check_at) AS t FROM price_watch_items WHERE status = 'active'`))?.t ?? null;
}

/**
 * 랭 4.1: 다음 확인 예정일 추정(순수 함수). 하루 상한(cap)·상품당 하루 1회·오래 기다린 순서로 날짜를 배정한다.
 * items 는 active 항목. usedToday 는 오늘 이미 쓴 확인 수. 반환: id → 예정 날짜(KST YYYY-MM-DD)
 */
export function estimateCheckDays(items: { id: string; next_check_at: string | null; last_try_at: string | null; created_at: string }[], cap: number, usedToday: number, now: Date): Map<string, string> {
  const kday = (d: Date) => new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
  const today = kday(now);
  const order = [...items].sort((a, b) => (a.next_check_at ?? '').localeCompare(b.next_check_at ?? '') || (a.last_try_at ?? '').localeCompare(b.last_try_at ?? '') || a.created_at.localeCompare(b.created_at));
  const out = new Map<string, string>();
  const used = new Map<string, number>([[today, Math.max(0, usedToday)]]);
  for (const it of order) {
    // 가장 이른 가능 날짜: 예정 시각 날짜와 오늘 중 늦은 것, 오늘 이미 시도했으면 내일부터
    let d = it.next_check_at && kday(new Date(it.next_check_at)) > today ? kday(new Date(it.next_check_at)) : today;
    if (it.last_try_at && kday(new Date(it.last_try_at)) === today && d === today) d = kday(new Date(now.getTime() + 86400_000));
    for (let guard = 0; guard < 400 && (used.get(d) ?? 0) >= cap; guard++) d = kday(new Date(new Date(`${d}T12:00:00+09:00`).getTime() + 86400_000));
    used.set(d, (used.get(d) ?? 0) + 1);
    out.set(it.id, d);
  }
  return out;
}
