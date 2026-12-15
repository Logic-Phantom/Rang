import { FACE_STATE_LABEL } from '@shared/types';
import { useFaceState } from '@/face/controller';
import { linkHandler, useRoute } from '@/lib/router';
import type { SessionDto } from './session';

const LINKS = [
  { href: '/', label: '콘솔' },
  { href: '/tasks', label: '작업함' },
  { href: '/memory', label: '기억' },
  { href: '/settings', label: '설정' },
] as const;

export function TopBar({ session }: { session: SessionDto }) {
  const route = useRoute();
  const { state } = useFaceState();
  return (
    <header className="topbar">
      <a className="wordmark" href="/" onClick={linkHandler} aria-label="랭 콘솔로">
        랭
      </a>
      <span className="state-tag mono">
        <span className="state-dot" data-state={state} aria-hidden="true" />
        {FACE_STATE_LABEL[state]}
      </span>
      {session.mode === 'demo' && <span className="saving mono">데모 데이터</span>}
      <nav className="nav mono" aria-label="주 메뉴">
        {LINKS.map((l) => (
          <a key={l.href} href={l.href} onClick={linkHandler} aria-current={route === l.href ? 'page' : undefined}>
            {l.label}
            {l.href === '/tasks' && session.pendingApprovals > 0 && <span className="badge">{session.pendingApprovals}</span>}
          </a>
        ))}
      </nav>
    </header>
  );
}
