// 빈 시간 계산(순수 함수). R50-01 상황 판단과 R50-02 재계획이 같이 쓴다.
// 고정 일정 앞뒤 완충(준비·이동·휴식)을 빼고, 하루 가능 시간대 안에서만 찾는다. 시각은 KST 기준.
import { fromKst, kstParts } from '../lib/time';

export interface Busy {
  start: string;
  end: string;
  allDay?: boolean;
  /** 이 일정 앞에 필요한 준비·이동(분). 입력·확인된 값만 */
  beforeMin?: number;
  /** 이 일정 뒤 휴식·정리(분) */
  afterMin?: number;
  /** 종일 일정이 실제로 시간을 막는지(휴가 등). 기본 false: 종일은 메모로 본다 */
  blocksDay?: boolean;
}
export interface Slot {
  start: Date;
  end: Date;
}

/** [from, to) 안에서 dayStart~dayEnd(KST 시) 사이 빈 구간 */
export function freeSlots(busy: Busy[], from: Date, to: Date, opts: { dayStartH?: number; dayEndH?: number } = {}): Slot[] {
  const ds = opts.dayStartH ?? 9;
  const de = opts.dayEndH ?? 21;
  const blocks = busy
    .filter((b) => !b.allDay || b.blocksDay)
    .map((b) => ({ s: new Date(b.start).getTime() - (b.beforeMin ?? 0) * 60_000, e: new Date(b.end).getTime() + (b.afterMin ?? 0) * 60_000 }))
    .sort((a, b) => a.s - b.s);
  const out: Slot[] = [];
  // 날짜별 가능 시간대(KST). 자정·월말·윤년은 fromKst 가 날짜 넘김을 처리
  const p = kstParts(from);
  for (let i = 0; ; i++) {
    const winS = Math.max(fromKst(p.y, p.m, p.d + i, ds).getTime(), from.getTime());
    const winE = Math.min(fromKst(p.y, p.m, p.d + i, de).getTime(), to.getTime());
    if (fromKst(p.y, p.m, p.d + i, 0).getTime() >= to.getTime()) break;
    if (winE <= winS) continue;
    let cur = winS;
    for (const b of blocks) {
      if (b.e <= cur || b.s >= winE) continue;
      if (b.s > cur) out.push({ start: new Date(cur), end: new Date(Math.min(b.s, winE)) });
      cur = Math.max(cur, b.e);
      if (cur >= winE) break;
    }
    if (cur < winE) out.push({ start: new Date(cur), end: new Date(winE) });
    if (i > 400) break;
  }
  return out;
}

/** 길이 minMin 이상인 첫 빈 구간들 */
export function slotsAtLeast(slots: Slot[], minMin: number): Slot[] {
  return slots.filter((s) => s.end.getTime() - s.start.getTime() >= minMin * 60_000);
}
