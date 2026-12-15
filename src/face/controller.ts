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
