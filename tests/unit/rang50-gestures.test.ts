// R50-06 두상 조작 판별
import { describe, expect, it } from 'vitest';
import { GESTURE, GestureRecognizer, type GestureEvent, type Timers } from '../../src/face/gestures';

function fake() {
  let now = 0;
  let seq = 0;
  const q = new Map<number, { at: number; fn: () => void }>();
  const timers: Timers = { set: (fn, ms) => (q.set(++seq, { at: now + ms, fn }), seq), clear: (id) => void q.delete(id) };
  const advance = (ms: number) => {
    now += ms;
    for (const [id, t] of [...q].sort((a, b) => a[1].at - b[1].at)) if (t.at <= now) {
      q.delete(id);
      t.fn();
    }
  };
  return { timers, advance, now: () => now };
}
function setup(opts = { double: true, long: true }) {
  const f = fake();
  const ev: GestureEvent['type'][] = [];
  const out: GestureEvent[] = [];
  const g = new GestureRecognizer((e) => (ev.push(e.type), out.push(e)), opts, f.timers);
  return { g, ev, out, ...f };
}

describe('R50-06 두상 조작 판별', () => {
  it('단일 탭은 이중 탭 대기 뒤 확정, 두 번이면 이중 탭 하나만', () => {
    const s = setup();
    s.g.down(1, 100, 100, 0);
    s.g.up(1, 102, 101, 120);
    expect(s.ev).toEqual([]);
    s.advance(GESTURE.doubleMs);
    expect(s.ev).toEqual(['tap']);
    const d = setup();
    d.g.down(1, 100, 100, 0);
    d.g.up(1, 100, 100, 100);
    d.advance(100);
    d.g.down(2, 101, 100, 200);
    d.g.up(2, 101, 100, 260);
    d.advance(1000);
    expect(d.ev).toEqual(['double']);
  });

  it('이중 탭을 안 쓰면 바로 탭, 느린 누름·움직인 누름은 탭 아님', () => {
    const s = setup({ double: false, long: false });
    s.g.down(1, 0, 0, 0);
    s.g.up(1, 0, 0, 50);
    s.g.down(2, 0, 0, 100);
    s.g.up(2, 0, 0, 100 + GESTURE.tapMs + 1);
    s.g.down(3, 0, 0, 1000);
    s.g.move(3, 0, 8);
    s.g.up(3, 0, 8, 1050);
    expect(s.ev).toEqual(['tap']);
  });

  it('길게 누르기: 시작·끝, 취소되면 cancelled', () => {
    const s = setup();
    s.g.down(1, 0, 0, 0);
    s.advance(GESTURE.longMs);
    s.g.up(1, 0, 0, 900);
    s.g.down(2, 0, 0, 1000);
    s.advance(GESTURE.longMs);
    s.g.cancel(2);
    expect(s.out).toEqual([{ type: 'longStart' }, { type: 'longEnd', cancelled: false }, { type: 'longStart' }, { type: 'longEnd', cancelled: true }]);
  });

  it('좌우로 끌면 회전(탭·길게 누르기 없음), 아래로 당기면 당김 한 번', () => {
    const s = setup();
    s.g.down(1, 0, 0, 0);
    s.g.move(1, 15, 2);
    s.advance(1000);
    s.g.up(1, 40, 2, 1000);
    s.advance(1000);
    s.g.down(2, 0, 0, 3000);
    s.g.move(2, 5, 40);
    s.g.move(2, 8, 70);
    s.g.move(2, 8, 120);
    s.g.up(2, 8, 120, 3200);
    s.advance(1000);
    expect(s.ev).toEqual(['rotate', 'pull']);
    // 비스듬히 크게 끌면 당김이 아니라 회전
    const t = setup();
    t.g.down(1, 0, 0, 0);
    t.g.move(1, 50, 70);
    expect(t.ev).toEqual(['rotate']);
  });

  it('두 번째 손가락은 무시, 취소는 기다리던 탭도 버린다', () => {
    const s = setup();
    s.g.down(1, 0, 0, 0);
    s.g.down(2, 50, 50, 10);
    s.g.up(2, 50, 50, 20);
    s.g.up(1, 0, 0, 100);
    s.g.cancel();
    s.advance(1000);
    expect(s.ev).toEqual([]);
  });
});
