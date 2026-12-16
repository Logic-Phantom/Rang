// 조사용 안전한 가져오기. 사용자가 준 공개 URL 만 읽는다.
// - http/https 만, 포트는 기본(80/443)만, URL 안 아이디·비밀번호 금지
// - localhost·사설망·링크 로컬·메타데이터 주소·IP 변형 표기(10진수/16진수/8진수) 차단
// - 리다이렉트는 직접 따라가며 매번 다시 검사(최대 3번)
// - 크기 1MB, 시간 8초, 콘텐츠 형식 허용 목록(html·text·json·xml)
// 한계: Workers 에서는 DNS 결과를 볼 수 없다. 공개 도메인이 사설 IP 로 풀리는 경우(DNS rebinding)는 막지 못하지만,
// Workers 의 외부 요청은 Cloudflare 망에서 나가므로 사용자 집 네트워크·클라우드 메타데이터에는 닿지 않는다(다층 방어).
import type { AppDeps } from '../env';

export const MAX_BYTES = 1_000_000;
export const TIMEOUT_MS = 8_000;
export const MAX_REDIRECTS = 3;
const CONTENT_TYPES = /^(text\/html|text\/plain|application\/xhtml\+xml|application\/json|application\/xml|text\/xml|application\/rss\+xml|application\/atom\+xml)\b/i;

export class FetchBlocked extends Error {
  constructor(
    public readonly code: 'protocol' | 'credentials' | 'port' | 'host' | 'private' | 'redirect' | 'size' | 'timeout' | 'type' | 'http' | 'network',
    message: string,
  ) {
    super(message);
  }
}

/** 10진수·16진수·8진수·축약 IPv4 표기를 4바이트로. IP 가 아니면 null */
export function parseIpv4(host: string): number[] | null {
  const parts = host.split('.');
  if (parts.length < 1 || parts.length > 4 || parts.some((p) => p === '')) return null;
  const nums: number[] = [];
  for (const p of parts) {
    let v: number;
    if (/^0x[0-9a-f]+$/i.test(p)) v = parseInt(p, 16);
    else if (/^0[0-7]+$/.test(p)) v = parseInt(p, 8);
    else if (/^\d+$/.test(p)) v = parseInt(p, 10);
    else return null;
    if (!Number.isFinite(v)) return null;
    nums.push(v);
  }
  // a.b.c.d / a.b.(c16) / a.(b24) / (a32)
  const last = nums.pop()!;
  const lastBytes = 4 - nums.length;
  if (nums.some((n) => n > 255) || last >= 2 ** (8 * lastBytes)) return null;
  const out = [...nums];
  for (let i = lastBytes - 1; i >= 0; i--) out.push(Math.floor(last / 2 ** (8 * i)) % 256);
  return out;
}

function privateV4(b: number[]): boolean {
  const [a, c] = [b[0]!, b[1]!];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && c >= 64 && c <= 127) || // CGNAT
    (a === 169 && c === 254) || // 링크 로컬·클라우드 메타데이터
    (a === 172 && c >= 16 && c <= 31) ||
    (a === 192 && c === 168) ||
    (a === 192 && c === 0 && b[2] === 0) ||
    (a === 198 && (c === 18 || c === 19)) ||
    a >= 224 // 멀티캐스트·예약
  );
}

function privateV6(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === '::' || h === '::1') return true;
  if (/^f[cd][0-9a-f]{2}:/.test(h)) return true; // ULA
  if (/^fe[89ab][0-9a-f]:/.test(h)) return true; // 링크 로컬
  if (/^ff/.test(h)) return true; // 멀티캐스트
  // IPv4-mapped/호환(::ffff:127.0.0.1, ::ffff:7f00:1, 64:ff9b::)
  const mapped = /^::(ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(h);
  if (mapped) return privateV4(parseIpv4(mapped[2]!) ?? [0]);
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
  if (hex) {
    const hi = parseInt(hex[1]!, 16);
    const lo = parseInt(hex[2]!, 16);
    return privateV4([hi >> 8, hi & 255, lo >> 8, lo & 255]);
  }
  if (/^64:ff9b::/.test(h)) return true;
  return h.includes(':') && !/^[0-9a-f:]+$/.test(h) ? true : false;
}

const BLOCKED_NAMES = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|localdomain|home\.arpa)$|^metadata(\.google\.internal)?$|^instance-data$/i;

/** 검사만(네트워크 없음). 통과하면 정규화한 URL 을 돌려준다 */
export function checkUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new FetchBlocked('protocol', '올바른 주소가 아니에요.');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new FetchBlocked('protocol', 'http·https 주소만 읽을 수 있어요.');
  if (u.username || u.password) throw new FetchBlocked('credentials', '아이디·비밀번호가 들어 있는 주소는 읽지 않아요.');
  if (u.port && u.port !== '80' && u.port !== '443') throw new FetchBlocked('port', '기본 포트(80·443)가 아닌 주소는 읽지 않아요.');
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) throw new FetchBlocked('host', '주소에 호스트가 없어요.');
  if (host.startsWith('[') || host.includes(':')) {
    if (privateV6(host)) throw new FetchBlocked('private', '내부망 주소는 읽지 않아요.');
    return u;
  }
  const v4 = parseIpv4(host);
  if (v4) {
    if (privateV4(v4)) throw new FetchBlocked('private', '내부망 주소는 읽지 않아요.');
    return u;
  }
  if (BLOCKED_NAMES.test(host) || !host.includes('.')) throw new FetchBlocked('host', '내부용 이름의 주소는 읽지 않아요.');
  return u;
}

export interface Fetched {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  body: string;
  truncated: boolean;
}

/** 크기 한도까지만 읽는다(스트림이 없으면 text 후 자르기) */
async function readLimited(res: Response, limit: number): Promise<{ text: string; truncated: boolean }> {
  const len = Number(res.headers.get('content-length') ?? '0');
  if (len > limit * 4) throw new FetchBlocked('size', '페이지가 너무 커요(1MB 초과).');
  if (!res.body) {
    const t = await res.text();
    return { text: t.slice(0, limit), truncated: t.length > limit };
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      chunks.push(value.slice(0, value.byteLength - (total - limit)));
      truncated = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.byteLength;
  }
  return { text: new TextDecoder('utf-8', { fatal: false }).decode(buf), truncated };
}

export async function safeFetch(deps: Pick<AppDeps, 'fetch'>, raw: string, opts: { timeoutMs?: number; maxBytes?: number } = {}): Promise<Fetched> {
  let u = checkUrl(raw);
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  for (let hop = 0; ; hop++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), Math.max(1, deadline - Date.now()));
    let res: Response;
    try {
      res = await deps.fetch(u.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: ctl.signal,
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; rang-research/2.0)', accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.1' },
      });
    } catch (err) {
      clearTimeout(timer);
      if (ctl.signal.aborted) throw new FetchBlocked('timeout', '페이지가 8초 안에 응답하지 않았어요.');
      throw new FetchBlocked('network', `페이지에 연결하지 못했어요(${(err as Error).name}).`);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      clearTimeout(timer);
      if (hop >= MAX_REDIRECTS) throw new FetchBlocked('redirect', '리다이렉트가 너무 많아요.');
      u = checkUrl(new URL(res.headers.get('location')!, u).toString()); // 매번 다시 검사
      continue;
    }
    try {
      if (!res.ok) throw new FetchBlocked('http', `페이지가 HTTP ${res.status}를 돌려줬어요.`);
      const ct = res.headers.get('content-type') ?? 'text/html';
      if (!CONTENT_TYPES.test(ct)) throw new FetchBlocked('type', `읽을 수 없는 형식이에요(${ct.split(';')[0]}).`);
      const { text, truncated } = await readLimited(res, opts.maxBytes ?? MAX_BYTES);
      return { url: raw, finalUrl: u.toString(), status: res.status, contentType: ct, body: text, truncated };
    } catch (err) {
      if (ctl.signal.aborted) throw new FetchBlocked('timeout', '페이지가 8초 안에 응답하지 않았어요.');
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}
