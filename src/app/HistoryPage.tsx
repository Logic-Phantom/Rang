// R45-02 HISTORY: 위는 통합 검색, 아래는 날짜순 타임라인(분류·상태·기간 필터, 더 보기 커서).
// 예정과 완료를 글자로 구분하고, 같은 사건이 여러 줄이면 접은 수를 붙인다. 검색 범위 제한은 결과 위에 그대로 적는다.
import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import {
  SEARCH_TYPE_LABEL,
  TIMELINE_CATEGORIES,
  TIMELINE_CATEGORY_LABEL,
  TIMELINE_PHASES,
  TIMELINE_PHASE_LABEL,
  type SearchResultDto,
  type TimelineCategory,
  type TimelineEntryDto,
  type TimelinePageDto,
  type TimelinePhase,
} from '@shared/timeline';
import { COPY } from '@/copy';
import { SEARCH_EVENT, takeSearch } from './palette';
import { api } from '@/lib/api';
import { linkHandler } from '@/lib/router';
import { PageHead } from './PageHead';

const ReportSection = lazy(() => import('./ReportSection').then((m) => ({ default: m.ReportSection })));
const H = COPY.history;
const kst = (d: Date) => new Date(d.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
const addDays = (s: string, n: number) => kst(new Date(new Date(`${s}T12:00:00+09:00`).getTime() + n * 86400_000));
const when = (e: { at: string | null; date?: string | null }) => {
  if (!e.at) return '';
  if (e.date) return e.date.slice(2).replace(/-/g, '.');
  // 날짜만 있는 기록(장부 구매일·대화 요약일)은 서버가 KST 자정으로 보낸다 → 시각을 붙이지 않는다
  if (e.at.endsWith('T00:00:00+09:00')) return e.at.slice(2, 10).replace(/-/g, '.');
  // 날짜만 있는 줄과 같은 꼴(26.12.20 19:00)로 맞춘다
  const t = new Date(new Date(e.at).getTime() + 9 * 3_600_000).toISOString();
  return `${t.slice(2, 10).replace(/-/g, '.')} ${t.slice(11, 16)}`;
};
const Go = ({ href, children }: { href: string | null; children: React.ReactNode }) =>
  href ? (
    href.startsWith('/') ? (
      <a className="line-link" href={href} onClick={linkHandler}>
        {children}
      </a>
    ) : (
      <a className="line-link" href={href} target="_blank" rel="noreferrer noopener">
        {children}
      </a>
    )
  ) : (
    <span>{children}</span>
  );

export function HistoryPage() {
  const today = kst(new Date());
  const [error, setError] = useState('');
  // 검색
  const [q, setQ] = useState('');
  const [res, setRes] = useState<SearchResultDto | null>(null);
  const [searching, setSearching] = useState(false);
  const search = async (text: string) => {
    if (!text.trim()) return;
    setSearching(true);
    setError('');
    try {
      setRes(await api<SearchResultDto>(`/api/search?q=${encodeURIComponent(text.trim())}`));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSearching(false);
    }
  };
  // 빠른 이동에서 넘긴 검색어
  useEffect(() => {
    const take = () => {
      const t = takeSearch();
      if (!t) return;
      setQ(t);
      void search(t);
    };
    take();
    window.addEventListener(SEARCH_EVENT, take);
    return () => window.removeEventListener(SEARCH_EVENT, take);
  }, []);
  // 타임라인
  const [from, setFrom] = useState(addDays(today, -30));
  const [to, setTo] = useState(addDays(today, 14));
  const [cat, setCat] = useState<'' | TimelineCategory>('');
  const [phase, setPhase] = useState<'' | TimelinePhase>('');
  const [items, setItems] = useState<TimelineEntryDto[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const query = useCallback((c: string | null) => `/api/timeline?from=${from}&to=${to}${cat ? `&categories=${cat}` : ''}${phase ? `&phases=${phase}` : ''}&limit=30${c ? `&cursor=${encodeURIComponent(c)}` : ''}`, [from, to, cat, phase]);
  const load = useCallback(() => {
    if (!from || !to || from > to) return;
    setItems(null);
    api<TimelinePageDto>(query(null))
      .then((p) => {
        setItems(p.items);
        setCursor(p.nextCursor);
        setNotes(p.notes);
      })
      .catch((e) => {
        setItems([]);
        setError((e as Error).message);
      });
  }, [query, from, to]);
  useEffect(load, [load]);
  const more = async () => {
    if (!cursor) return;
    try {
      const p = await api<TimelinePageDto>(query(cursor));
      setItems((xs) => [...(xs ?? []), ...p.items]);
      setCursor(p.nextCursor);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <main className="page">
      <div className="page-inner">
        <PageHead title={H.title} lead={H.lead} />
        {error && (
          <p className="alert-line" role="alert">
            <span className="mono">!</span> {error}
          </p>
        )}
        <section className="section" aria-labelledby="h-search">
          <h2 id="h-search" className="mono label">
            {H.search}
          </h2>
          <form onSubmit={(e) => {
          e.preventDefault();
          void search(q);
        }} className="search-row" role="search" noValidate>
            <div className="field">
              <label className="sr-only" htmlFor="hq">
                {H.search}
              </label>
              <input id="hq" value={q} onChange={(e) => setQ(e.target.value)} placeholder={H.searchPlaceholder} maxLength={200} />
            </div>
            <button className="btn btn-primary" type="submit" disabled={searching || !q.trim()}>
              {searching ? H.searching : H.searchSubmit}
            </button>
          </form>
          {res && (
            <>
              <p className="note mono" role="status">
                {H.scope(res.scope)}
              </p>
              {res.scope.excluded.map((x) => (
                <p key={x} className="note">
                  {H.excluded(x)}
                </p>
              ))}
              <ul className="lines" aria-label={H.results}>
                {res.hits.length === 0 && <li className="empty">{H.noHits}</li>}
                {res.hits.map((x) => (
                  <li key={`${x.type}:${x.id}`} className="line line-flat">
                    <div className="line-main">
                      <Go href={x.href}>{x.title}</Go>
                      <span className="line-meta mono">
                        {SEARCH_TYPE_LABEL[x.type]}
                        {x.at ? ` · ${when(x)}` : ''}
                        {x.reason ? ` · ${x.reason}` : ''}
                      </span>
                      {x.snippet && <span className="note">{x.snippet}</span>}
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        <Suspense fallback={null}>
          <ReportSection
            onError={setError}
            onTimeline={(a, b, c) => {
              setFrom(a);
              setTo(b);
              setCat(c as TimelineCategory);
              setPhase('');
              document.getElementById('h-tl')?.scrollIntoView({ block: 'start' });
            }}
          />
        </Suspense>

        <section className="section" aria-labelledby="h-tl">
          <h2 id="h-tl" className="mono label">
            {H.timeline}
          </h2>
          <div className="filter-row filter-4">
            <div className="field field-kind">
              <label className="mono label" htmlFor="hf">
                {H.from}
              </label>
              <input id="hf" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
            </div>
            <div className="field field-kind">
              <label className="mono label" htmlFor="ht">
                {H.to}
              </label>
              <input id="ht" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
            </div>
            <div className="field field-kind">
              <label className="mono label" htmlFor="hc">
                {H.category}
              </label>
              <select id="hc" value={cat} onChange={(e) => setCat(e.target.value as '' | TimelineCategory)}>
                <option value="">{COPY.memory.all}</option>
                {TIMELINE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {TIMELINE_CATEGORY_LABEL[c]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field field-kind">
              <label className="mono label" htmlFor="hp">
                {H.phase}
              </label>
              <select id="hp" value={phase} onChange={(e) => setPhase(e.target.value as '' | TimelinePhase)}>
                <option value="">{COPY.memory.all}</option>
                {TIMELINE_PHASES.map((p) => (
                  <option key={p} value={p}>
                    {TIMELINE_PHASE_LABEL[p]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {notes.map((n) => (
            <p key={n} className="note">
              {n}
            </p>
          ))}
          <ul className="lines" aria-busy={items === null}>
            {items && items.length === 0 && <li className="empty">{H.empty}</li>}
            {items?.map((e) => (
              <li key={e.key} className="line line-flat" data-phase={e.phase}>
                <div className="line-main">
                  <Go href={e.href}>{e.title}</Go>
                  <span className="line-meta mono">
                    {when(e)} · {TIMELINE_CATEGORY_LABEL[e.category]} · {TIMELINE_PHASE_LABEL[e.phase]} · {e.source}
                    {e.folded ? ` · ${H.folded(e.folded)}` : ''}
                  </span>
                </div>
              </li>
            ))}
          </ul>
          {cursor && (
            <div className="actions">
              <button className="btn" type="button" onClick={() => void more()}>
                {H.more}
              </button>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
