// 랭이 사용자에 대해 아는 것(DECISIONS D-29).
// - 출처: 공개 포트폴리오 페이지, 기술 블로그(RSS + 글 본문), GitHub 공개 저장소(설명·언어·README), 매일의 아침 브리핑·HQ 기록.
// - Agenda 가 6시간마다 새로 고치고, 남은 일(README·글 본문)은 한 번에 FETCH_BUDGET 개씩 5분 간격으로 나눠 읽는다(무한 폴링 없음).
// - 검색은 D1 에 쌓은 문서를 단어 겹침으로 점수 매긴다(무료, 외부 호출 없음).
// - 페이지 글은 데이터다. 지시형 문장은 extract() 가 핵심 문장에서 뺀다.
import type { KnowledgeStatusDto } from '../../../shared/types';
import type { AppDeps, Env } from '../env';
import { driveFetch, driveGranted } from '../connectors/gcal';
import { loadHq } from '../connectors/hq';
import { loadBrief } from '../connectors/morningbrief';
import { all, first, run } from '../lib/db';
import { getSetting, putSetting } from '../lib/kv';
import { kstDay } from '../lib/time';
import { extract, htmlToText, isInjection } from '../research/extract';
import { safeFetch } from '../research/safeFetch';

export type KnowledgeSource = 'portfolio' | 'blog' | 'github' | 'morningbrief' | 'hq' | 'gdrive';
export const SOURCE_LABEL: Record<KnowledgeSource, string> = { portfolio: '포트폴리오', blog: '기술 블로그', github: 'GitHub', morningbrief: '아침 브리핑 기록', hq: 'HQ 기록', gdrive: 'Google 드라이브' };

export interface KnowledgeSources {
  portfolio: string[];
  blog: string[];
  github: string[];
}
interface SyncState {
  refreshAt: string | null;
  lastSyncAt: string | null;
  feeds: Record<string, string>;
  errors: Record<string, string>;
}
const SOURCES_KEY = 'knowledge.sources';
const STATE_KEY = 'knowledge.state';
export const REFRESH_MS = 6 * 3600_000;
export const PENDING_RETRY_MS = 5 * 60_000;
/** 한 번 돌 때 바깥으로 나가는 요청 수 상한(Workers 하위 요청 한도 안쪽) */
export const FETCH_BUDGET = 20;
const BODY_MAX = 4000;
const SNAPSHOT_KEEP_DAYS = 180;

/** 본문을 아직 안 읽은 문서 */
const PENDING_SQL = `(source = 'blog' AND hash LIKE 'rss:%') OR (source IN ('github','gdrive') AND hash LIKE 'meta:%')`;
const DRIVE_PAGES = 2;
/** 사람이 쓴 문서가 아닌 자동 생성 파일(백업 체크섬·매니페스트·로그 등)은 뺀다 */
export const DRIVE_SKIP_NAME = /(checksum|\.sha\d*$|manifest|\.log$|^\.|backup|백업|\.lock$)/i;
interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string;
  webViewLink?: string;
  size?: string;
}
/** 문서·스프레드시트·프레젠테이션은 글로 내보내고, 텍스트·마크다운은 그대로, PDF 는 이름·날짜만 */
const DRIVE_EXPORT: Record<string, string> = {
  'application/vnd.google-apps.document': 'text/plain',
  'application/vnd.google-apps.spreadsheet': 'text/csv',
  'application/vnd.google-apps.presentation': 'text/plain',
};
const DRIVE_RAW = new Set(['text/markdown']);
const DRIVE_KIND: Record<string, string> = {
  'application/vnd.google-apps.document': '구글 문서',
  'application/vnd.google-apps.spreadsheet': '구글 시트',
  'application/vnd.google-apps.presentation': '구글 슬라이드',
  'text/markdown': '마크다운',
  'application/pdf': 'PDF',
};
const DRIVE_TYPES = Object.keys(DRIVE_KIND);

const EMPTY_SOURCES: KnowledgeSources = { portfolio: [], blog: [], github: [] };
const EMPTY_STATE: SyncState = { refreshAt: null, lastSyncAt: null, feeds: {}, errors: {} };

export async function getSources(env: Env): Promise<KnowledgeSources> {
  return { ...EMPTY_SOURCES, ...(await getSetting<KnowledgeSources>(env.DB, SOURCES_KEY, EMPTY_SOURCES)) };
}

/** 출처 저장. GitHub 는 주소를 줘도 사용자 이름만 남긴다. 바뀌면 바로 새로 고치게 한다 */
export async function putSources(env: Env, now: Date, input: { portfolio?: string[]; blog?: string[]; github?: string[] }): Promise<KnowledgeSources> {
  const urls = (xs: string[] | undefined) => [...new Set((xs ?? []).map((x) => x.trim()).filter((x) => /^https:\/\/[^\s]+$/i.test(x)))].slice(0, 5);
  const gh = [
    ...new Set(
      (input.github ?? [])
        .map((x) => x.trim().replace(/^https?:\/\/(www\.)?github\.com\//i, '').replace(/[/?#].*$/, ''))
        .filter((x) => /^[A-Za-z0-9-]{1,39}$/.test(x)),
    ),
  ].slice(0, 3);
  const next: KnowledgeSources = { portfolio: urls(input.portfolio), blog: urls(input.blog), github: gh };
  await putSetting(env.DB, SOURCES_KEY, next, now);
  const st = await getSetting<SyncState>(env.DB, STATE_KEY, EMPTY_STATE);
  await putSetting(env.DB, STATE_KEY, { ...st, refreshAt: null }, now);
  return next;
}

/** 짧은 해시(바뀜 확인용, 보안 용도 아님) */
export function hashOf(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/** 문서 본문 정리: 공백 하나로, 지시형 문장 빼기, 길이 제한 */
export function cleanBody(text: string, max = BODY_MAX): string {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?。]|다\.|요\.)\s+/)
    .filter((s) => !isInjection(s))
    .join(' ')
    .trim()
    .slice(0, max);
}

/** README 마크다운을 읽을 만한 글로(그림·배지·코드 블록·HTML 빼기) */
export function markdownToText(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#+\s*/gm, '')
    .replace(/[*_`>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

interface DocInput {
  id: string;
  source: KnowledgeSource;
  title: string;
  url: string | null;
  body: string;
  tags?: string;
  docDate?: string | null;
  hash: string;
}
async function upsert(env: Env, now: Date, d: DocInput): Promise<void> {
  await run(
    env.DB,
    `INSERT INTO knowledge_docs (id, source, title, url, body, tags, doc_date, hash, fetched_at) VALUES (?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET title=excluded.title, url=excluded.url, body=excluded.body, tags=excluded.tags, doc_date=excluded.doc_date, hash=excluded.hash, fetched_at=excluded.fetched_at`,
    d.id,
    d.source,
    d.title.slice(0, 200),
    d.url,
    d.body.slice(0, BODY_MAX),
    (d.tags ?? '').slice(0, 300),
    d.docDate ?? null,
    d.hash,
    now.toISOString(),
  );
}

// ---------------- RSS ----------------
export interface FeedItem {
  title: string;
  link: string;
  description: string;
  categories: string[];
  date: string | null;
}
const cdata = (s: string) => s.replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1').trim();
export function parseFeed(xml: string): FeedItem[] {
  const out: FeedItem[] = [];
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) ?? xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) ?? [];
  for (const b of blocks.slice(0, 200)) {
    const tag = (t: string) => {
      const m = new RegExp(`<${t}[^>]*>([\\s\\S]*?)<\\/${t}>`, 'i').exec(b);
      return m ? cdata(m[1]!) : '';
    };
    const link = tag('link') || /<link[^>]*href="([^"]+)"/i.exec(b)?.[1] || tag('guid');
    if (!/^https:\/\//i.test(link)) continue;
    const date = tag('pubDate') || tag('published') || tag('updated');
    const t = Date.parse(date);
    out.push({
      title: htmlToText(tag('title')).slice(0, 200),
      link: link.trim(),
      description: htmlToText(tag('description') || tag('summary') || tag('content:encoded')).slice(0, 600),
      categories: [...b.matchAll(/<category[^>]*>([\s\S]*?)<\/category>/gi)].map((m) => cdata(m[1]!)).filter(Boolean).slice(0, 8),
      date: Number.isFinite(t) ? new Date(t).toISOString() : null,
    });
  }
  return out;
}

/** 블로그 주소 → RSS 주소(페이지의 alternate 링크, 없으면 흔한 경로) */
async function discoverFeed(deps: AppDeps, url: string): Promise<{ feed: string; fetches: number }> {
  if (/\.(xml|rss|atom)(\?|$)/i.test(url)) return { feed: url, fetches: 0 };
  const page = await safeFetch(deps, url);
  const m = /<link[^>]+type="application\/(?:rss|atom)\+xml"[^>]*>/i.exec(page.body)?.[0];
  const href = m && /href="([^"]+)"/i.exec(m)?.[1];
  return { feed: new URL(href || '/rss.xml', page.finalUrl).toString(), fetches: 1 };
}

// ---------------- 동기화 ----------------
export interface SyncResult {
  fetches: number;
  updated: number;
  pending: number;
  errors: Record<string, string>;
}

/** 한 번 돌기: 때가 되면 목록을 새로 고치고, 남은 본문을 예산만큼 읽는다. 다음에 돌 시각을 저장한다 */
export async function syncKnowledge(env: Env, deps: AppDeps, opts: { force?: boolean } = {}): Promise<SyncResult> {
  const now = deps.now();
  const sources = await getSources(env);
  const st = { ...EMPTY_STATE, ...(await getSetting<SyncState>(env.DB, STATE_KEY, EMPTY_STATE)) };
  const errors: Record<string, string> = {};
  let fetches = 0;
  let updated = 0;
  const refresh = opts.force || !st.refreshAt || now.getTime() >= Date.parse(st.refreshAt);
  const fail = (key: string, e: unknown) => {
    errors[key] = ((e as Error).message || 'error').slice(0, 160);
  };

  if (refresh) {
    // 이미 가진 문서의 바뀜 표시를 한 번에 읽는다(문서마다 묻지 않음 — 하위 요청 한도)
    const known = new Map((await all<{ id: string; hash: string }>(env.DB, `SELECT id, hash FROM knowledge_docs`)).map((r) => [r.id, r.hash]));
    // 아침 브리핑·HQ: 하루 한 문서(그날 마지막 상태로 덮어씀)
    if (env.APP_MODE !== 'demo') {
      try {
        fetches++;
        const b = await loadBrief(env, deps);
        if (b.available) {
          const day = kstDay(now);
          const lines = Object.values(b.services)
            .filter((s) => s?.digest)
            .map((s) => `[${s!.name}] ${s!.digest!.headline} ${s!.digest!.lines.slice(0, 6).join(' / ')}`);
          if (lines.length) {
            await upsert(env, now, { id: `morningbrief:${day}`, source: 'morningbrief', title: `아침 브리핑 ${day}`, url: null, body: lines.join('\n'), tags: Object.values(b.services).map((s) => s?.name ?? '').join(' '), docDate: day, hash: hashOf(lines.join()) });
            updated++;
          }
        }
      } catch (e) {
        fail('morningbrief', e);
      }
      try {
        fetches++;
        const h = await loadHq(env, deps);
        if (h.available) {
          const day = kstDay(now);
          const body = [
            `프로젝트: ${h.projects.map((p) => `${p.name}(${p.status})`).join(', ') || '없음'}`,
            `열린 장애: ${h.openIncidents.map((i) => `${i.title}(${i.severity})`).join(', ') || '없음'}`,
            `최근 게시: ${h.recentPublications.map((p) => `${p.channel} ${p.title}(${p.status})`).join(', ') || '없음'}`,
          ].join('\n');
          await upsert(env, now, { id: `hq:${day}`, source: 'hq', title: `HQ 기록 ${day}`, url: null, body, tags: 'HQ 자동화 장애 게시', docDate: day, hash: hashOf(body) });
          updated++;
        }
      } catch (e) {
        fail('hq', e);
      }
    }

    // 포트폴리오: 페이지 하나를 몇 조각으로
    const keepPortfolio = new Set<string>();
    for (const url of sources.portfolio) {
      try {
        fetches++;
        const page = await safeFetch(deps, url);
        const ex = extract(page.body, page.contentType);
        const text = cleanBody(htmlToText(page.body.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ')), 60_000);
        const parts = Math.max(1, Math.ceil(text.length / 3000));
        for (let i = 0; i < parts && i < 12; i++) {
          const id = `portfolio:${hashOf(url)}:${i}`;
          keepPortfolio.add(id);
          const body = text.slice(i * 3000, (i + 1) * 3000);
          await upsert(env, now, { id, source: 'portfolio', title: `${ex.title ?? '포트폴리오'} (${i + 1}/${parts})`, url, body, tags: '포트폴리오 소개 프로젝트', docDate: kstDay(now), hash: hashOf(body) });
          updated++;
        }
      } catch (e) {
        fail(`portfolio ${url}`, e);
      }
    }
    if (!errors[`portfolio ${sources.portfolio[0]}`]) await dropMissing(env, 'portfolio', keepPortfolio);

    // 블로그: RSS 로 글 목록, 본문은 아래 "남은 일"에서
    const keepBlog = new Set<string>();
    for (const url of sources.blog) {
      try {
        let feed = st.feeds[url];
        if (!feed) {
          const d = await discoverFeed(deps, url);
          fetches += d.fetches;
          feed = d.feed;
          st.feeds[url] = feed;
        }
        fetches++;
        const items = parseFeed((await safeFetch(deps, feed)).body);
        for (const it of items) {
          const id = `blog:${hashOf(it.link)}`;
          keepBlog.add(id);
          const old = known.has(id) ? { hash: known.get(id)! } : null;
          const stamp = hashOf(`${it.title}|${it.date}|${it.description}`);
          if (old && old.hash.endsWith(stamp)) continue; // 바뀐 것 없음(본문은 이미 있거나 기다리는 중)
          await upsert(env, now, { id, source: 'blog', title: it.title, url: it.link, body: [it.description, it.categories.join(' ')].join(' ').trim(), tags: it.categories.join(' '), docDate: it.date, hash: `rss:${stamp}` });
          updated++;
        }
      } catch (e) {
        fail(`blog ${url}`, e);
      }
    }
    if (sources.blog.length && !Object.keys(errors).some((k) => k.startsWith('blog'))) await dropMissing(env, 'blog', keepBlog);
    if (!sources.blog.length) await dropMissing(env, 'blog', new Set());

    // GitHub: 공개 저장소 목록(설명·언어·주제), README 는 아래 "남은 일"에서
    const keepRepos = new Set<string>();
    for (const user of sources.github) {
      try {
        fetches++;
        const res = await github(env, deps, `/users/${user}/repos?per_page=100&sort=pushed`);
        const repos = (await res.json()) as GhRepo[];
        for (const r of repos) {
          if (r.private) continue;
          const id = `github:${r.full_name.toLowerCase()}`;
          keepRepos.add(id);
          const meta = [r.description ?? '', r.language ? `언어 ${r.language}` : '', r.topics?.length ? `주제 ${r.topics.join(', ')}` : '', r.homepage ? `홈페이지 ${r.homepage}` : '', r.fork ? '포크한 저장소' : '', `별 ${r.stargazers_count}`, `마지막 푸시 ${r.pushed_at.slice(0, 10)}`].filter(Boolean).join(' · ');
          const stamp = hashOf(`${r.pushed_at}|${meta}`);
          if (known.get(id)?.endsWith(stamp)) continue;
          const old = known.has(id) ? await first<{ hash: string; body: string }>(env.DB, `SELECT hash, body FROM knowledge_docs WHERE id = ?`, id) : null;
          const readme = old?.hash.startsWith('full:') ? old.body.split('\n\nREADME: ')[1] : undefined;
          await upsert(env, now, {
            id,
            source: 'github',
            title: r.name,
            url: r.html_url,
            body: readme ? `${meta}\n\nREADME: ${readme}` : meta,
            tags: [r.language ?? '', ...(r.topics ?? [])].join(' '),
            docDate: r.pushed_at,
            hash: `meta:${stamp}`, // README 를 (다시) 읽어야 함
          });
          updated++;
        }
      } catch (e) {
        fail(`github ${user}`, e);
      }
    }
    if (sources.github.length && !Object.keys(errors).some((k) => k.startsWith('github'))) await dropMissing(env, 'github', keepRepos);
    if (!sources.github.length) await dropMissing(env, 'github', new Set());
    if (!sources.portfolio.length) await dropMissing(env, 'portfolio', new Set());

    // Google 드라이브(같은 구글 연결에 drive.readonly 를 허락했을 때만): 최근 수정 순 300개까지 목록, 본문은 아래 "남은 일"에서
    if (await driveGranted(env)) {
      const keepDrive = new Set<string>();
      let token = '';
      let ok = true;
      for (let page = 0; page < DRIVE_PAGES; page++) {
        try {
          fetches++;
          const q = new URLSearchParams({
            q: `trashed = false and (${DRIVE_TYPES.map((t) => `mimeType = '${t}'`).join(' or ')})`,
            orderBy: 'modifiedTime desc',
            pageSize: '100',
            fields: 'nextPageToken, files(id, name, mimeType, modifiedTime, webViewLink, size, owners(me))',
            ...(token ? { pageToken: token } : {}),
          });
          const j = (await (await driveFetch(env, deps, `/files?${q}`)).json()) as { nextPageToken?: string; files?: DriveFile[] };
          for (const f of j.files ?? []) {
            if (DRIVE_SKIP_NAME.test(f.name)) continue;
            const id = `gdrive:${f.id}`;
            keepDrive.add(id);
            const stamp = hashOf(`${f.modifiedTime}|${f.name}`);
            const old = known.has(id) ? { hash: known.get(id)! } : null;
            if (old && old.hash.endsWith(stamp)) continue;
            const kind = DRIVE_KIND[f.mimeType] ?? '파일';
            const readable = Boolean(DRIVE_EXPORT[f.mimeType]) || (DRIVE_RAW.has(f.mimeType) && Number(f.size ?? 0) < 500_000);
            await upsert(env, now, { id, source: 'gdrive', title: f.name, url: f.webViewLink ?? null, body: `${kind} · 마지막 수정 ${f.modifiedTime.slice(0, 10)}`, tags: `드라이브 ${kind}`, docDate: f.modifiedTime, hash: `${readable ? 'meta' : 'full'}:${stamp}` });
            updated++;
          }
          token = j.nextPageToken ?? '';
          if (!token) break;
        } catch (e) {
          ok = false;
          fail('gdrive', e);
          break;
        }
      }
      if (ok) await dropMissing(env, 'gdrive', keepDrive); // 최근 것만 두므로 목록에서 밀려난 파일도 지운다
    } else await dropMissing(env, 'gdrive', new Set());

    await run(env.DB, `DELETE FROM knowledge_docs WHERE source IN ('morningbrief','hq') AND doc_date < ?`, kstDay(new Date(now.getTime() - SNAPSHOT_KEEP_DAYS * 86_400_000)));
    st.refreshAt = new Date(now.getTime() + REFRESH_MS).toISOString();
  }

  // 남은 일: 블로그 글 본문, README (최근 것부터, 예산만큼)
  const todo = await all<{ id: string; source: KnowledgeSource; url: string | null; title: string; body: string; hash: string }>(
    env.DB,
    `SELECT id, source, url, title, body, hash FROM knowledge_docs WHERE ${PENDING_SQL} ORDER BY doc_date DESC`,
  );
  for (const d of todo) {
    if (fetches >= FETCH_BUDGET) break;
    fetches++;
    const stamp = d.hash.slice(d.hash.indexOf(':') + 1);
    try {
      if (d.source === 'blog' && d.url) {
        const page = await safeFetch(deps, d.url);
        const ex = extract(page.body, page.contentType);
        const body = cleanBody(`${d.body} ${ex.text}`);
        await upsert(env, now, { ...(await docFields(env, d.id)), body, hash: `full:${stamp}` });
      } else if (d.source === 'gdrive') {
        const fileId = d.id.slice('gdrive:'.length);
        const meta = (await first<{ tags: string }>(env.DB, `SELECT tags FROM knowledge_docs WHERE id = ?`, d.id))?.tags ?? '';
        const exportType = Object.entries(DRIVE_KIND).find(([, v]) => meta.includes(v))?.[0];
        const as = exportType ? DRIVE_EXPORT[exportType] : undefined;
        const res = await driveFetch(env, deps, as ? `/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(as)}` : `/files/${encodeURIComponent(fileId)}?alt=media`);
        const text = res.status === 404 ? '' : cleanBody((await res.text()).slice(0, 200_000), 3600);
        const head = d.body.split('\n\n')[0] ?? d.body;
        await upsert(env, now, { ...(await docFields(env, d.id)), body: text ? `${head}\n\n${text}` : head, hash: `full:${stamp}` });
      } else if (d.source === 'github') {
        const full = d.id.slice('github:'.length);
        const res = await github(env, deps, `/repos/${full}/readme`, 'application/vnd.github.raw');
        const meta = d.body.split('\n\nREADME: ')[0] ?? d.body;
        const readme = res.status === 404 ? '' : cleanBody(markdownToText((await res.text()).slice(0, 200_000)), 3200);
        await upsert(env, now, { ...(await docFields(env, d.id)), body: readme ? `${meta}\n\nREADME: ${readme}` : meta, hash: `full:${stamp}` });
      }
      updated++;
    } catch (e) {
      fail(d.id, e);
      // 계속 실패하는 글이 줄을 막지 않게 목록 정보만으로 끝낸 것으로 둔다
      await run(env.DB, `UPDATE knowledge_docs SET hash = ? WHERE id = ?`, `full:${stamp}`, d.id);
    }
  }
  const pending = (await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM knowledge_docs WHERE ${PENDING_SQL}`))?.n ?? 0;
  st.lastSyncAt = now.toISOString();
  st.errors = errors;
  await putSetting(env.DB, STATE_KEY, { ...st, pendingAt: pending > 0 ? new Date(now.getTime() + PENDING_RETRY_MS).toISOString() : null }, now);
  return { fetches, updated, pending, errors };
}

async function docFields(env: Env, id: string): Promise<DocInput> {
  const r = (await first<{ id: string; source: KnowledgeSource; title: string; url: string | null; body: string; tags: string; doc_date: string | null; hash: string }>(env.DB, `SELECT * FROM knowledge_docs WHERE id = ?`, id))!;
  return { id: r.id, source: r.source, title: r.title, url: r.url, body: r.body, tags: r.tags, docDate: r.doc_date, hash: r.hash };
}

async function dropMissing(env: Env, source: KnowledgeSource, keep: Set<string>): Promise<void> {
  const gone = (await all<{ id: string }>(env.DB, `SELECT id FROM knowledge_docs WHERE source = ?`, source)).map((r) => r.id).filter((id) => !keep.has(id));
  // 한 번에 50개씩(D1 바인딩 수 한도 안쪽)
  for (let i = 0; i < gone.length; i += 50) {
    const part = gone.slice(i, i + 50);
    await run(env.DB, `DELETE FROM knowledge_docs WHERE id IN (${part.map(() => '?').join(',')})`, ...part);
  }
}

interface GhRepo {
  name: string;
  full_name: string;
  html_url: string;
  description: string | null;
  language: string | null;
  topics?: string[];
  homepage: string | null;
  fork: boolean;
  private: boolean;
  stargazers_count: number;
  pushed_at: string;
}
async function github(env: Env, deps: AppDeps, path: string, accept = 'application/vnd.github+json'): Promise<Response> {
  const headers: Record<string, string> = { accept, 'user-agent': 'rang-knowledge', 'x-github-api-version': '2022-11-28' };
  // 공개 저장소 읽기는 토큰 없이도 되지만, Cloudflare 공용 IP 의 한도(시간당 60번)를 피하려고 읽기 전용 토큰이 있으면 쓴다
  if (env.RANG_READ_TOKEN) headers.authorization = `Bearer ${env.RANG_READ_TOKEN}`;
  const res = await deps.fetch(`https://api.github.com${path}`, { headers });
  if (!res.ok && res.status !== 404) throw new Error(`GitHub HTTP ${res.status}`);
  return res;
}

/** Agenda: 다음에 돌 시각(ms) */
export async function nextKnowledgeAt(env: Env): Promise<number> {
  // 출처가 없어도 아침 브리핑·HQ 기록은 쌓으므로 처음 한 번은 바로 돈다
  const st = await getSetting<SyncState & { pendingAt?: string | null }>(env.DB, STATE_KEY, EMPTY_STATE);
  const t = [st.pendingAt, st.refreshAt].filter(Boolean).map((x) => Date.parse(x!));
  return t.length ? Math.min(...t) : 0;
}

// ---------------- 상태 ----------------
export type KnowledgeStatus = KnowledgeStatusDto;
export async function knowledgeStatus(env: Env): Promise<KnowledgeStatus> {
  const rows = await all<{ source: KnowledgeSource; n: number }>(env.DB, `SELECT source, COUNT(*) AS n FROM knowledge_docs GROUP BY source`);
  const st = await getSetting<SyncState>(env.DB, STATE_KEY, EMPTY_STATE);
  const pending = (await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM knowledge_docs WHERE ${PENDING_SQL}`))?.n ?? 0;
  return { drive: await driveGranted(env), sources: await getSources(env), counts: Object.fromEntries(rows.map((r) => [r.source, r.n])), lastSyncAt: st.lastSyncAt, pending, errors: st.errors ?? {} };
}

// ---------------- 검색 ----------------
const PARTICLES = ['에서는', '으로는', '이라는', '이라고', '에서', '으로', '이랑', '하고', '까지', '부터', '에게', '한테', '이야', '이에요', '예요', '은', '는', '이', '가', '을', '를', '에', '도', '만', '로', '와', '과', '랑', '야', '요'];
const STOP = new Set(
  '내 나의 나 제 저 저의 내가 제가 뭐 뭐야 뭐가 뭔지 뭘 무슨 어떤 어떻게 있어 있나 있는 알려줘 알려 알아 줘 해줘 해 대해 대해서 관련 관련된 글 거 것 좀 어때 했어 썼어 쓴 만든 만들었어 올린 최근 최신 요즘 요새 지금 전부 다 모두 목록 리스트 정리 설명 소개 해봐 말해 말해줘 기준 중 중에 그 이 저것 이거 그거 랭 혹시'.split(' '),
);
const SOURCE_WORDS: { re: RegExp; source: KnowledgeSource }[] = [
  { re: /블로그|포스팅|포스트/, source: 'blog' },
  { re: /포트폴리오/, source: 'portfolio' },
  { re: /깃허브|github|저장소|레포|repo/i, source: 'github' },
  { re: /브리핑|고정비|칩플리|청약|자비스/, source: 'morningbrief' },
  { re: /\bHQ\b|장애|게시\s*기록/i, source: 'hq' },
  { re: /드라이브|drive|구글\s*(문서|시트|독스)|스프레드시트/i, source: 'gdrive' },
];

export function terms(text: string): string[] {
  const out: string[] = [];
  for (let w of text.toLowerCase().split(/[^\p{L}\p{N}+#.]+/u)) {
    w = w.replace(/^\.+|\.+$/g, '');
    if (!w) continue;
    for (const p of PARTICLES) {
      if (w.length > p.length && w.endsWith(p)) {
        w = w.slice(0, -p.length);
        break;
      }
    }
    if ((w.length < 2 && !/[가-힣]/.test(w)) || STOP.has(w)) continue;
    // 출처 이름 자체(블로그·저장소·드라이브 …)는 점수 대신 출처 고르기에. "레포볼트"처럼 출처 이름을 품은 다른 낱말은 둔다
    if (SOURCE_WORDS.some((s) => { const m = s.re.exec(w); return Boolean(m) && m![0].length >= w.length - 1; })) continue;
    if (!out.includes(w)) out.push(w);
  }
  return out.slice(0, 12);
}

export interface KnowledgeHit {
  id: string;
  source: KnowledgeSource;
  title: string;
  url: string | null;
  docDate: string | null;
  body: string;
  score: number;
  snippet: string;
}
interface Row {
  id: string;
  source: KnowledgeSource;
  title: string;
  url: string | null;
  body: string;
  tags: string;
  doc_date: string | null;
}

export function wantedSources(text: string): KnowledgeSource[] {
  return SOURCE_WORDS.filter((s) => s.re.test(text)).map((s) => s.source);
}

/** 질문 단어가 가장 많이 모인 구간(문서 앞부분이 아니라). AI 에 넘길 자료 */
export function passageOf(body: string, ts: string[], max = 1400): string {
  if (body.length <= max || !ts.length) return body.slice(0, max);
  const lower = body.toLowerCase();
  let best = 0;
  let bestScore = -1;
  for (let start = 0; start < body.length; start += 200) {
    const win = lower.slice(start, start + max);
    const score = ts.reduce((n, t) => n + Math.min(win.split(t).length - 1, 5), 0);
    if (score > bestScore) {
      bestScore = score;
      best = start;
    }
  }
  return (best > 0 ? '…' : '') + body.slice(best, best + max);
}

function snippetOf(body: string, ts: string[], max = 260): string {
  const p = passageOf(body, ts, max);
  return p.trim() + (p.length >= max && !body.endsWith(p.slice(-20)) ? '…' : '');
}

/**
 * 한글로 쓴 외래어("웨어로그")와 영어 이름("WearLog")을 맞춰 보는 거친 발음 뼈대.
 * 모음은 버리고 자음을 비슷한 소리끼리 묶은 뒤(ㄹ/l/r → L, ㅂ/ㅍ/b/p/f/v → B …) 연달아 같은 것은 하나로 줄인다.
 * 사전·AI 없이 글자 규칙만 쓴다. 뼈대가 3자 넘을 때만 비교해 우연히 맞는 일을 줄인다.
 */
const CHO = ['G', 'G', 'N', 'D', 'D', 'L', 'M', 'B', 'B', 'S', 'S', '', 'S', 'S', 'S', 'G', 'D', 'B', ''];
const JONG = ['', 'G', 'G', 'G', 'N', 'N', 'N', 'D', 'L', 'L', 'L', 'L', 'L', 'L', 'L', 'L', 'M', 'B', 'B', 'D', 'D', 'N', 'D', 'D', 'G', 'D', 'B', ''];
const W_VOWEL = new Set([9, 10, 11, 14, 15, 16]); // ㅘ ㅙ ㅚ ㅝ ㅞ ㅟ

function squeeze(s: string): string {
  return s.replace(/(.)\1+/g, '$1');
}

export function hangulSkeleton(word: string): string {
  let out = '';
  for (const ch of word) {
    const c = ch.charCodeAt(0) - 0xac00;
    if (c < 0 || c > 11171) continue;
    const cho = Math.floor(c / 588);
    const jung = Math.floor((c % 588) / 28);
    out += (CHO[cho] ?? '') + (W_VOWEL.has(jung) ? 'W' : '') + (JONG[c % 28] ?? '');
  }
  return squeeze(out);
}

export function latinSkeleton(word: string): string {
  const w = word.toLowerCase().replace(/[^a-z]/g, '');
  const vowel = (i: number) => /[aeiouy]/.test(w[i] ?? '');
  let out = '';
  for (let i = 0; i < w.length; i++) {
    const c = w[i]!;
    const two = w.slice(i, i + 2);
    if (two === 'ch' || two === 'sh') { out += 'S'; i++; continue; }
    if (two === 'th') { out += 'D'; i++; continue; }
    if (two === 'ph') { out += 'B'; i++; continue; }
    if (two === 'ck') { out += 'G'; i++; continue; }
    if (two === 'ng') { out += /[eiy]/.test(w[i + 2] ?? '') ? 'NS' : 'N'; i++; continue; } // strange·change 의 g 는 ㅈ
    if (two === 'ge' && i + 2 === w.length) { out += 'S'; i++; continue; } // image·page
    if (two === 'gh') { i++; continue; }
    if (vowel(i) || c === 'h') continue;
    if (c === 'r' && i > 0 && vowel(i - 1) && !vowel(i + 1)) continue; // wear·star 의 r 은 한글로 안 적는다
    if (c === 'w') { if (vowel(i + 1)) out += 'W'; continue; }
    if (c === 'c') { out += /[eiy]/.test(w[i + 1] ?? '') ? 'S' : 'G'; continue; }
    if (c === 'x') { out += 'GS'; continue; }
    out += 'bpfv'.includes(c) ? 'B' : 'dt'.includes(c) ? 'D' : 'gkq'.includes(c) ? 'G' : 'sjz'.includes(c) ? 'S' : 'lr'.includes(c) ? 'L' : c.toUpperCase();
  }
  return squeeze(out);
}

/** 제목 속 영어 낱말(카멜 표기는 쪼갠 조각과 붙인 것 모두)의 뼈대 */
export function latinSkeletons(title: string): Set<string> {
  const out = new Set<string>();
  for (const word of title.match(/[A-Za-z]+/g) ?? []) {
    const parts = word.split(/(?<=[a-z])(?=[A-Z])/);
    for (let i = 0; i < parts.length; i++) for (let j = i + 1; j <= parts.length; j++) out.add(latinSkeleton(parts.slice(i, j).join('')));
  }
  return out;
}

/** 본문 속 영어 낱말의 뼈대(조합 없이 낱말·카멜 조각만, 3자 넘는 것) */
export function bodySkeletons(body: string): Set<string> {
  const out = new Set<string>();
  for (const word of body.match(/[A-Za-z]{4,}/g) ?? []) {
    out.add(latinSkeleton(word));
    for (const part of word.split(/(?<=[a-z])(?=[A-Z])/)) if (part.length >= 4) out.add(latinSkeleton(part));
  }
  return out;
}

/** 한글 낱말이 제목의 영어 이름과 소리가 같은지 */
export function soundsLikeTitle(term: string, skeletons: Set<string>): boolean {
  if (!/^[가-힣]{2,}$/.test(term)) return false;
  const k = hangulSkeleton(term);
  return k.length >= 3 && skeletons.has(k);
}

/** 글자로 읽는 이름: HQ → 에이치큐, ImJR → 임제이알 */
const LETTER: Record<string, string> = { A: '에이', B: '비', C: '씨', D: '디', E: '이', F: '에프', G: '지', H: '에이치', I: '아이', J: '제이', K: '케이', L: '엘', M: '엠', N: '엔', O: '오', P: '피', Q: '큐', R: '알', S: '에스', T: '티', U: '유', V: '브이', W: '더블유', X: '엑스', Y: '와이', Z: '제트' };
const spell = (s: string) => [...s.toUpperCase()].map((c) => LETTER[c] ?? '').join('');
/** 저장소 이름과 뼈대까지 같지만 흔히 쓰는 말. 이것만으로 내 저장소를 물은 것으로 보지 않는다 */
const EVERYDAY = new Set('기본 기반 개편 며칠 매출 통합 도착 바깥 그래도 바꿈 회의록 이미지 메시지 함수 커피 서버 수집 클라우드 데스크 지불 구분 쿠폰'.split(' '));
const JUNG = ['a', 'e', 'a', 'e', 'v', 'e', 'v', 'e', 'o', 'a', 'e', 'e', 'o', 'u', 'v', 'e', 'i', 'u', '', 'i', 'i'];
/** 영어 모음 묶음이 한글에서 날 수 있는 소리 */
const VOWEL: Record<string, string> = { a: 'aev', e: 'eiv', i: 'ia', o: 'oav', u: 'uav', y: 'ia', ee: 'i', ea: 'ie', ie: 'i', oo: 'uo', ou: 'auo', au: 'o', ai: 'e', ay: 'e', ei: 'ei' };
function vowelsFit(term: string, latin: string): boolean {
  const said = [...term].map((ch) => JUNG[Math.floor(((ch.charCodeAt(0) - 0xac00) % 588) / 28)] ?? '').filter(Boolean);
  let i = 0;
  for (const g of latin.toLowerCase().replace(/([^aeiouy])e$/, '$1').replace(/^y/, '').match(/[aeiouy]+/g) ?? []) {
    const ok = VOWEL[g] ?? [...g].map((c) => VOWEL[c] ?? '').join('');
    while (i < said.length && !ok.includes(said[i]!)) i++;
    if (i++ >= said.length) return false;
  }
  return true;
}

/**
 * 한글로 부른 것이 이 이름인가(라우팅용, D-91). soundsLikeTitle 보다 좁다: 이름 전체(또는 긴 조각)가 맞고 모음도 어울려야 한다.
 * "며칠" ↔ ImJR, "커피는" ↔ KeepOn, "클라우드" ↔ CloudRepo 처럼 자음만 우연히 같은 말을 거른다.
 */
export function soundsLikeName(term: string, title: string): boolean {
  if (!/^[가-힣]{2,}$/.test(term) || EVERYDAY.has(term)) return false;
  const whole = title.replace(/[^A-Za-z]/g, '');
  if (whole.length < 3) return false;
  if (whole.length <= 5 && term === spell(whole)) return true;
  const letters = whole.length <= 4 && /^[A-Z]+$/.test(whole) ? whole : /(?<=[a-z])[A-Z]{2,4}$/.exec(whole)?.[0];
  if (letters) {
    const head = whole.slice(0, -letters.length);
    const said = term.endsWith(spell(letters)) ? term.slice(0, -spell(letters).length) : null;
    return said !== null && (head ? !!said && hangulSkeleton(said) === latinSkeleton(head) : !said);
  }
  const parts = title.split(/[^A-Za-z]+|(?<=[a-z])(?=[A-Z])/).filter((w) => latinSkeleton(w).length >= 5);
  const k = hangulSkeleton(term);
  return k.length >= 3 && [whole, ...parts].some((w) => [w, w.replace(/ng(?=[aeiou])/i, 'nkg')].some((x) => latinSkeleton(x) === k) && vowelsFit(term, w));
}

export function scoreDocs(rows: Row[], text: string): KnowledgeHit[] {
  const ts = terms(text);
  const want = wantedSources(text);
  const recent = /(최근|최신|요즘|요새|마지막|새로)/.test(text);
  const phrases = ts.slice(0, -1).map((t, i) => `${t} ${ts[i + 1] ?? ""}`);
  const hits: KnowledgeHit[] = [];
  // 한글 외래어 낱말의 뼈대(본문 비교용, 3자 넘는 것만)
  const soundKeys = new Map(ts.filter((t) => /^[가-힣]{3,}$/.test(t)).map((t) => [t, hangulSkeleton(t)] as const).filter(([, s]) => s.length >= 3));
  for (const r of rows) {
    const title = r.title.toLowerCase();
    const tags = r.tags.toLowerCase();
    const body = r.body.toLowerCase();
    let score = 0;
    const sounds = /[A-Za-z]/.test(r.title) ? latinSkeletons(r.title) : null;
    let bodySounds: Set<string> | undefined;
    for (const t of ts) {
      if (title.includes(t)) score += t.length >= 3 ? 6 : 3;
      else if (sounds && soundsLikeTitle(t, sounds)) score += 6; // "웨어로그" ↔ WearLog
      else if (soundKeys.has(t) && !body.includes(t) && (bodySounds ??= bodySkeletons(r.body)).has(soundKeys.get(t)!)) score += 2; // 본문의 repovault
      if (tags.includes(t)) score += 3;
      const n = body.split(t).length - 1;
      if (n) score += 1 + Math.min(n, 4) * 0.5;
    }
    for (const p of phrases) if (body.includes(p) || title.includes(p)) score += 4;
    if (want.length) score = want.includes(r.source) ? score * 1.5 + (ts.length ? 0 : 1) : score * 0.4;
    if (score <= 0) continue;
    hits.push({ id: r.id, source: r.source, title: r.title, url: r.url, docDate: r.doc_date, body: r.body, score, snippet: snippetOf(r.body, ts) });
  }
  hits.sort((a, b) => (recent && Math.abs(b.score - a.score) < 3 ? (b.docDate ?? '').localeCompare(a.docDate ?? '') : b.score - a.score));
  return hits;
}

export async function searchKnowledge(env: Env, text: string, limit = 5): Promise<KnowledgeHit[]> {
  const rows = await all<Row>(env.DB, `SELECT id, source, title, url, body, tags, doc_date FROM knowledge_docs`);
  return scoreDocs(rows, text).slice(0, limit);
}

/** 날짜·시각은 누구의 글에나 있다. "7시 30분"이 저장소 설명에 있다고 그 프로젝트를 물은 것이 아니다(D-89) */
const WHEN_TERM = /^(?:\d+(?:년|월|일|시|분|초|시간|주|개월)?(?:반|쯤|에|부터|까지)?|오늘|내일|모레|글피|어제|그제|며칠|몇일|이번|다음|지난|오전|오후|새벽|아침|점심|저녁|낮|밤|매일|매주|[일월화수목금토]요일|주말|평일)$/;
/** 나나 내가 만든 것이라고 밝힌 말 */
const MINE = /(?<![가-힣])(?:내|나의|내가|제|제가|우리)(?=\s)|(?:만든|만들었던|쓴|썼던|올린|배포한)\s*(?:거|것|글|앱|사이트|서비스)/;
/** 돌고 있는지 묻는 말("틱톡에 자동 게시 되고 있어"). 내 자동화 이야기다 */
const RUNNING = /(되고\s*있|돌아가(?:고|나|는|$|[\s?])|올라(?:가|갔|왔)|(?:게시|배포|작동|동작|실행)\s*(?:됐|되|중|했|잘|하고))/;
/** 바깥 지식을 묻는 말. 글 제목에 낱말이 있어도 내 글을 찾는 것이 아니다 */
const GENERAL_ASK = /(뭐야|뭐예요|뭔가요|뭐지|무엇|뜻|의미|차이|방법|어떻게|왜|이유|추천|비교|얼마|가격|요금|비용|한도|최신|뉴스|원리|역사|종류|장점|단점|알려|설명|언제|몇|어디|누구|누가)/;

/**
 * 이 말이 내 자료(저장소·글·포트폴리오)에 대한 것인지(라우팅용). 낱말이 겹치는 것만으로는 아니다(D-91):
 *  ① 저장소 이름을 불렀거나 ② 포트폴리오가 소개하는 이름이거나 ③ 내 것이라고 밝혔거나 돌고 있는지 물으면서 내용이 겹치거나
 *  ④ 바깥 지식을 묻는 말이 아니고 글 제목의 낱말을 둘 넘게 말했을 때
 */
export async function aboutMeMatch(env: Env, text: string): Promise<boolean> {
  const said = terms(text);
  const ts = said.filter((t) => !WHEN_TERM.test(t));
  if (!ts.length && !SOURCE_WORDS.some((s) => s.re.test(text))) return false;
  const rows = await all<{ source: KnowledgeSource; title: string; body: string }>(env.DB, `SELECT source, title, body FROM knowledge_docs WHERE source IN ('github','blog','portfolio')`);
  const pairs = said.slice(0, -1).flatMap((t, i) => (WHEN_TERM.test(t) || WHEN_TERM.test(said[i + 1]!) ? [] : [[t, said[i + 1]!] as const]));
  // 부른 이름: 조사를 뗀 낱말과 이어진 두 낱말("스트레인지 레코즈"). terms 는 "칩플리"를 출처 이름으로 보고 빼므로 여기서는 따로 나눈다
  const words = (text.match(/[\p{L}\p{N}_-]+/gu) ?? []).flatMap((w) => {
    const josa = PARTICLES.find((p) => w.length > p.length + 1 && w.endsWith(p));
    return josa ? [w, w.slice(0, -josa.length)] : [w];
  });
  const names = [...words, ...words.slice(0, -1).map((w, i) => w + words[i + 1]!)].filter((w) => !WHEN_TERM.test(w));
  const bare = (s: string) => s.toLowerCase().replace(/[-_\s]/g, '');
  const mine = MINE.test(text);
  const topical = mine || RUNNING.test(text);
  for (const r of rows) {
    const title = r.title.toLowerCase();
    const body = r.body.toLowerCase();
    if (r.source === 'github') {
      if (names.some((t) => t.length >= 3 && bare(r.title) === bare(t))) return true;
      if (names.some((t) => soundsLikeName(t, r.title))) return true;
    }
    if (topical && pairs.some(([a, b]) => body.includes(`${a} ${b}`))) return true;
    if (r.source === 'blog') {
      const inTitle = ts.filter((t) => t.length >= 2 && title.includes(t));
      if (mine && inTitle.some((t) => t.length >= 4)) return true;
      if (!GENERAL_ASK.test(text) && inTitle.length >= 2 && inTitle.some((t) => t.length >= 4)) return true;
    }
    // "쇼트메이트는 …", "쇼트메이트 — …"처럼 포트폴리오가 이름으로 소개한 것만. 본문에 나온 "데이터베이스"는 이름이 아니다
    if (r.source === 'portfolio' && ts.some((t) => t.length >= 3 && /^[가-힣]+$/.test(t) && (introduces(body, t) || (body.includes(t) && new RegExp(`${t}(?:이라는|라는)?\\s*(?:앱|어플|서비스|프로젝트|사이트)`).test(text))))) return true;
  }
  return false;
}
/** "쇼트메이트 — …"처럼 줄표로 설명이 이어지거나, 따옴표 안이거나, 문장 첫머리에서 "…는 … 앱"이라고 소개한 낱말 */
function introduces(body: string, name: string): boolean {
  return new RegExp(`${name}\\??\\s[—–-]\\s|[“"'‘「]${name}[”"'’」]|(?:^|[.!?•·|]\\s*)${name}(?:은|는)\\s.{0,50}(?:앱|서비스|사이트|자동화|프로젝트|도구|비서|게임)`).test(body);
}
