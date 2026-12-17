// 아주 작은 .eml 읽기(브라우저·워커 공용, 의존성 없음). 첨부는 읽지 않고 본문 글자만 꺼낸다.
// 지원: 헤더 접기, RFC 2047 인코딩 단어(B/Q), multipart(중첩), quoted-printable·base64, charset(UTF-8·EUC-KR 등 TextDecoder 가 아는 것).
// ISO-2022-KR 은 WHATWG TextDecoder 가 replacement 로 처리해 읽을 수 없다 → unsupportedCharset 로 알린다.
export interface ParsedEml {
  subject: string;
  fromDomain: string;
  date: string | null;
  messageId: string | null;
  text: string;
  unsupportedCharset: string | null;
}

const decoderFor = (charset: string): TextDecoder | null => {
  const cs = charset.trim().toLowerCase().replace(/^"|"$/g, '') || 'utf-8';
  if (cs === 'iso-2022-kr' || cs === 'csiso2022kr') return null;
  try {
    return new TextDecoder(cs === 'ks_c_5601-1987' ? 'euc-kr' : cs);
  } catch {
    return null;
  }
};

const latin1Bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
const b64Bytes = (s: string) => {
  try {
    return latin1Bytes(atob(s.replace(/[^A-Za-z0-9+/=]/g, '')));
  } catch {
    return new Uint8Array();
  }
};
const qpBytes = (s: string, header = false) => {
  const src = (header ? s.replace(/_/g, ' ') : s).replace(/=\r?\n/g, '');
  const out: number[] = [];
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === '=' && /^[0-9A-Fa-f]{2}$/.test(src.slice(i + 1, i + 3))) {
      out.push(parseInt(src.slice(i + 1, i + 3), 16));
      i += 2;
    } else out.push(c.charCodeAt(0) & 0xff);
  }
  return Uint8Array.from(out);
};

/** RFC 2047: =?charset?B|Q?...?= */
export function decodeWords(s: string): string {
  return s.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=(\s+(?==\?))?/g, (_m, cs: string, enc: string, data: string) => {
    const d = decoderFor(cs);
    if (!d) return '';
    return d.decode(enc.toUpperCase() === 'B' ? b64Bytes(data) : qpBytes(data, true));
  });
}

function splitHead(raw: string): { headers: Map<string, string>; body: string } {
  const idx = raw.search(/\r?\n\r?\n/);
  const head = idx < 0 ? raw : raw.slice(0, idx);
  const body = idx < 0 ? '' : raw.slice(idx).replace(/^\r?\n\r?\n/, '');
  const headers = new Map<string, string>();
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const m = /^([!-9;-~]+):\s*(.*)$/.exec(line);
    if (m && !headers.has(m[1]!.toLowerCase())) headers.set(m[1]!.toLowerCase(), m[2]!);
  }
  return { headers, body };
}
const param = (v: string, key: string) => new RegExp(`${key}\\s*=\\s*"?([^";]+)"?`, 'i').exec(v)?.[1] ?? null;

function partText(raw: string, depth: number, state: { unsupported: string | null }): { plain: string; html: string } {
  const { headers, body } = splitHead(raw);
  const ct = headers.get('content-type') ?? 'text/plain; charset=utf-8';
  if (/^multipart\//i.test(ct) && depth < 5) {
    const boundary = param(ct, 'boundary');
    if (!boundary) return { plain: '', html: '' };
    const parts = body.split(new RegExp(`\\r?\\n?--${boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:--)?\\s*\\r?\\n?`));
    let plain = '';
    let html = '';
    for (const p of parts) {
      if (!p.trim()) continue;
      const t = partText(p, depth + 1, state);
      plain ||= t.plain;
      html ||= t.html;
    }
    return { plain, html };
  }
  if (/attachment/i.test(headers.get('content-disposition') ?? '')) return { plain: '', html: '' };
  const isPlain = /^text\/plain/i.test(ct);
  const isHtml = /^text\/html/i.test(ct);
  if (!isPlain && !isHtml) return { plain: '', html: '' };
  const cte = (headers.get('content-transfer-encoding') ?? '7bit').toLowerCase().trim();
  const bytes = cte === 'base64' ? b64Bytes(body) : cte === 'quoted-printable' ? qpBytes(body) : latin1Bytes(body);
  const charset = param(ct, 'charset') ?? 'utf-8';
  const d = decoderFor(charset);
  if (!d) {
    state.unsupported = charset;
    return { plain: '', html: '' };
  }
  const text = d.decode(bytes);
  return isPlain ? { plain: text, html: '' } : { plain: '', html: text };
}

export const htmlToText = (html: string) =>
  html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCharCode(Number(n)))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();

/** raw 는 파일을 latin1(바이트 그대로)로 읽은 문자열이어야 한다 */
export function parseEml(raw: string): ParsedEml {
  const { headers } = splitHead(raw);
  const state = { unsupported: null as string | null };
  const t = partText(raw, 0, state);
  const from = decodeWords(headers.get('from') ?? '');
  const fromDomain = /@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/.exec(from)?.[1]?.toLowerCase() ?? '';
  const dateRaw = headers.get('date');
  const d = dateRaw ? new Date(dateRaw) : null;
  return {
    subject: decodeWords(headers.get('subject') ?? '').trim().slice(0, 300),
    fromDomain,
    date: d && !Number.isNaN(d.getTime()) ? d.toISOString() : null,
    messageId: headers.get('message-id')?.replace(/[<>\s]/g, '').slice(0, 200) ?? null,
    text: (t.plain || htmlToText(t.html)).slice(0, 50_000),
    unsupportedCharset: state.unsupported,
  };
}
