// 작업함에서 바로 맡기기(D-66): 주소나 메모를 적고 "빠른 요약(클라우드)"과 "원문 정독(PC)" 중 하나를 고른다.
// 못 쓰는 방식은 이유를 적고 버튼을 막는다. 고른 방식을 다른 쪽으로 몰래 바꾸지 않는다.
import { useEffect, useState } from 'react';
import type { CaptureMode, ClaudeJobDto, ClaudeRunnerStatusDto } from '@shared/types';
import { COPY } from '@/copy';
import { api } from '@/lib/api';
import { Segmented } from './controls';

const T = COPY.tasks.capture;
const MODE_KEY = 'rang.capture_mode';

function savedMode(): CaptureMode {
  try {
    return localStorage.getItem(MODE_KEY) === 'deep' ? 'deep' : 'quick';
  } catch {
    return 'quick';
  }
}

export function ClaudeCapture({ onAdded }: { onAdded: (job: ClaudeJobDto) => void }) {
  const [text, setText] = useState('');
  const [how, setHow] = useState<CaptureMode>(savedMode);
  const [st, setSt] = useState<ClaudeRunnerStatusDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const loadStatus = () =>
    api<ClaudeRunnerStatusDto>('/api/claude/status')
      .then(setSt)
      .catch(() => setError(T.statusFailed));
  useEffect(() => void loadStatus(), []);

  const pick = (v: CaptureMode) => {
    setHow(v);
    setError('');
    setNote('');
    try {
      localStorage.setItem(MODE_KEY, v);
    } catch {
      /* 저장소를 못 쓰면 이번만 */
    }
  };
  const blocked = !st ? null : how === 'quick' ? (!st.cloud.enabled ? T.quickOff : st.cloud.left < 1 ? T.quickUsed(st.cloud.limit) : null) : !st.enabled ? T.deepOff : null;
  const state = !st || blocked ? null : how === 'quick' ? T.quickLeft(st.cloud.left, st.cloud.limit) : st.online ? T.deepOnline : T.deepWait;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || blocked || text.trim().length < 2) return;
    setBusy(true);
    setError('');
    setNote('');
    try {
      const job = await api<ClaudeJobDto>('/api/claude/jobs', { method: 'POST', body: { prompt: text.trim(), how } });
      onAdded(job);
      if (job.status === 'failed') setError(job.error ?? T.failed);
      else {
        setText('');
        setNote(how === 'quick' ? T.addedQuick : T.addedDeep);
      }
      void loadStatus();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="section" aria-label={T.title}>
      <h2 className="section-title">{T.title}</h2>
      <form className="capture-form" onSubmit={submit}>
        <div className="field">
          <label htmlFor="cap-text">{T.label}</label>
          <textarea id="cap-text" rows={3} maxLength={1500} value={text} placeholder={T.placeholder} onChange={(e) => setText(e.target.value)} />
        </div>
        <Segmented name="cap-how" label={T.howLabel} value={how} options={[['quick', T.quick], ['deep', T.deep]]} onChange={pick} />
        <p className="note">{how === 'quick' ? T.quickLead : T.deepLead}</p>
        {blocked && <p className="note">{blocked}</p>}
        {state && <p className="mono note">{state}</p>}
        {error && (
          <p className="alert-line" role="alert">
            <span className="mono">!</span> {error}
          </p>
        )}
        {note && (
          <p className="mono note" role="status">
            {note}
          </p>
        )}
        <div className="actions">
          <button className="btn btn-primary" type="submit" disabled={busy || !st || !!blocked || text.trim().length < 2}>
            {busy ? T.sending : T.submit}
          </button>
        </div>
      </form>
    </section>
  );
}
