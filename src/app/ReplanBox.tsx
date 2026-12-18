// R50-02 오늘 화면의 "시간 찾기": 범위·시간을 말하면 후보 최대 3개, 고르면 승인 카드만 만든다(쓰기는 작업함 승인 후).
import { useState } from 'react';
import type { ReplanCandidate, ReplanProposalDto } from '@shared/replan';
import { COPY } from '@/copy';
import { api } from '@/lib/api';

const T = COPY.replan;
const t = (iso: string) => new Date(new Date(iso).getTime() + 9 * 3_600_000).toISOString().slice(5, 16).replace('-', '/').replace('T', ' ');
const parts = (c: ReplanCandidate) => c.parts.map((p) => `${t(p.start)}~${t(p.end).slice(-5)}`).join(' + ');

export function ReplanBox() {
  const [text, setText] = useState('');
  const [p, setP] = useState<ReplanProposalDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setError('');
    setMsg('');
    try {
      setP(await api<ReplanProposalDto>('/api/replan/propose', { method: 'POST', body: { text: text.trim() } }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const apply = async (body: { no?: number; option?: 'extend' | 'split' | 'otherDay' }) => {
    if (!p) return;
    setError('');
    try {
      await api(`/api/replan/${p.id}/apply`, { method: 'POST', body });
      setMsg(T.carded);
    } catch (err) {
      // 근거 일정이 바뀌었으면 이유와 새 후보 문장이 온다 → 다시 계산한 제안을 불러온다
      setError((err as Error).message);
      setP(await api<ReplanProposalDto>(`/api/replan/${p.id}`).catch(() => p));
    }
  };
  const opt = (k: 'extend' | 'split' | 'otherDay', c: ReplanCandidate | null) =>
    c && (
      <li key={k} className="line line-flat">
        <div className="line-main">
          <span>{T.option[k]}</span>
          <span className="line-meta mono">{parts(c)}</span>
          <span className="note">{c.note}</span>
        </div>
        <div className="line-actions">
          <button type="button" className="btn btn-text btn-sm" onClick={() => void apply({ option: k })}>
            {k === 'extend' ? T.agreeExtend : T.makeCard}
          </button>
        </div>
      </li>
    );
  return (
    <section className="section" aria-labelledby="h-replan">
      <h2 id="h-replan" className="mono label">
        {T.title}
      </h2>
      <form onSubmit={submit} className="search-row" noValidate>
        <div className="field">
          <label className="sr-only" htmlFor="rp">
            {T.title}
          </label>
          <input id="rp" value={text} onChange={(e) => setText(e.target.value)} placeholder={T.placeholder} maxLength={300} />
        </div>
        <button className="btn btn-primary" type="submit" disabled={busy || !text.trim()}>
          {busy ? T.finding : T.find}
        </button>
      </form>
      {error && (
        <p className="alert-line pre" role="alert">
          <span className="mono">!</span> {error}
        </p>
      )}
      {msg && (
        <p className="note mono" role="status">
          {msg}
        </p>
      )}
      {p && (
        <>
          <p className="note mono">{T.summary(p.request.title, p.request.durationMin, t(p.request.windowStart), t(p.request.windowEnd).slice(-5), p.request.bufferBeforeMin, p.request.bufferAfterMin)}</p>
          <ul className="lines">
            {p.candidates.map((c) => (
              <li key={c.no} className="line line-flat">
                <div className="line-main">
                  <span>{T.candidate(c.no)}</span>
                  <span className="line-meta mono">{parts(c)}</span>
                  {c.violations.length > 0 && <span className="note">{c.violations.join(', ')}</span>}
                </div>
                <div className="line-actions">
                  <button type="button" className="btn btn-text btn-sm" onClick={() => void apply({ no: c.no })}>
                    {T.makeCard}
                  </button>
                </div>
              </li>
            ))}
            {p.shortfall && (
              <>
                <li className="empty">{p.shortfall.reason}</li>
                {opt('extend', p.shortfall.extend)}
                {opt('split', p.shortfall.split)}
                {opt('otherDay', p.shortfall.otherDay)}
              </>
            )}
          </ul>
        </>
      )}
    </section>
  );
}
