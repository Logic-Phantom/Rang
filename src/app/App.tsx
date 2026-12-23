import { useModes } from '@/lib/modes';
import { stopSpeaking } from '@/voice/speech';
import { Masked } from './Masked';
import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { useSavingMode } from '@/chat/useChat';
import { COPY } from '@/copy';
import { face } from '@/face/controller';
import { goNext, navigate, useRoute } from '@/lib/router';
import { Console } from './Console';
import { Login } from './Login';
import { PairApprovePage, PairClaimPage } from './PairPage';
import { safeNext } from './pairing';
import { isPaletteKey } from './palette';
import { TopBar } from './TopBar';
import { useSession } from './session';

// 생활 화면은 처음 화면 예산(JS)에 넣지 않고 열 때 불러온다
// R50-06: 첫 화면(콘솔) 밖 화면은 지연 로드(초기 JS 120KB gzip 예산)
const TasksPage = lazy(() => import('./TasksPage').then((m) => ({ default: m.TasksPage })));
const MemoryPage = lazy(() => import('./MemoryPage').then((m) => ({ default: m.MemoryPage })));
const SettingsPage = lazy(() => import('./SettingsPage').then((m) => ({ default: m.SettingsPage })));
const LifePage = lazy(() => import('./LifePage').then((m) => ({ default: m.LifePage })));
const TodayPage = lazy(() => import('./TodayPage').then((m) => ({ default: m.TodayPage })));
const OpsPage = lazy(() => import('./OpsPage').then((m) => ({ default: m.OpsPage })));
const HistoryPage = lazy(() => import('./HistoryPage').then((m) => ({ default: m.HistoryPage })));
const CommandPalette = lazy(() => import('./CommandPalette'));

const IN_APP = /KAKAOTALK|Instagram|FBAN|FBAV|NAVER\(inapp|Line\//i;

export function App() {
  const route = useRoute();
  const status = useSession();
  const session = status.kind === 'ready' ? status.session : null;
  const saving = useSavingMode();
  // 랭 5.0(R50-04): 모드(서버 기준). 음성을 끄는 모드가 켜지면 말하던 것도 멈춘다
  const modes = useModes(!!(status.kind === 'ready' && status.session.authenticated));
  useEffect(() => {
    if (!modes.policy.tts) stopSpeaking();
  }, [modes.policy.tts]);
  // R50-06: 오프라인이면 두상도 저비용 정지 표현
  useEffect(() => {
    const sync = () => face.setOffline(!navigator.onLine);
    sync();
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  }, []);

  useEffect(() => {
    // 이어받기(/pair/claim)는 로그인 전에 열리는 화면이다. 승인 화면(/pair)은 로그인한 뒤 다시 돌아온다
    if (session && !session.authenticated && route !== '/login' && route !== '/pair/claim') {
      const next = route === '/pair' ? safeNext(location.pathname + location.search) : null;
      navigate(next ? `/login?next=${encodeURIComponent(next)}` : '/login', true);
    }
    if (session?.authenticated && route === '/login')
      goNext(safeNext(new URLSearchParams(location.search).get('next')) ?? '/');
  }, [session, route]);

  // 승인 대기·장애가 있으면 얼굴의 기본 상태를 경고로 둔다
  useEffect(() => {
    if (!session?.authenticated) return;
    face.setRestState(session.pendingApprovals > 0 || session.alerts.length > 0 ? 'alert' : 'idle');
    face.mode(session.settings.renderMode);
    face.glyphs(session.settings.glyphSet);
  }, [session]);

  // 빠른 이동(Ctrl+K, Cmd+K). 로그인한 뒤에만, 다른 대화상자가 떠 있지 않을 때만
  const [palette, setPalette] = useState(false);
  const closePalette = useCallback(() => setPalette(false), []);
  const signedIn = !!session?.authenticated && route !== '/login' && route !== '/pair/claim';
  useEffect(() => {
    if (!signedIn) return setPalette(false);
    const onKey = (e: KeyboardEvent) => {
      if (!isPaletteKey(e)) return;
      e.preventDefault();
      if (!document.querySelector('dialog[open]')) setPalette(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [signedIn]);

  const inApp = IN_APP.test(navigator.userAgent);

  if (status.kind === 'loading') return <div className="page" aria-busy="true" />;
  if (status.kind === 'offline') {
    return (
      <div className="page">
        <div className="page-inner">
          <h1>{COPY.offline.title}</h1>
          <p className="alert-line" role="alert">
            <span className="mono">!</span> {status.message}
          </p>
          <button className="btn btn-primary" type="button" onClick={() => location.reload()}>
            {COPY.offline.retry}
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      {inApp && (
        <div className="inapp" role="alert">
          {COPY.inApp}
        </div>
      )}
      {session && signedIn && <TopBar session={session} saving={saving} onPalette={() => setPalette(true)} />}
      {palette && (
        <Suspense fallback={null}>
          <CommandPalette onClose={closePalette} />
        </Suspense>
      )}
      {route === '/pair/claim' ? (
        <PairClaimPage />
      ) : route === '/login' || !session?.authenticated ? (
        <Login demo={session?.mode === 'demo'} />
      ) : route === '/tasks' ? (
        <Suspense fallback={<div className="page" aria-busy="true" />}>
          <TasksPage />
        </Suspense>
      ) : route === '/memory' ? (
        <Suspense fallback={<div className="page" aria-busy="true" />}>
          <Masked>
            <MemoryPage />
          </Masked>
        </Suspense>
      ) : route === '/life' ? (
        <Suspense fallback={<div className="page" aria-busy="true" />}>
          <Masked>
            <LifePage />
          </Masked>
        </Suspense>
      ) : route === '/today' ? (
        <Suspense fallback={<div className="page" aria-busy="true" />}>
          <TodayPage />
        </Suspense>
      ) : route === '/ops' ? (
        <Suspense fallback={<div className="page" aria-busy="true" />}>
          <Masked>
            <OpsPage />
          </Masked>
        </Suspense>
      ) : route === '/history' ? (
        <Suspense fallback={<div className="page" aria-busy="true" />}>
          <Masked>
            <HistoryPage />
          </Masked>
        </Suspense>
      ) : route === '/settings' ? (
        <Suspense fallback={<div className="page" aria-busy="true" />}>
          <SettingsPage session={session} />
        </Suspense>
      ) : route === '/pair' ? (
        <PairApprovePage />
      ) : (
        <Console session={session} />
      )}
    </>
  );
}
