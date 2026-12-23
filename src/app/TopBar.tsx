// 상단 바(56px, 아래 1px 선): RANG · 메뉴 · 상태 · 시계. 휴대폰은 햄버거 → 전체 화면 메뉴.
import { useEffect, useState } from 'react';
import { COPY } from '@/copy';
import { useFaceState } from '@/face/controller';
import { linkHandler, useRoute } from '@/lib/router';
import { useKstClock } from '@/lib/time';
import { useModes } from '@/lib/modes';
import { MODE_LABEL } from '@shared/personal';
import type { SessionDto } from './session';

const LINKS = [
  { href: '/', label: COPY.nav.console },
  { href: '/today', label: COPY.nav.today },
  { href: '/ops', label: COPY.nav.ops },
  { href: '/tasks', label: COPY.nav.tasks },
  { href: '/life', label: COPY.nav.life },
  { href: '/memory', label: COPY.nav.memory },
  { href: '/history', label: COPY.nav.history },
  { href: '/settings', label: COPY.nav.settings },
] as const;

export function TopBar({ session, saving = false }: { session: SessionDto; saving?: boolean }) {
  const route = useRoute();
  const { state } = useFaceState();
  const clock = useKstClock();
  const modes = useModes(false);
  const [open, setOpen] = useState(false);

  useEffect(() => setOpen(false), [route]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const links = (
    <>
      {LINKS.map((l) => (
        <a key={l.href} href={l.href} onClick={linkHandler} aria-current={route === l.href ? 'page' : undefined}>
          {l.label}
          {l.href === '/tasks' && session.pendingApprovals > 0 && <span className="count mono">({session.pendingApprovals})</span>}
        </a>
      ))}
    </>
  );

  return (
    <header className="topbar" data-open={open}>
      <a className="wordmark mono" href="/" onClick={linkHandler} aria-label={COPY.nav.home}>
        {COPY.brand.word}
      </a>
      <nav className="nav" aria-label={COPY.nav.label}>
        {links}
      </nav>
      <div className="topbar-right mono">
        {session.mode === 'demo' && (
          <span className="tag" title={COPY.demo.tip}>
            {COPY.demo.tag}
          </span>
        )}
        {saving && (
          <span className="tag" title={COPY.eco.tip} tabIndex={0} aria-label={COPY.eco.tip}>
            {COPY.eco.tag}
          </span>
        )}
        {modes.active.map((m) => (
          <a key={m.mode} className="tag mode-tag" href="/settings#modes" onClick={linkHandler} title={COPY.modes.tip}>
            {MODE_LABEL[m.mode]}
            {m.until ? ` ~${new Date(new Date(m.until).getTime() + 9 * 3_600_000).toISOString().slice(11, 16)}` : ''}
          </a>
        ))}
        <span className="state" data-state={state}>
          <span className="dot" aria-hidden="true" />
          <span aria-hidden="true">{COPY.state[state]}</span>
          <span className="sr-only">{COPY.stateSr[state]}</span>
        </span>
        <span className="clock">{clock} KST</span>
        <button className="menu-btn" type="button" aria-expanded={open} aria-controls="menu-sheet" aria-label={open ? COPY.nav.close : COPY.nav.open} onClick={() => setOpen((v) => !v)}>
          <span aria-hidden="true" />
        </button>
      </div>
      {open && (
        <nav id="menu-sheet" className="menu-sheet" aria-label={COPY.nav.label}>
          {links}
        </nav>
      )}
    </header>
  );
}
