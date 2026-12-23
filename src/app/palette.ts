// 빠른 이동(D-72)의 규칙만 모은 곳. 첫 화면에 들어가므로 작게 둔다. 화면은 CommandPalette(지연 로딩).
import { COPY } from '@/copy';

/** 주 메뉴와 빠른 이동이 같은 목록을 쓴다 */
export const LINKS = [
  { href: '/', label: COPY.nav.console },
  { href: '/today', label: COPY.nav.today },
  { href: '/ops', label: COPY.nav.ops },
  { href: '/tasks', label: COPY.nav.tasks },
  { href: '/life', label: COPY.nav.life },
  { href: '/memory', label: COPY.nav.memory },
  { href: '/history', label: COPY.nav.history },
  { href: '/settings', label: COPY.nav.settings },
] as const;

/** Ctrl+K 또는 Cmd+K 만. 한글 조합 중이거나 다른 대화상자가 처리한 키는 건드리지 않는다 */
export const isPaletteKey = (e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'repeat' | 'defaultPrevented'>) =>
  (e.code === 'KeyK' || e.key.toLowerCase() === 'k') && e.ctrlKey !== e.metaKey && !e.altKey && !e.shiftKey && !e.isComposing && !e.repeat && !e.defaultPrevented;

const squash = (s: string) => s.toLowerCase().replace(/\s+/g, '');
/** 띄어쓰기와 대소문자를 무시하고 찾는다. 앞에서 맞은 것이 먼저 */
export function filterItems<T extends { label: string }>(items: readonly T[], q: string): T[] {
  const k = squash(q);
  if (!k) return [...items];
  return items
    .map((x) => ({ x, at: squash(x.label).indexOf(k) }))
    .filter((r) => r.at >= 0)
    .sort((a, b) => Number(a.at > 0) - Number(b.at > 0))
    .map((r) => r.x);
}

// 검색어는 주소에 넣지 않는다(방문 기록에 개인 낱말이 남지 않게). 화면끼리 한 번만 넘긴다
let pending: string | null = null;
export const SEARCH_EVENT = 'rang:search';
export function passSearch(q: string) {
  pending = q;
  window.dispatchEvent(new Event(SEARCH_EVENT));
}
export function takeSearch(): string | null {
  const q = pending;
  pending = null;
  return q;
}
