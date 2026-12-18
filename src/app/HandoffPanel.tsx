// R60-03 개발 인수인계: 미리보기·복사·다운로드만 한다. 보내는 버튼은 없다.
import { useEffect, useRef, useState } from 'react';
import { HANDOFF_NOTE_LABEL, HANDOFF_NOTES, type HandoffDto, type HandoffNoteKind } from '@shared/relations';
import { COPY } from '@/copy';
import { api } from '@/lib/api';
import { saveFile } from '@/lib/save';

const T = COPY.devHandoff;

export function HandoffPanel({ projectId, onClose, onChanged }: { projectId: string; onClose: () => void; onChanged: () => void }) {
  const [h, setH] = useState<HandoffDto | null>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [kind, setKind] = useState<HandoffNoteKind>('change');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const pre = useRef<HTMLPreElement>(null);
  useEffect(() => {
    api<HandoffDto>(`/api/projects/${projectId}/handoff`)
      .then(setH)
      .catch((e) => setErr((e as Error).message));
  }, [projectId]);
  const run = async (f: () => Promise<HandoffDto>) => {
    setBusy(true);
    try {
      setH(await f());
      setErr('');
      setMsg('');
      onChanged();
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(h!.markdown);
      setMsg(T.copied);
    } catch {
      // 권한이 없으면 글을 선택해 두고 직접 복사하게 한다
      const r = document.createRange();
      r.selectNodeContents(pre.current!);
      const s = getSelection();
      s?.removeAllRanges();
      s?.addRange(r);
      setMsg(T.copyFail);
    }
  };
  const id = (k: string) => `ho-${projectId}-${k}`;
  return (
    <div className="card-lite rel-panel" role="group" aria-label={T.title}>
      <div className="rel-head">
        <p className="mono label">{T.title}</p>
        <button type="button" className="btn btn-sm" onClick={onClose}>
          {T.close}
        </button>
      </div>
      <p className="note">{T.lead}</p>
      {err && (
        <p className="note" role="alert">
          {err}
        </p>
      )}
      {!h && !err && <p className="mono note">{T.loading}</p>}
      {h && (
        <>
          {h.unknown.length > 0 && <p className="note">{T.unknown(h.unknown.join(', '))}</p>}
          {h.redacted > 0 && <p className="note">{T.redacted(h.redacted)}</p>}
          <pre ref={pre} className="handoff-md" tabIndex={0} aria-label={T.preview}>
            {h.markdown}
          </pre>
          <div className="actions">
            <button type="button" className="btn btn-primary" onClick={() => void copy()}>
              {T.copy}
            </button>
            <button type="button" className="btn" onClick={() => saveFile(`handoff-${h.name.replace(/[\\/:*?"<>|\s]+/g, '-')}-${h.checkedAt.slice(0, 10)}.md`, h.markdown, 'text/markdown')}>
              {T.download}
            </button>
          </div>
          <p className="mono note" role="status">
            {msg}
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => api<HandoffDto>(`/api/projects/${projectId}/handoff/notes`, { method: 'POST', body: { kind, text } })).then((ok) => ok && setText(''));
            }}
          >
            <div className="field">
              <label htmlFor={id('k')}>{T.noteKind}</label>
              <select id={id('k')} value={kind} onChange={(e) => setKind(e.target.value as HandoffNoteKind)}>
                {HANDOFF_NOTES.map((k) => (
                  <option key={k} value={k}>
                    {HANDOFF_NOTE_LABEL[k]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor={id('t')}>{T.noteText}</label>
              <textarea id={id('t')} rows={2} maxLength={300} value={text} onChange={(e) => setText(e.target.value)} />
            </div>
            <button type="submit" className="btn" disabled={busy || !text.trim()}>
              {T.noteAdd}
            </button>
          </form>
          {h.notes.length > 0 && (
            <ul className="lines" aria-label={T.notes}>
              {h.notes.map((n) => (
                <li key={n.id} className="line line-flat">
                  <span className="line-main">
                    {n.text}
                    <span className="line-meta mono">{HANDOFF_NOTE_LABEL[n.kind]}</span>
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    aria-label={T.noteRemove(n.text)}
                    onClick={() => void run(() => api(`/api/projects/${projectId}/events/${n.id}`, { method: 'DELETE' }).then(() => api<HandoffDto>(`/api/projects/${projectId}/handoff`)))}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
