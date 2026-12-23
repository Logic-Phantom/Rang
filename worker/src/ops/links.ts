// 카드에 붙일 수 있는 바깥 주소는 이 두 곳뿐이다(D-67). 자료에서 온 주소를 그대로 열지 않는다.
import { hqLink } from '../connectors/hq';

export function safeLink(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (u.hostname === 'github.com' && /^\/Logic-Phantom\//i.test(u.pathname)) return u.href;
    return u.origin === new URL(hqLink()).origin ? u.href : null;
  } catch {
    return null;
  }
}
