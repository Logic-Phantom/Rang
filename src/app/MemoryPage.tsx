import { useEffect, useState } from 'react';
import { MEMORY_KINDS, MEMORY_KIND_LABEL, type MemoryDto, type MemoryKind } from '@shared/types';
import { api } from '@/lib/api';

export function MemoryPage() {
  const [items, setItems] = useState<MemoryDto[] | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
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

  const save = async (m: MemoryDto, patch: Partial<MemoryDto>) => {
    upsert(await api<MemoryDto>(`/api/memory/${m.id}`, { method: 'PATCH', body: { kind: patch.kind ?? m.kind, text: patch.text ?? m.text, pinned: patch.pinned ?? m.pinned } }));
    setEditing(null);
  };
  const remove = async (m: MemoryDto) => {
    if (!confirm(`“${m.text}”을(를) 완전히 지울까요? 되돌릴 수 없습니다.`)) return;
    await api(`/api/memory/${m.id}`, { method: 'DELETE' });
    setItems((xs) => xs?.filter((x) => x.id !== m.id) ?? null);
  };
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    upsert(await api<MemoryDto>('/api/memory', { method: 'POST', body: { kind: newKind, text: newText, source: 'user_said' } }));
    setNewText('');
  };

  return (
    <main className="page">
      <div className="page-inner">
        <h1>기억</h1>
        <p className="mono">내가 말했거나 확인한 것만 남습니다. 랭의 추측·감정 판단·계좌번호·비밀번호는 저장하지 않습니다. 지우면 즉시 완전 삭제됩니다.</p>
        {error && <p className="error">{error}</p>}
        <form onSubmit={add} className="composer" style={{ margin: '20px 0' }}>
          <label className="sr-only" htmlFor="mk">
            종류
          </label>
          <select id="mk" className="mic" style={{ width: 'auto', padding: '0 8px' }} value={newKind} onChange={(e) => setNewKind(e.target.value as MemoryKind)}>
            {MEMORY_KINDS.map((k) => (
              <option key={k} value={k}>
                {MEMORY_KIND_LABEL[k]}
              </option>
            ))}
          </select>
          <label className="sr-only" htmlFor="mt">
            기억할 내용
          </label>
          <input id="mt" value={newText} onChange={(e) => setNewText(e.target.value)} placeholder="예: 커피는 디카페인" maxLength={300} />
          <button className="btn btn-solid" type="submit" disabled={!newText.trim()}>
            기억
          </button>
        </form>
        <div className="rows">
          {items?.length === 0 && <p className="mono">아직 기억한 것이 없습니다.</p>}
          {items?.map((m) => (
            <article key={m.id} className="row">
              <div className="mono">
                {MEMORY_KIND_LABEL[m.kind]}
                {m.pinned ? ' · 고정' : ''}
              </div>
              <div>
                {editing === m.id ? (
                  <input className="card-input" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="기억 수정" />
                ) : (
                  <div className="title">{m.text}</div>
                )}
                <div className="mono">{m.source === 'user_said' ? '내가 말함' : '내가 확인함'}</div>
              </div>
              <div className="actions" style={{ display: 'flex', gap: 6 }}>
                {editing === m.id ? (
                  <button className="btn" type="button" onClick={() => void save(m, { text: draft })}>
                    저장
                  </button>
                ) : (
                  <button
                    className="btn"
                    type="button"
                    onClick={() => {
                      setEditing(m.id);
                      setDraft(m.text);
                    }}
                  >
                    수정
                  </button>
                )}
                <button className="btn" type="button" aria-pressed={m.pinned} onClick={() => void save(m, { pinned: !m.pinned })}>
                  {m.pinned ? '고정 해제' : '고정'}
                </button>
                <button className="btn" type="button" onClick={() => void remove(m)}>
                  삭제
                </button>
              </div>
            </article>
          ))}
        </div>
      </div>
    </main>
  );
}
