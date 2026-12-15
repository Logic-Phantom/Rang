import { useEffect } from 'react';
import { face } from '@/face/controller';
import { navigate, useRoute } from '@/lib/router';
import { Console } from './Console';
import { Login } from './Login';
import { MemoryPage } from './MemoryPage';
import { SettingsPage } from './SettingsPage';
import { TasksPage } from './TasksPage';
import { TopBar } from './TopBar';
import { useSession } from './session';

const IN_APP = /KAKAOTALK|Instagram|FBAN|FBAV|NAVER\(inapp|Line\//i;

export function App() {
  const route = useRoute();
  const status = useSession();
  const session = status.kind === 'ready' ? status.session : null;

  useEffect(() => {
    if (session && !session.authenticated && route !== '/login') navigate('/login', true);
    if (session?.authenticated && route === '/login') navigate('/', true);
  }, [session, route]);

  // 승인 대기·장애가 있으면 얼굴의 기본 상태를 경고로 둔다
  useEffect(() => {
    if (!session?.authenticated) return;
    face.setRestState(session.pendingApprovals > 0 || session.alerts.length > 0 ? 'alert' : 'idle');
    face.mode(session.settings.renderMode);
    face.glyphs(session.settings.glyphSet);
  }, [session]);

  const inApp = IN_APP.test(navigator.userAgent);

  if (status.kind === 'loading') return <div className="page" aria-busy="true" />;
  if (status.kind === 'offline') {
    return (
      <div className="page">
        <div className="page-inner">
          <h1>연결 끊김</h1>
          <p>{status.message}</p>
          <button className="btn" type="button" onClick={() => location.reload()}>
            다시 시도
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      {inApp && (
        <div className="inapp" role="alert">
          카카오톡·인스타그램 안의 브라우저에서는 음성과 알림이 동작하지 않습니다. 오른쪽 위 메뉴에서 <b>다른 브라우저로 열기</b>를 눌러 주세요.
        </div>
      )}
      {session?.authenticated && route !== '/login' && <TopBar session={session} />}
      {route === '/login' || !session?.authenticated ? (
        <Login demo={session?.mode === 'demo'} />
      ) : route === '/tasks' ? (
        <TasksPage />
      ) : route === '/memory' ? (
        <MemoryPage />
      ) : route === '/settings' ? (
        <SettingsPage session={session} />
      ) : (
        <Console session={session} />
      )}
    </>
  );
}
