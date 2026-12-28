// 답을 한 글자씩 보여 주기(DECISIONS D-81). 답은 문장 덩어리나 통째로 오므로, 받은 만큼을 화면에서 이어 친다.
// - 긴 답도 5초 안에 다 나온다. 누르면 바로 다 보인다.
// - 화면을 떠나 있었으면(그리기가 멈춤) 돌아왔을 때 다 보인다. "동작 줄이기"를 켠 기기는 처음부터 다 보인다.
import { useCallback, useEffect, useRef, useState } from 'react';

const MIN_RATE = 45; // 초당 글자 수
const MAX_SEC = 5;
const STEP_MAX_MS = 100;
const AWAY_MS = 2000;
export const typingRate = (left: number) => Math.max(MIN_RATE, left / MAX_SEC);

/** 다음에 보일 글자 수. 그리기가 잠깐 멈췄으면 밀린 글자를 한꺼번에 쏟지 않고, 오래 떠나 있었으면 다 보인다 */
export function advance(pos: number, total: number, rate: number, ms: number): number {
  if (ms > AWAY_MS) return total;
  return Math.min(total, pos + (rate * Math.min(STEP_MAX_MS, Math.max(0, ms))) / 1000);
}

/** 앞에서 n 글자. 그림 문자(두 칸짜리)를 반으로 자르지 않는다 */
export function cut(text: string, n: number): string {
  const i = Math.max(0, Math.min(text.length, Math.floor(n)));
  const c = text.charCodeAt(i - 1);
  return text.slice(0, c >= 0xd800 && c <= 0xdbff ? i + 1 : i);
}

export function useTyping(text: string, pending: boolean): { shown: string; typing: boolean; skip: () => void } {
  // 답을 기다리며 만들어진 말풍선만 친다. 이미 끝난 말은 그대로 보인다
  const [live, setLive] = useState(() => pending && !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [n, setN] = useState(0);
  const pos = useRef(0);
  useEffect(() => {
    if (!live) return;
    const rate = typingRate(text.length - pos.current);
    let last = performance.now();
    let raf = requestAnimationFrame(function tick(now) {
      pos.current = advance(pos.current, text.length, rate, now - last);
      last = now;
      setN(Math.floor(pos.current));
      if (pos.current < text.length) raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, [live, text]);
  const skip = useCallback(() => setLive(false), []);
  const typing = live && n < text.length;
  return { shown: typing ? cut(text, n) : text, typing, skip };
}
