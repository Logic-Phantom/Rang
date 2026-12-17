// 얼굴 제어 창구. 3D 청크가 늦게 로드되어도 대화·음성 모듈이 상태를 바로 보낼 수 있게 마지막 값을 기억해 둔다.
import { useSyncExternalStore } from 'react';
import type { FaceState } from '@shared/types';
import type { FaceEngine, RenderMode } from './FaceEngine';
import type { GlyphSet } from './glyphAtlas';

interface Snapshot {
  state: FaceState;
  tool: string | null;
}

let engine: FaceEngine | null = null;
let snap: Snapshot = { state: 'idle', tool: null };
let lastMode: RenderMode | null = null;
let lastGlyph: GlyphSet | null = null;
const listeners = new Set<() => void>();

/**
 * 얼굴 QR. 누가 띄웠는지(owner)를 같이 들고 있어, 로그인 폴링·이어받기처럼 QR 이 닫히면 함께 멈춰야 하는 쪽이 알 수 있다.
 * 자동 복귀 시간은 여기서 잰다(엔진이 늦게 로드되거나 WebGL 이 없어 대체 화면으로 그릴 때도 같은 규칙).
 */
export interface QrSnapshot {
  text: string | null;
  owner: string | null;
  /** 띄운 시각(ms). 같은 글자를 다시 띄워도 새 요청으로 알아보게 */
  at: number;
}
let qrSnap: QrSnapshot = { text: null, owner: null, at: 0 };
let qrTimer = 0;
const qrListeners = new Set<() => void>();
const emitQr = () => qrListeners.forEach((l) => l());
/** 다른 상태가 없을 때 돌아갈 기본 상태(승인 대기·장애가 있으면 alert) */
let restState: FaceState = 'idle';

function emit() {
  listeners.forEach((l) => l());
}

export const face = {
  attach(e: FaceEngine) {
    engine = e;
    e.setState(snap.state);
    if (lastMode) e.setMode(lastMode);
    if (lastGlyph) e.setGlyphSet(lastGlyph);
    if (qrSnap.text) e.showQr(qrSnap.text, { holdMs: 0 });
  },
  detach(e: FaceEngine) {
    if (engine === e) engine = null;
  },
  set(state: FaceState, tool: string | null = null) {
    snap = { state, tool };
    engine?.setState(state);
    emit();
  },
  current(): FaceState {
    return snap.state;
  },
  /** 대화가 끝나면 기본 상태로 돌아간다 */
  rest() {
    face.set(restState);
  },
  setRestState(s: FaceState) {
    const wasResting = snap.state === restState;
    restState = s;
    if (wasResting) face.set(s);
  },
  level(v: number) {
    engine?.setLevel(v);
  },
  gaze(x: number, y: number) {
    engine?.setGaze(x, y);
  },
  wake() {
    engine?.wake();
  },
  mode(m: RenderMode) {
    lastMode = m;
    engine?.setMode(m);
  },
  glyphs(g: GlyphSet) {
    lastGlyph = g;
    engine?.setGlyphSet(g);
  },
  /** 두상을 QR 로 바꾼다. holdMs 뒤 자동 복귀(0 = 닫을 때까지) */
  qr(text: string, opts: { holdMs?: number; owner?: string } = {}) {
    clearTimeout(qrTimer);
    qrSnap = { text, owner: opts.owner ?? null, at: Date.now() };
    engine?.showQr(text, { holdMs: 0 });
    const hold = opts.holdMs ?? 0;
    if (hold > 0) qrTimer = window.setTimeout(() => face.qrHide(), hold);
    emitQr();
  },
  /** 두상으로 돌아온다. owner 를 주면 그 주인이 띄운 QR 일 때만 닫는다 */
  qrHide(owner?: string) {
    if (!qrSnap.text || (owner !== undefined && qrSnap.owner !== owner)) return;
    clearTimeout(qrTimer);
    qrSnap = { text: null, owner: null, at: Date.now() };
    engine?.hideQr();
    emitQr();
  },
  qrState(): QrSnapshot {
    return qrSnap;
  },
  get engine() {
    return engine;
  },
};

export function useFaceState(): Snapshot {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => snap,
    () => snap,
  );
}

export function useFaceQr(): QrSnapshot {
  return useSyncExternalStore(
    (cb) => {
      qrListeners.add(cb);
      return () => qrListeners.delete(cb);
    },
    () => qrSnap,
    () => qrSnap,
  );
}
