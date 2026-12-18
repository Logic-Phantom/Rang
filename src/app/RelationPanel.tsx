// R60-03 관계 보기: 저장된 연결과 근거, 원본으로 이동, 잘못된 연결 끊기·되돌리기, 직접 잇기(근거 필수).
import { useEffect, useState } from 'react';
import { NODE_LABEL, NODE_TYPES, REL_LABEL, type NodeType, type RelEdgeDto, type RelGraphDto, type RelNodeDto } from '@shared/relations';
import { COPY } from '@/copy';
import { api } from '@/lib/api';
import { linkHandler } from '@/lib/router';

const T = COPY.relations;
type Ref = { type: NodeType; id: string };
const keyOf = (r: Ref) => `${r.type}:${r.id}`;
const edgeKey = (e: RelEdgeDto) => `${e.relType}|${keyOf(e.a)}|${keyOf(e.b)}`;
const edgeBody = (e: RelEdgeDto) => ({ relType: e.relType, a: e.a, b: e.b });

export function RelationPanel({ type, id, onClose, onChanged }: Ref & { onClose: () => void; onChanged?: () => void }) {
  const [root, setRoot] = useState<Ref>({ type, id });
  const [g, setG] = useState<RelGraphDto | null>(null);
  const [err, setErr] = useState('');
  const [ask, setAsk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [add, setAdd] = useState<{ type: NodeType; id: string; evidence: string; until: string } | null>(null);
  const [options, setOptions] = useState<{ id: string; title: string }[] | null>(null);
  useEffect(() => {
    let live = true;
    api<RelGraphDto>(`/api/relations?type=${root.type}&id=${encodeURIComponent(root.id)}`)
      .then((x) => live && (setG(x), setErr('')))
      .catch((e) => live && setErr((e as Error).message));
    return () => {
      live = false;
    };
  }, [root.type, root.id]);
  const addType = add?.type;
  useEffect(() => {
    if (!addType) return;
    let live = true;
    api<{ id: string; title: string }[]>(`/api/relations/candidates?type=${addType}`)
      .then((x) => live && setOptions(x))
      .catch((e) => live && setErr((e as Error).message));
    return () => {
      live = false;
    };
  }, [addType]);
  const send = async (path: string, body: object) => {
    setBusy(true);
    try {
      setG(await api<RelGraphDto>(path, { method: 'POST', body }));
      setErr('');
      setAsk(null);
      onChanged?.();
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const nodes = new Map<string, RelNodeDto>(g ? [g.root, ...g.nodes].map((n) => [keyOf(n), n]) : []);
  const uid = `rel-${type}-${id}`;
  const choices = options?.filter((o) => !(add?.type === root.type && o.id === root.id)) ?? null;

  return (
    <div className="card-lite rel-panel" role="group" aria-label={T.title}>
      <div className="rel-head">
        <p className="mono label">
          {T.title}
          {g && ` · ${NODE_LABEL[g.root.type]} ${g.root.title}`}
        </p>
        <div className="line-actions">
          {keyOf(root) !== keyOf({ type, id }) && (
            <button type="button" className="btn btn-sm" onClick={() => setRoot({ type, id })}>
              {T.back}
            </button>
          )}
          <button type="button" className="btn btn-sm" onClick={onClose}>
            {T.close}
          </button>
        </div>
      </div>
      {err && (
        <p className="note" role="alert">
          {err}
        </p>
      )}
      {!g && !err && <p className="mono note">{T.loading}</p>}
      {g && g.edges.length === 0 && <p className="note">{T.empty}</p>}
      {g && g.edges.length > 0 && (
        <ul className="lines">
          {g.edges.map((e) => {
            const a = nodes.get(keyOf(e.a));
            const b = nodes.get(keyOf(e.b));
            if (!a || !b) return null;
            const ends = [a, b].filter((n) => keyOf(n) !== keyOf(g.root));
            const k = edgeKey(e);
            return (
              <li key={k} className="line line-flat">
                <div className="line-main">
                  <span>
                    {ends.map((n, i) => (
                      <span key={keyOf(n)}>
                        {i > 0 && ' ↔ '}
                        {NODE_LABEL[n.type]}{' '}
                        <a className="line-link" href={n.href} onClick={linkHandler}>
                          {n.title}
                        </a>
                      </span>
                    ))}
                  </span>
                  <span className="line-meta">
                    {REL_LABEL[e.relType]} · {T.basis}: {e.evidence}
                    {e.validUntil ? ` · ${T.until(new Date(new Date(e.validUntil).getTime() + 9 * 3_600_000).toISOString().slice(0, 10))}` : ''}
                  </span>
                </div>
                {ask === k ? (
                  <div className="line-actions confirm" role="group" aria-label={T.cutConfirm}>
                    <span className="mono">{T.cutConfirm}</span>
                    <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void send('/api/relations/cut', { edge: edgeBody(e), root })}>
                      {T.cut}
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => setAsk(null)}>
                      {T.cancel}
                    </button>
                  </div>
                ) : (
                  <div className="line-actions">
                    {ends.length === 1 && (
                      <button type="button" className="btn btn-sm" aria-label={T.centerOf(ends[0]!.title)} onClick={() => setRoot({ type: ends[0]!.type, id: ends[0]!.id })}>
                        {T.center}
                      </button>
                    )}
                    <button type="button" className="btn btn-sm" onClick={() => setAsk(k)}>
                      {T.cut}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {g?.truncated && <p className="note">{T.truncated}</p>}
      {!!g?.hidden && <p className="note">{T.hidden(g.hidden)}</p>}
      {g && g.cut.length > 0 && (
        <>
          <p className="mono label">{T.cutList}</p>
          <ul className="lines">
            {g.cut.map((e) => (
              <li key={edgeKey(e)} className="line line-flat">
                <span className="line-main">{e.title}</span>
                <div className="line-actions">
                  <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void send('/api/relations/restore', { edge: edgeBody(e), root })}>
                    {T.restore}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {g && !add && (
        <button type="button" className="btn btn-sm" onClick={() => setAdd({ type: 'task', id: '', evidence: '', until: '' })}>
          {T.add}
        </button>
      )}
      {add && (
        <form
          onSubmit={(ev) => {
            ev.preventDefault();
            void send('/api/relations', { a: root, b: { type: add.type, id: add.id }, evidence: add.evidence, validUntil: add.until || null }).then((ok) => ok && setAdd(null));
          }}
        >
          <div className="field">
            <label htmlFor={`${uid}-t`}>{T.kind}</label>
            <select
              id={`${uid}-t`}
              value={add.type}
              onChange={(e) => {
                setOptions(null);
                setAdd({ ...add, type: e.target.value as NodeType, id: '' });
              }}
            >
              {NODE_TYPES.map((t) => (
                <option key={t} value={t}>
                  {NODE_LABEL[t]}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${uid}-n`}>{T.target}</label>
            <select id={`${uid}-n`} value={add.id} disabled={!choices?.length} onChange={(e) => setAdd({ ...add, id: e.target.value })}>
              <option value="">{choices ? (choices.length ? T.pick : T.noTarget) : T.loading}</option>
              {choices?.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.title}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${uid}-e`}>{T.evidence}</label>
            <input id={`${uid}-e`} value={add.evidence} maxLength={200} onChange={(e) => setAdd({ ...add, evidence: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor={`${uid}-u`}>{T.validUntil}</label>
            <input id={`${uid}-u`} type="date" value={add.until} onChange={(e) => setAdd({ ...add, until: e.target.value })} />
          </div>
          <div className="actions">
            <button type="submit" className="btn btn-primary" disabled={busy || !add.id || add.evidence.trim().length < 2}>
              {T.link}
            </button>
            <button type="button" className="btn" onClick={() => setAdd(null)}>
              {T.cancel}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
