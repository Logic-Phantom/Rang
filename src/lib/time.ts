// KST 시각 도우미(상단 바 시계·인사·메시지 시각)
import { useEffect, useState } from 'react';

const hm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false });
const hour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', hour12: false });

export const kstHm = (d: Date = new Date()) => hm.format(d);
export const kstHour = (d: Date = new Date()) => Number(hour.format(d)) % 24;

/** "12월 22일", withTime 이면 시각까지 */
export function kstDate(iso: string, withTime = false): string {
  const opts: Intl.DateTimeFormatOptions = { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : {}) };
  return new Intl.DateTimeFormat('ko-KR', opts).format(new Date(iso));
}

/** 20초마다 갱신되는 KST 시:분 */
export function useKstClock() {
  const [v, setV] = useState(() => kstHm());
  useEffect(() => {
    const id = setInterval(() => setV(kstHm()), 20_000);
    return () => clearInterval(id);
  }, []);
  return v;
}
