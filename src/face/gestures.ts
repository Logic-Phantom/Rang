// R50-06 두상 조작 판별(순수 모듈 — 화면 없이 시험한다).
// 탭(이동 6px·300ms 미만) / 이중 탭(280ms 안에 두 번 — 그래서 단일 탭은 280ms 뒤에 확정) / 길게 누르기(450ms, 놓으면 끝) /
// 아래로 당기기(세로 60px 이상·세로가 가로의 2배 이상) / 좌우 회전(가로 10px 이상 — 이때는 탭·길게 누르기 아님) / 포인터 취소.
export const GESTURE = { tapMove: 6, tapMs: 300, doubleMs: 280, longMs: 450, pullPx: 60, rotatePx: 10 } as const;

export type GestureEvent = { type: 'tap' } | { type: 'double' } | { type: 'longStart' } | { type: 'longEnd'; cancelled: boolean } | { type: 'pull' } | { type: 'rotate' };

export interface Timers {
  set: (fn: () => void, ms: number) => number;
  clear: (id: number) => void;
}
const realTimers: Timers = { set: (fn, ms) => window.setTimeout(fn, ms), clear: (id) => window.clearTimeout(id) };

interface Press {
  id: number;
  x: number;
  y: number;
  at: number;
  /** 'press' 판정 중, 'long' 길게 누르는 중, 'rotate' 돌리는 중, 'pull' 당김 처리됨 */
  mode: 'press' | 'long' | 'rotate' | 'pull';
}

export class GestureRecognizer {
  private press: Press | null = null;
  private longTimer = 0;
  private tapTimer = 0;
  private tapPending = false;

  constructor(
    private readonly emit: (e: GestureEvent) => void,
    private readonly opts: { double: boolean; long: boolean } = { double: true, long: true },
    private readonly timers: Timers = realTimers,
  ) {}

  down(id: number, x: number, y: number, at: number) {
    if (this.press) return; // 두 번째 손가락은 무시
    this.press = { id, x, y, at, mode: 'press' };
    if (this.opts.long)
      this.longTimer = this.timers.set(() => {
        if (this.press?.mode === 'press') {
          this.press.mode = 'long';
          this.cancelTap();
          this.emit({ type: 'longStart' });
        }
      }, GESTURE.longMs);
  }

  move(id: number, x: number, y: number) {
    const p = this.press;
    if (!p || p.id !== id || p.mode === 'long' || p.mode === 'pull') return;
    const dx = x - p.x;
    const dy = y - p.y;
    if (p.mode === 'press' && dy >= GESTURE.pullPx && dy >= Math.abs(dx) * 2) {
      p.mode = 'pull';
      this.timers.clear(this.longTimer);
      this.emit({ type: 'pull' });
      return;
    }
    if (p.mode === 'press' && Math.abs(dx) >= GESTURE.rotatePx) {
      p.mode = 'rotate';
      this.timers.clear(this.longTimer);
      this.emit({ type: 'rotate' });
    }
    // 세로로 조금 움직였으면(탭 범위 밖) 길게 누르기는 아니다
    if (p.mode === 'press' && Math.hypot(dx, dy) >= GESTURE.tapMove) this.timers.clear(this.longTimer);
  }

  up(id: number, x: number, y: number, at: number) {
    const p = this.press;
    if (!p || p.id !== id) return;
    this.press = null;
    this.timers.clear(this.longTimer);
    if (p.mode === 'long') return this.emit({ type: 'longEnd', cancelled: false });
    if (p.mode !== 'press') return;
    if (Math.hypot(x - p.x, y - p.y) >= GESTURE.tapMove || at - p.at >= GESTURE.tapMs) return;
    if (!this.opts.double) return this.emit({ type: 'tap' });
    if (this.tapPending) {
      this.cancelTap();
      return this.emit({ type: 'double' });
    }
    this.tapPending = true;
    this.tapTimer = this.timers.set(() => {
      this.tapPending = false;
      this.emit({ type: 'tap' });
    }, GESTURE.doubleMs);
  }

  /** pointercancel·창 떠남: 길게 누르던 중이면 끝을 알리고(취소됨), 나머지는 버린다 */
  cancel(id?: number) {
    const p = this.press;
    if (p && (id === undefined || p.id === id)) {
      this.press = null;
      this.timers.clear(this.longTimer);
      if (p.mode === 'long') this.emit({ type: 'longEnd', cancelled: true });
    }
    this.cancelTap();
  }

  private cancelTap() {
    if (this.tapPending) this.timers.clear(this.tapTimer);
    this.tapPending = false;
  }

  dispose() {
    this.cancel();
  }
}
