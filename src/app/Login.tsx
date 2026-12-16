// 로그인: PC는 [제목 1~5열] [두상 가운데] [폼 9~12열]을 세로 중앙선에 맞춘다. 휴대폰은 두상 → 제목 → 폼 순서로 흐른다.
import { useEffect, useState } from 'react';
import { COPY } from '@/copy';
import { face, useFaceState } from '@/face/controller';
import { api } from '@/lib/api';
import { navigate } from '@/lib/router';
import { FaceStage } from './FaceStage';
import { refreshSession } from './session';

export function Login({ demo }: { demo: boolean }) {
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { state } = useFaceState();
  const keyboard = useKeyboardOpen();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) return;
    setBusy(true);
    setError('');
    face.set('thinking');
    try {
      await api('/api/auth/login', { method: 'POST', body: { password, remember } });
      await refreshSession();
      face.set('idle');
      navigate('/', true);
    } catch (err) {
      setError((err as Error).message);
      face.set('alert');
      setTimeout(() => face.set('idle'), 1800);
    } finally {
      setBusy(false);
    }
  };

  const reason = busy ? COPY.login.checking : !password ? COPY.login.needPassword : '';

  return (
    <main className="login" data-keyboard={keyboard}>
      <header className="login-top mono">
        <span className="wordmark">{COPY.brand.word}</span>
        <span className="state" data-state={state}>
          {COPY.standby} <span className="dot" aria-hidden="true" />
        </span>
      </header>
      <FaceStage className="login-face" look="pixel" frame={[0, 0.02, 0.86]} />
      <h1 className="login-title rise" style={{ '--i': 0 } as React.CSSProperties}>
        <span className="t-name">{COPY.brand.name}</span>
        <span className="t-tag">{COPY.brand.tagline}</span>
      </h1>
      <form className="login-form rise" style={{ '--i': 1 } as React.CSSProperties} onSubmit={submit} aria-label={COPY.login.form} noValidate>
        <div className="field">
          <label className="mono label" htmlFor="pw">
            {COPY.login.password}
          </label>
          <input id="pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} aria-describedby="pw-reason" />
        </div>
        <label className="check">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          <span className="box" aria-hidden="true" />
          {COPY.login.remember}
        </label>
        {demo && <p className="mono note">{COPY.login.demo}</p>}
        {error && (
          <p className="alert-line" role="alert">
            <span className="mono">!</span> {error}
          </p>
        )}
        <button className="btn btn-primary" type="submit" disabled={!!reason}>
          {COPY.login.submit}
        </button>
        <p id="pw-reason" className="reason mono" aria-live="polite">
          {reason}
        </p>
      </form>
      <footer className="login-foot mono">
        <span>{COPY.brand.version}</span>
        <span>{COPY.brand.credit}</span>
      </footer>
    </main>
  );
}

/** 휴대폰에서 키보드가 올라왔는지(visualViewport 높이가 크게 줄었는지) */
function useKeyboardOpen() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const on = () => setOpen(window.innerHeight - vv.height > 140);
    vv.addEventListener('resize', on);
    return () => vv.removeEventListener('resize', on);
  }, []);
  return open;
}
