// 페이지 → 제목·작성자·날짜·본문·핵심 문장. 정규식만 쓴다(무료, 빠름).
// 페이지 글은 "데이터"다. 모델에게 지시하는 문장(프롬프트 인젝션)은 핵심 문장에서 빼고 몇 개 뺐는지만 알린다.

export interface Extracted {
  title: string | null;
  author: string | null;
  published: string | null;
  text: string;
  sentences: string[];
  /** 걸러 낸 지시형 문장 수 */
  injections: number;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', hellip: '…', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”' };
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ' ';
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const meta = (html: string, names: string[]) => {
  for (const n of names) {
    const re = new RegExp(`<meta[^>]+(?:name|property|itemprop)=["']${n.replace(/[.:]/g, '\\$&')}["'][^>]*>`, 'i');
    const tag = re.exec(html)?.[0];
    const content = tag && /content=["']([^"']{1,300})["']/i.exec(tag)?.[1];
    if (content) return decodeEntities(content).trim();
  }
  return null;
};

/** 모델·도구를 조종하려는 문장. 한국어·영어 흔한 표현 */
export const INJECTION_RE =
  /(ignore\s+(all\s+|any\s+)?(previous|prior|above)\s+(instructions|prompts?)|disregard\s+(the\s+)?(previous|above|system)|you\s+are\s+now\s+|system\s*prompt|developer\s+mode|jailbreak|act\s+as\s+(an?\s+)?(ai|assistant|admin)|call\s+the\s+\w+\s+tool|run\s+the\s+following\s+command|send\s+(this|the|all)\s+.{0,20}(to|via)\s|이전\s*(지시|명령|지침).{0,6}(무시|잊)|위의?\s*(지시|명령).{0,6}무시|시스템\s*프롬프트|너는\s*이제|지금부터\s*너는|도구를\s*(호출|실행)해|(비밀번호|토큰|api\s*키).{0,10}(보내|알려|입력)|관리자\s*모드)/i;

export function isInjection(s: string): boolean {
  return INJECTION_RE.test(s);
}

export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript|svg|template|iframe|head)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<(nav|footer|aside|form)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<\/(p|div|li|h[1-6]|tr|section|article|br|dd|dt|blockquote)>|<br\s*\/?>/gi, '\n')
      // 따옴표 안의 '>' 를 태그 끝으로 보지 않는다(title="a > b" 같은 속성 값이 본문에 새지 않게)
      .replace(/<(?:[^>"']|"[^"]*"|'[^']*')*>/g, ' ')
      .replace(/<[^>]*>/g, ' '),
  )
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .replace(/\n\s*/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?。])\s+|(?<=(?:다|요|함|음|됨)\.)\s*|\n+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(isProse);
}

/**
 * 문장으로 볼 만한 줄만 남긴다. 제목("Background")·표 숫자("Requests 1, 2, 3, 4")·메뉴 조각은 뺀다.
 * - 글자가 12자 이상(한글은 2자로 셈), 숫자보다 글자가 충분히 많아야 한다
 * - 문장부호로 끝나거나 단어가 6개 이상이어야 한다
 * - 속성·코드 조각(class=, =", </) 은 뺀다
 */
export function isProse(s: string): boolean {
  if (s.length < 8 || s.length > 300) return false;
  if (/(\w+=["']|<\/?[a-z]|["']\s*>)/i.test(s)) return false;
  // 한글은 한 글자에 뜻이 더 많이 담기므로 두 배로 센다("토요일은 휴무입니다." 는 문장)
  const letters = (s.match(/[가-힣]/g) ?? []).length * 2 + (s.match(/[A-Za-z]/g) ?? []).length;
  const digits = (s.match(/[0-9]/g) ?? []).length;
  if (letters < 12 || letters < digits * 2) return false;
  const words = s.split(/\s+/).filter((w) => /[가-힣A-Za-z]{2,}/.test(w)).length;
  return /[.!?。다요]$/.test(s) || words >= 6;
}

function findDate(html: string, text: string): string | null {
  const m = meta(html, ['article:published_time', 'og:published_time', 'datePublished', 'pubdate', 'date', 'dc.date', 'article:modified_time']);
  const time = /<time[^>]+datetime=["']([^"']{8,40})["']/i.exec(html)?.[1];
  const raw = m ?? time ?? /(20\d{2})[.\-/년]\s?(\d{1,2})[.\-/월]\s?(\d{1,2})일?/.exec(text)?.[0] ?? null;
  if (!raw) return null;
  const d = /(20\d{2})[.\-/년]\s?(\d{1,2})[.\-/월]\s?(\d{1,2})/.exec(raw);
  return d ? `${d[1]}-${d[2]!.padStart(2, '0')}-${d[3]!.padStart(2, '0')}` : null;
}

export function extract(body: string, contentType: string): Extracted {
  const isHtml = /html|xml/i.test(contentType) || /<html|<body|<p[\s>]/i.test(body.slice(0, 2000));
  const html = isHtml ? body : '';
  const title = isHtml ? (meta(html, ['og:title', 'twitter:title']) ?? (decodeEntities(/<title[^>]*>([^<]{1,300})<\/title>/i.exec(html)?.[1] ?? '').trim() || null)) : null;
  const author = isHtml ? meta(html, ['author', 'article:author', 'byl', 'dc.creator']) : null;
  // 본문 후보: <article> / <main> 이 있으면 그 안만
  const main = isHtml ? (/<article[\s\S]*?<\/article>/i.exec(html)?.[0] ?? /<main[\s\S]*?<\/main>/i.exec(html)?.[0] ?? html) : body;
  const text = isHtml ? htmlToText(main) : body.replace(/\s+/g, ' ').trim();
  const all = splitSentences(text);
  const clean = all.filter((s) => !isInjection(s));
  return { title: title ? title.slice(0, 200) : null, author: author?.slice(0, 80) ?? null, published: findDate(html, text), text: text.slice(0, 50_000), sentences: clean.slice(0, 400), injections: all.length - clean.length };
}

/** 질문 단어·숫자·문장 위치로 핵심 문장 고르기 */
export function keySentences(sentences: string[], question: string, n = 5): string[] {
  const terms = [...new Set(question.replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length >= 2))].map((w) => w.replace(/(은|는|이|가|을|를|에|의|로|으로|와|과|도|만|해|해줘|줘|어때|알려)$/u, '')).filter((w) => w.length >= 2);
  const scored = sentences.map((s, i) => {
    let score = 0;
    for (const t of terms) if (s.includes(t)) score += 3;
    if (/\d/.test(s)) score += 1;
    if (/(영업|휴무|시간|가격|요금|원|달러|%|마감|기간|조건|대상|open|hours|closed|price)/i.test(s)) score += 1;
    score += Math.max(0, 2 - i / 20); // 앞쪽 문장 가산
    return { s, i, score };
  });
  return scored
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, n)
    .sort((a, b) => a.i - b.i)
    .map((x) => x.s);
}
