// 로그인: PC는 [제목 1~5열] [두상 가운데] [폼 9~12열]을 세로 중앙선에 맞춘다. 휴대폰은 두상 → 제목 → 폼 순서로 흐른다.
// QR로 로그인: 두상 탭(또는 폼 아래 "QR로 로그인") → 얼굴이 QR 로 바뀜 → 로그인된 휴대폰이 스캔해 승인 → 2초 폴링으로 이 기기가 세션을 받는다.
import { useEffect, useState } from 'react';
import { COPY } from '@/copy';
import { face, useFaceQr, useFaceState } from '@/face/controller';
import { ApiError, api, setCsrf } from '@/lib/api';
import { navigate } from '@/lib/router';
import { FaceStage } from './FaceStage';
import { fmtLeft, safeNext, usePoll, useSecondsLeft } from './pairing';
import { refreshSession } from './session';

interface PairStart {
  id: string;
  pollSecret: string;
  url: string;
  expiresAt: string;
  ttlSeconds: number;
}
const QR_OWNER = 'login';

export function Login({ demo }: { demo: boolean }) {
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { state } = useFaceState();
  const keyboard = useKeyboardOpen();
  const wide = useWide();
  const next = safeNext(new URLSearchParams(location.search).get('next')) ?? '/';

  // ---- QR로 로그인 ----
  const [pair, setPair] = useState<PairStart | null>(null);
  const [pairNote, setPairNote] = useState('');
  const qr = useFaceQr();
  const left = useSecondsLeft(pair?.expiresAt ?? null);
  const startQr = async () => {
    if (pair || busy) return;
    setPairNote('');
    setError('');
    try {
      const d = await api<PairStart>('/api/auth/pair/start', { method: 'POST', body: { remember } });
      // 기기 시계가 서버와 달라도 남은 시간이 맞게 이 기기 시계로 만료 시각을 다시 잡는다
      setPair({ ...d, expiresAt: new Date(Date.now() + d.ttlSeconds * 1000).toISOString() });
      face.qr(d.url, { holdMs: 0, owner: QR_OWNER });
      // 좁고 낮은 화면은 폼 아래 버튼까지 내려와 있어 두상(QR)이 화면 위로 밀려 있다: 보이게 올린다
      const stage = document.querySelector('.login-face');
      if (stage && stage.getBoundingClientRect().top < 0)
        stage.scrollIntoView({
          block: 'start',
          behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
        });
    } catch (err) {
      setPairNote(err instanceof ApiError && err.status === 429 ? err.message : COPY.pair.failed);
    }
  };
  const endQr = (note: string) => {
    setPair(null);
    face.qrHide(QR_OWNER);
    setPairNote(note);
  };
  // QR 을 탭해 닫았으면 폴링도 멈춘다
  useEffect(() => {
    if (pair && qr.owner !== QR_OWNER) setPair(null);
  }, [pair, qr.owner]);
  usePoll(pair !== null, async () => {
    if (!pair) return;
    try {
      const r = await api<{ status: string; csrfToken?: string }>('/api/auth/pair/poll', {
        method: 'POST',
        body: { id: pair.id, pollSecret: pair.pollSecret },
      });
      if (r.status === 'approved') {
        setPairNote(COPY.pair.approved);
        if (r.csrfToken) setCsrf(r.csrfToken);
        setPair(null);
        face.qrHide(QR_OWNER);
        await refreshSession();
        navigate(next, true);
      } else if (r.status === 'expired') endQr(COPY.pair.expired);
      else if (r.status === 'denied') endQr(COPY.pair.denied);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || err.status === 410)) endQr(COPY.pair.expired);
    }
  });
  // 남은 시간이 0 이 되면 서버에 묻지 않고도 바로 두상으로 돌아온다
  useEffect(() => {
    if (pair && left <= 0) endQr(COPY.pair.expired);
  }, [pair, left]);
  useEffect(() => () => face.qrHide(QR_OWNER), []);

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
      navigate(next, true);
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
      <FaceStage
        className="login-face"
        look="pixel"
        frame={[0, 0.02, 0.86]}
        onTap={() => void startQr()}
        qrRatio={wide ? 0.46 : 0.6}
        qrCaption={pair ? COPY.pair.loginWait(fmtLeft(left)) : undefined}
      />
      <h1 className="login-title rise" style={{ '--i': 0 } as React.CSSProperties}>
        <span className="t-name">{COPY.brand.name}</span>
        <span className="t-tag">{COPY.brand.tagline}</span>
      </h1>
      <form
        className="login-form rise"
        style={{ '--i': 1 } as React.CSSProperties}
        onSubmit={submit}
        aria-label={COPY.login.form}
        noValidate
      >
        <div className="field">
          <label className="mono label" htmlFor="pw">
            {COPY.login.password}
          </label>
          <input
            id="pw"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-describedby="pw-reason"
          />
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
        <button
          className="btn-text mono"
          type="button"
          onClick={() => (pair ? endQr('') : void startQr())}
          aria-pressed={pair !== null}
        >
          {COPY.pair.loginButton}
        </button>
        <p className="reason mono" aria-live="polite">
          {pair ? COPY.pair.loginHint : pairNote}
        </p>
      </form>
      <footer className="login-foot mono">
        <span>{COPY.brand.version}</span>
        <span>{COPY.brand.credit}</span>
      </footer>
    </main>
  );
}

/** PC 배치(폼이 두상 오른쪽에 겹쳐 있음)인지 */
function useWide() {
  const [wide, setWide] = useState(() => window.matchMedia('(min-width: 1024px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const on = () => setWide(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return wide;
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
