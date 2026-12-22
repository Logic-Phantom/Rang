// 기기 연결(QR) 화면 공용: 남은 시간 표시, 안전한 되돌아갈 주소, 2초 폴링(탭이 숨겨지면 멈춤).
import { useEffect, useRef, useState } from 'react';

export const POLL_MS = 2000;

/** 남은 초 → "1:42" */
export function fmtLeft(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** 만료 시각까지 남은 초. 렌더할 때마다 바로 계산하고(만료 시각을 막 받은 첫 렌더에서도 0 이 아니게) 1초마다 다시 그린다 */
export function useSecondsLeft(expiresAt: string | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!expiresAt) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [expiresAt]);
  return secondsUntil(expiresAt, Math.max(now, lastNow(expiresAt)));
}
/** 만료 시각을 처음 본 순간의 시각(새 만료 시각을 받은 첫 렌더에서 오래된 now 로 계산하지 않게) */
const seen = new Map<string, number>();
function lastNow(expiresAt: string | null): number {
  if (!expiresAt) return 0;
  if (!seen.has(expiresAt)) {
    if (seen.size > 20) seen.clear();
    seen.set(expiresAt, Date.now());
  }
  return seen.get(expiresAt)!;
}
export function secondsUntil(expiresAt: string | null, now: number): number {
  return expiresAt ? Math.max(0, (new Date(expiresAt).getTime() - now) / 1000) : 0;
}

/**
 * 로그인 뒤 돌아갈 주소. 다른 사이트로 보내지 않게 이 앱의 승인 화면(/pair?c=…, MCP 연결 /authorize?…)만 허용한다.
 */
export function safeNext(raw: string | null): string | null {
  if (!raw) return null;
  return /^\/pair\?c=[A-Za-z0-9_-]{8,64}$/.test(raw) || /^\/authorize\?[\w\-.~%&=+:/]{1,4000}$/.test(raw) ? raw : null;
}

/** active 동안 POLL_MS 마다 fn 을 부른다. 탭이 숨겨지면 멈추고, 다시 보이면 바로 한 번 부른다 */
export function usePoll(active: boolean, fn: () => Promise<void> | void) {
  const ref = useRef(fn);
  useEffect(() => {
    ref.current = fn;
  });
  useEffect(() => {
    if (!active) return;
    let timer = 0;
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      if (document.visibilityState === 'visible') await Promise.resolve(ref.current()).catch(() => undefined);
      if (!stopped && document.visibilityState === 'visible') timer = window.setTimeout(tick, POLL_MS);
    };
    const onVis = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'visible') void tick();
    };
    timer = window.setTimeout(tick, POLL_MS);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [active]);
}
