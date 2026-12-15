import { useState } from 'react';
import { face } from '@/face/controller';
import { api } from '@/lib/api';
import { navigate } from '@/lib/router';
import { FaceStage } from './FaceStage';
import { refreshSession } from './session';

export function Login({ demo }: { demo: boolean }) {
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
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

  return (
    <main className="login">
      <FaceStage back="랭" front="입니다" corners={false} frame={[0.05, -0.02, 0.8]} />
      <form onSubmit={submit} aria-label="로그인">
        <div className="field">
          <label className="mono" htmlFor="pw">
            비밀번호
          </label>
          <input id="pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </div>
        <label className="check">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />이 기기에서 로그인 유지(90일)
        </label>
        {demo && <p className="mono">데모 모드: 로컬에서는 비밀번호 demo</p>}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="btn btn-solid" type="submit" disabled={busy || !password}>
          들어가기
        </button>
      </form>
    </main>
  );
}
