// 아주 작은 라우터: 화면 5개뿐이라 라이브러리 없이 History API만 쓴다(첫 화면 JS 예산 120KB).
import { useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';

// /pair: QR 로그인 승인(로그인된 휴대폰), /pair/claim: 휴대폰으로 이어받기(로그인 전)
export const ROUTES = ['/', '/today', '/ops', '/tasks', '/memory', '/life', '/history', '/settings', '/login', '/pair', '/pair/claim'] as const;
export type Route = (typeof ROUTES)[number];

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
window.addEventListener('popstate', notify);

type VTDocument = Document & { startViewTransition?: (cb: () => void) => unknown };

/** 화면 이동. View Transitions API가 있으면 두상(view-transition-name: rang-face)이 큰 무대와 작은 아이콘 사이를 이어서 움직인다 */
export function navigate(to: string, replace = false) {
  if (to === location.pathname + location.search) return;
  const doc = document as VTDocument;
  if (!replace && doc.startViewTransition && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    // 전환 콜백 안에서 DOM이 바뀌어야 새 화면을 찍을 수 있어 동기로 그린다(클릭 핸들러에서만 온다)
    doc.startViewTransition(() => {
      history.pushState(null, '', to);
      flushSync(notify);
    });
    return;
  }
  // 리다이렉트(replace)는 렌더·이펙트 안에서도 불리므로 flushSync 없이 알린다
  if (replace) history.replaceState(null, '', to);
  else history.pushState(null, '', to);
  notify();
}

function current(): Route {
  const p = location.pathname.replace(/\/+$/, '') || '/';
  return (ROUTES as readonly string[]).includes(p) ? (p as Route) : '/';
}

export function useRoute(): Route {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    current,
    () => '/' as Route,
  );
}

/** <a> 클릭을 가로채 페이지 이동 없이 라우팅한다(새 탭·수정키 클릭은 그대로) */
export function linkHandler(e: React.MouseEvent<HTMLAnchorElement>) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const href = e.currentTarget.getAttribute('href');
  if (!href || !href.startsWith('/')) return;
  e.preventDefault();
  navigate(href);
}

/** 로그인 뒤 이동. MCP 승인 화면(/authorize)은 서버가 그리므로 새로 불러온다 */
export function goNext(next: string) {
  if (next.startsWith('/authorize?')) location.replace(next);
  else navigate(next, true);
}
