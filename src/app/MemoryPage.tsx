// 기억: 종류별 탭(전체·취향·사람·계획·사실). 각 항목 오른쪽에 [고정] [수정] [삭제], 삭제는 같은 줄에서 한 번 더 확인한다.
import { useEffect, useState } from 'react';
import { MEMORY_KINDS, MEMORY_KIND_LABEL, type MemoryDto, type MemoryKind } from '@shared/types';
import { COPY } from '@/copy';
import { api } from '@/lib/api';
import { PageHead } from './PageHead';

type Tab = 'all' | MemoryKind;

export function MemoryPage() {
  const [items, setItems] = useState<MemoryDto[] | null>(null);
  const [tab, setTab] = useState<Tab>('all');
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [newText, setNewText] = useState('');
  const [newKind, setNewKind] = useState<MemoryKind>('preference');
  const [error, setError] = useState('');

  useEffect(() => {
    api<MemoryDto[]>('/api/memory')
      .then(setItems)
      .catch((e) => setError((e as Error).message));
  }, []);

  const upsert = (m: MemoryDto) => setItems((xs) => (xs?.some((x) => x.id === m.id) ? xs.map((x) => (x.id === m.id ? m : x)) : [m, ...(xs ?? [])]));
  const fail = (e: unknown) => setError((e as Error).message);

  const save = async (m: MemoryDto, patch: Partial<MemoryDto>) => {
    try {
      upsert(await api<MemoryDto>(`/api/memory/${m.id}`, { method: 'PATCH', body: { kind: patch.kind ?? m.kind, text: patch.text ?? m.text, pinned: patch.pinned ?? m.pinned } }));
      setEditing(null);
    } catch (e) {
      fail(e);
    }
  };
  const remove = async (m: MemoryDto) => {
    try {
      await api(`/api/memory/${m.id}`, { method: 'DELETE' });
      setItems((xs) => xs?.filter((x) => x.id !== m.id) ?? null);
      setConfirming(null);
    } catch (e) {
      fail(e);
    }
  };
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newText.trim()) return;
    try {
      upsert(await api<MemoryDto>('/api/memory', { method: 'POST', body: { kind: newKind, text: newText, source: 'user_said' } }));
      setNewText('');
    } catch (err) {
      fail(err);
    }
  };

  const shown = items?.filter((m) => tab === 'all' || m.kind === tab) ?? [];
  const count = (k: Tab) => items?.filter((m) => k === 'all' || m.kind === k).length ?? 0;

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
            <input id="mt" value={newText} onChange={(e) => setNewText(e.target.value)} placeholder={COPY.memory.placeholder} maxLength={300} aria-describedby="mt-reason" />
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

        <div className="tabs mono" role="tablist" aria-label={COPY.memory.kind}>
          {(['all', ...MEMORY_KINDS] as Tab[]).map((k) => (
            <button key={k} role="tab" type="button" aria-selected={tab === k} onClick={() => setTab(k)}>
              {k === 'all' ? COPY.memory.all : MEMORY_KIND_LABEL[k]} <span>{count(k)}</span>
            </button>
          ))}
        </div>

        <ul className="lines" role="tabpanel">
          {items && shown.length === 0 && <li className="empty">{items.length === 0 ? COPY.memory.empty : COPY.memory.emptyKind}</li>}
          {shown.map((m) => (
            <li key={m.id} className="line line-flat" data-confirm={confirming === m.id}>
              <div className="line-main">
                {editing === m.id ? (
                  <input className="line-input" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label={COPY.memory.edit} autoFocus />
                ) : (
                  <span>{m.text}</span>
                )}
                <span className="line-meta mono">
                  {MEMORY_KIND_LABEL[m.kind]} · {m.source === 'user_said' ? COPY.memory.said : COPY.memory.confirmed}
                  {m.pinned ? ` · ${COPY.memory.pinned}` : ''}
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
