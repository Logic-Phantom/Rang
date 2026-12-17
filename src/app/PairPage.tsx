// /pair?c=… : 로그인된 휴대폰이 "QR로 로그인" QR 을 스캔하면 오는 승인 화면. 자동 승인 없음(버튼을 눌러야 한다).
// /pair/claim#id.secret : 콘솔의 "휴대폰으로 이어서" QR 을 스캔한 휴대폰. 비밀은 프래그먼트에서 읽고 바로 주소창에서 지운다.
import { useEffect, useState } from 'react';
import { COPY } from '@/copy';
import { kstHm } from '@/lib/time';
import { ApiError, api, setCsrf } from '@/lib/api';
import { linkHandler, navigate } from '@/lib/router';
import { refreshSession } from './session';
import { fmtLeft, useSecondsLeft } from './pairing';

interface PairInfo {
  id: string;
  kind: 'login' | 'handoff';
  status: 'pending' | 'approved' | 'consumed' | 'denied' | 'expired';
  device: string;
  requestedAt: string;
  expiresAt: string;
  secondsLeft: number;
}

export function PairApprovePage() {
  const id = new URLSearchParams(location.search).get('c') ?? '';
  const [info, setInfo] = useState<PairInfo | null>(null);
  const [state, setState] = useState<'loading' | 'ask' | 'approved' | 'denied' | 'gone'>('loading');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // 서버 시계와 기기 시계가 달라도 남은 시간이 맞게, 받은 secondsLeft 로 만료 시각을 다시 잡는다
  const [deadline, setDeadline] = useState<string | null>(null);
  const left = useSecondsLeft(deadline);

  useEffect(() => {
    if (!id) {
      setState('gone');
      return;
    }
    api<PairInfo>(`/api/pair/${encodeURIComponent(id)}`)
      .then((d) => {
        setInfo(d);
        setDeadline(new Date(Date.now() + d.secondsLeft * 1000).toISOString());
        setState(d.kind === 'login' && d.status === 'pending' && d.secondsLeft > 0 ? 'ask' : 'gone');
      })
      .catch(() => setState('gone'));
  }, [id]);

  useEffect(() => {
    if (state === 'ask' && deadline && left <= 0) setState('gone');
  }, [state, deadline, left]);

  const act = async (action: 'approve' | 'deny') => {
    setBusy(true);
    setErr('');
    try {
      await api(`/api/pair/${encodeURIComponent(id)}/${action}`, { method: 'POST' });
      setState(action === 'approve' ? 'approved' : 'denied');
    } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) setState('gone');
      else setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const C = COPY.pair;
  return (
    <main className="page pair-page">
      <div className="page-inner">
        <h1>{C.title}</h1>
        {state === 'loading' && <p className="mono note" aria-busy="true" />}
        {state === 'ask' && info && (
          <div className="card card-approval" role="group" aria-label={C.title}>
            <div className="band mono">PAIR · LOGIN</div>
            <h3>{C.ask(info.device || C.unknownDevice)}</h3>
            <p className="mono note">
              {C.requestedAt(kstHm(new Date(info.requestedAt)))} · <span aria-live="off">{C.left(fmtLeft(left))}</span>
            </p>
            <p className="note">{C.warn}</p>
            {err && (
              <p className="alert-line" role="alert">
                <span className="mono">!</span> {err}
              </p>
            )}
            <div className="actions">
              <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void act('approve')}>
                {C.approve}
              </button>
              <button className="btn" type="button" disabled={busy} onClick={() => void act('deny')}>
                {C.deny}
              </button>
            </div>
          </div>
        )}
        {(state === 'approved' || state === 'denied' || state === 'gone') && (
          <>
            <p role="status">{state === 'approved' ? C.doneApproved : state === 'denied' ? C.doneDenied : C.gone}</p>
            <a className="btn" href="/" onClick={linkHandler}>
              {C.back}
            </a>
          </>
        )}
      </div>
    </main>
  );
}

/** 같은 비밀로 두 번 부르지 않는다(개발 모드 StrictMode 의 이펙트 두 번 실행 포함) */
const claims = new Map<string, Promise<{ csrfToken: string }>>();

export function PairClaimPage() {
  // 첫 렌더에서 프래그먼트를 읽어 둔다(이펙트에서 주소창에서 지운다)
  const [frag] = useState(() => location.hash.slice(1));
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (location.hash) history.replaceState(null, '', location.pathname); // 비밀을 방문 기록·주소창에 남기지 않는다
    const [id, secret] = frag.split('.');
    if (!id || !secret) {
      setFailed(true);
      return;
    }
    let p = claims.get(frag);
    if (!p) {
      p = api<{ csrfToken: string }>('/api/auth/pair/claim', { method: 'POST', body: { id, secret } });
      claims.set(frag, p);
    }
    p.then(async (d) => {
      setCsrf(d.csrfToken);
      await refreshSession();
      navigate('/', true);
    }).catch(() => setFailed(true));
  }, [frag]);

  return (
    <main className="page pair-page">
      <div className="page-inner">
        <h1>{COPY.pair.title}</h1>
        {failed ? (
          <>
            <p className="alert-line" role="alert">
              <span className="mono">!</span> {COPY.pair.claimFailed}
            </p>
            <a className="btn" href="/login" onClick={linkHandler}>
              {COPY.login.submit}
            </a>
          </>
        ) : (
          <p className="mono note" role="status" aria-busy="true">
            {COPY.pair.claiming}
          </p>
        )}
      </div>
    </main>
  );
}
