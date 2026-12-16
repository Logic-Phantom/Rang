// 기억: 분류별 탭(전체·기본 정보·선호·프로젝트·일정·습관·임시) + 검색 + 중요도 거르기.
// 각 항목 오른쪽에 [고정] [수정] [삭제], 삭제는 같은 줄에서 한 번 더 확인한다.
// 기억 2.0: 추가하기 전에 중복·충돌을 확인하고, 곧 만료될 기억과 비슷한 기억 묶음을 위에 따로 보여 준다.
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  MEMORY_CATEGORIES,
  MEMORY_CATEGORY_LABEL,
  MEMORY_IMPORTANCE,
  MEMORY_IMPORTANCE_LABEL,
  MEMORY_KINDS,
  MEMORY_KIND_LABEL,
  type MemoryCategory,
  type MemoryCheckDto,
  type MemoryDto2,
  type MemoryImportance,
  type MemoryKind,
} from '@shared/types';
import { COPY } from '@/copy';
import { api } from '@/lib/api';
import { PageHead } from './PageHead';

type Tab = 'all' | MemoryCategory;
const SOON_MS = 14 * 86400_000;
const fmtDay = (iso: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit' }).format(new Date(iso));

export function MemoryPage() {
  const [items, setItems] = useState<MemoryDto2[] | null>(null);
  const [tab, setTab] = useState<Tab>('all');
  const [importance, setImportance] = useState<'' | MemoryImportance>('');
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<string[] | null>(null);
  const [dupes, setDupes] = useState<string[][]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [newText, setNewText] = useState('');
  const [newKind, setNewKind] = useState<MemoryKind>('preference');
  const [check, setCheck] = useState<MemoryCheckDto | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  const loadDupes = useCallback(() => {
    api<string[][]>('/api/memory/duplicates')
      .then(setDupes)
      .catch(() => setDupes([]));
  }, []);
  useEffect(() => {
    api<MemoryDto2[]>('/api/memory')
      .then(setItems)
      .catch((e) => setError((e as Error).message));
    loadDupes();
  }, [loadDupes]);

  // 검색은 서버 점수(조사 떼기·바이그램)를 쓴다. 입력이 멈추면 한 번만
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setFound(null);
      return;
    }
    const t = setTimeout(() => {
      api<MemoryDto2[]>(`/api/memory/search?q=${encodeURIComponent(q)}&expired=1`)
        .then((r) => setFound(r.map((m) => m.id)))
        .catch(() => setFound([]));
    }, 250);
    return () => clearTimeout(t);
  }, [query]);

  const upsert = (m: MemoryDto2) => setItems((xs) => (xs?.some((x) => x.id === m.id) ? xs.map((x) => (x.id === m.id ? m : x)) : [m, ...(xs ?? [])]));
  const fail = (e: unknown) => setError((e as Error).message);

  const save = async (m: MemoryDto2, patch: Partial<MemoryDto2>) => {
    try {
      upsert(
        await api<MemoryDto2>(`/api/memory/${m.id}`, {
          method: 'PATCH',
          body: { kind: patch.kind ?? m.kind, text: patch.text ?? m.text, pinned: patch.pinned ?? m.pinned, category: patch.category ?? m.category, importance: patch.importance ?? m.importance, expiresAt: patch.expiresAt === undefined ? m.expiresAt : patch.expiresAt },
        }),
      );
      setEditing(null);
      loadDupes();
    } catch (e) {
      fail(e);
    }
  };
  const remove = async (m: MemoryDto2) => {
    try {
      await api(`/api/memory/${m.id}`, { method: 'DELETE' });
      setItems((xs) => xs?.filter((x) => x.id !== m.id) ?? null);
      setConfirming(null);
      loadDupes();
    } catch (e) {
      fail(e);
    }
  };
  const create = async (replaceId?: string) => {
    try {
      const m = await api<MemoryDto2>('/api/memory', { method: 'POST', body: { kind: newKind, text: newText, source: 'user_said', ...(replaceId ? { replaceId } : {}) } });
      upsert(m);
      setNewText('');
      setCheck(null);
      setNote('');
      loadDupes();
    } catch (err) {
      fail(err);
    }
  };
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newText.trim()) return;
    setError('');
    try {
      const c = await api<MemoryCheckDto>('/api/memory/check', { method: 'POST', body: { kind: newKind, text: newText } });
      if (c.duplicate) {
        setNote(COPY.memory.alreadyHave);
        setCheck(null);
        return;
      }
      if (c.conflict) {
        setCheck(c);
        return;
      }
      await create();
    } catch (err) {
      fail(err);
    }
  };

  const now = Date.now();
  const live = (m: MemoryDto2) => !m.expiresAt || new Date(m.expiresAt).getTime() > now;
  const shown = useMemo(() => {
    const base = items?.filter((m) => (tab === 'all' || m.category === tab) && (!importance || m.importance === importance)) ?? [];
    if (!found) return base;
    const rank = new Map(found.map((id, i) => [id, i]));
    return base.filter((m) => rank.has(m.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  }, [items, tab, importance, found]);
  const count = (k: Tab) => items?.filter((m) => k === 'all' || m.category === k).length ?? 0;
  const expiring = items?.filter((m) => !m.pinned && m.expiresAt && new Date(m.expiresAt).getTime() - now < SOON_MS) ?? [];
  const byId = new Map((items ?? []).map((m) => [m.id, m]));

  return (
    <main className="page">
      <div className="page-inner">
        <PageHead title={COPY.memory.title} lead={COPY.memory.lead} />
        {error && (
          <p className="alert-line" role="alert">
            <span className="mono">!</span> {error}
          </p>
        )}
        <form onSubmit={add} className="add-row" noValidate>
          <div className="field field-kind">
            <label className="mono label" htmlFor="mk">
              {COPY.memory.kind}
            </label>
            <select id="mk" value={newKind} onChange={(e) => setNewKind(e.target.value as MemoryKind)}>
              {MEMORY_KINDS.map((k) => (
                <option key={k} value={k}>
                  {MEMORY_KIND_LABEL[k]}
                </option>
              ))}
            </select>
          </div>
          <div className="field field-grow">
            <label className="mono label" htmlFor="mt">
              {COPY.memory.text}
            </label>
            <input
              id="mt"
              value={newText}
              onChange={(e) => {
                setNewText(e.target.value);
                setCheck(null);
                setNote('');
              }}
              placeholder={COPY.memory.placeholder}
              maxLength={300}
              aria-describedby="mt-reason"
            />
          </div>
          <div className="field-action">
            <button className="btn btn-primary" type="submit" disabled={!newText.trim()}>
              {COPY.memory.add}
            </button>
            <p id="mt-reason" className="reason mono">
              {newText.trim() ? '' : COPY.memory.needText}
            </p>
          </div>
        </form>
        {note && (
          <p className="mono note" role="status">
            {note}
          </p>
        )}
        {check?.conflict && (
          <div className="card" role="group" aria-label={COPY.memoryCard.label}>
            <p>{COPY.memory.conflictAsk(check.conflict.text)}</p>
            <div className="actions">
              <button className="btn btn-primary" type="button" onClick={() => void create(check.conflict!.id)}>
                {COPY.memory.replaceOld}
              </button>
              <button className="btn" type="button" onClick={() => void create()}>
                {COPY.memory.keepBoth}
              </button>
            </div>
          </div>
        )}

        {expiring.length > 0 && (
          <section className="section" aria-label={COPY.memory.expiringLead}>
            <h2 className="section-title mono">
              {COPY.memory.expiringTitle} <span>{expiring.length}</span>
            </h2>
            <p className="note">{COPY.memory.expiringLead}</p>
            <ul className="lines">
              {expiring.map((m) => (
                <li key={m.id} className="line line-flat">
                  <div className="line-main">
                    <span>{m.text}</span>
                    <span className="line-meta mono">{live(m) ? COPY.memory.expiring(fmtDay(m.expiresAt!)) : COPY.memory.expired}</span>
                  </div>
                  <div className="line-actions">
                    <button className="btn btn-sm" type="button" onClick={() => void save(m, { pinned: true })}>
                      {COPY.memory.pin}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {dupes.length > 0 && (
          <section className="section" aria-label={COPY.memory.duplicateLead}>
            <h2 className="section-title mono">
              {COPY.memory.duplicateTitle} <span>{dupes.length}</span>
            </h2>
            <p className="note">{COPY.memory.duplicateLead}</p>
            <ul className="lines">
              {dupes.flatMap((g) =>
                g
                  .map((id) => byId.get(id))
                  .filter((m): m is MemoryDto2 => !!m)
                  .map((m, i) => (
                    <li key={m.id} className="line line-flat" data-group-start={i === 0}>
                      <div className="line-main">
                        <span>{m.text}</span>
                        <span className="line-meta mono">{MEMORY_CATEGORY_LABEL[m.category]}</span>
                      </div>
                      <div className="line-actions">
                        <button className="btn btn-sm" type="button" onClick={() => void remove(m)}>
                          {COPY.memory.remove}
                        </button>
                      </div>
                    </li>
                  )),
              )}
            </ul>
          </section>
        )}

        <div className="filter-row">
          <div className="field field-grow">
            <label className="mono label" htmlFor="mq">
              {COPY.memory.search}
            </label>
            <input id="mq" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={COPY.memory.searchPlaceholder} maxLength={100} />
          </div>
          <div className="field field-kind">
            <label className="mono label" htmlFor="mi">
              {COPY.memory.importance}
            </label>
            <select id="mi" value={importance} onChange={(e) => setImportance(e.target.value as '' | MemoryImportance)}>
              <option value="">{COPY.memory.allImportance}</option>
              {MEMORY_IMPORTANCE.map((k) => (
                <option key={k} value={k}>
                  {MEMORY_IMPORTANCE_LABEL[k]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="tabs mono" role="tablist" aria-label={COPY.memory.category}>
          {(['all', ...MEMORY_CATEGORIES] as Tab[]).map((k) => (
            <button key={k} role="tab" type="button" aria-selected={tab === k} onClick={() => setTab(k)}>
              {k === 'all' ? COPY.memory.all : MEMORY_CATEGORY_LABEL[k]} <span>{count(k)}</span>
            </button>
          ))}
        </div>

        <ul className="lines" role="tabpanel">
          {items && shown.length === 0 && <li className="empty">{items.length === 0 ? COPY.memory.empty : COPY.memory.emptyKind}</li>}
          {shown.map((m) => (
            <li key={m.id} className="line line-flat" data-confirm={confirming === m.id} data-expired={!live(m)}>
              <div className="line-main">
                {editing === m.id ? (
                  <input className="line-input" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label={COPY.memory.edit} autoFocus />
                ) : (
                  <span>{m.text}</span>
                )}
                <span className="line-meta mono">
                  {MEMORY_CATEGORY_LABEL[m.category]} · {MEMORY_IMPORTANCE_LABEL[m.importance]} · {m.source === 'user_said' ? COPY.memory.said : COPY.memory.confirmed}
                  {m.pinned ? ` · ${COPY.memory.pinned}` : ''}
                  {m.expiresAt ? ` · ${live(m) ? COPY.memory.expiring(fmtDay(m.expiresAt)) : COPY.memory.expired}` : ''}
                  {m.useCount ? ` · ${COPY.memory.used(m.useCount)}` : ''}
                </span>
              </div>
              {confirming === m.id ? (
                <div className="line-actions confirm" role="group" aria-label={COPY.memory.confirm}>
                  <span className="mono">{COPY.memory.confirm}</span>
                  <button className="btn btn-primary" type="button" onClick={() => void remove(m)}>
                    {COPY.memory.confirmYes}
                  </button>
                  <button className="btn" type="button" onClick={() => setConfirming(null)}>
                    {COPY.memory.confirmNo}
                  </button>
                </div>
              ) : (
                <div className="line-actions">
                  <label className="sr-only" htmlFor={`imp-${m.id}`}>
                    {COPY.memory.importance}
                  </label>
                  <select id={`imp-${m.id}`} className="select-sm" value={m.importance} onChange={(e) => void save(m, { importance: e.target.value as MemoryImportance })}>
                    {MEMORY_IMPORTANCE.map((k) => (
                      <option key={k} value={k}>
                        {MEMORY_IMPORTANCE_LABEL[k]}
                      </option>
                    ))}
                  </select>
                  <button className="btn btn-sm" type="button" aria-pressed={m.pinned} onClick={() => void save(m, { pinned: !m.pinned })}>
                    {m.pinned ? COPY.memory.unpin : COPY.memory.pin}
                  </button>
                  {editing === m.id ? (
                    <button className="btn btn-sm" type="button" onClick={() => void save(m, { text: draft })}>
                      {COPY.memory.save}
                    </button>
                  ) : (
                    <button
                      className="btn btn-sm"
                      type="button"
                      onClick={() => {
                        setEditing(m.id);
                        setDraft(m.text);
                      }}
                    >
                      {COPY.memory.edit}
                    </button>
                  )}
                  <button className="btn btn-sm" type="button" onClick={() => setConfirming(m.id)}>
                    {COPY.memory.remove}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>
    </main>
  );
}
