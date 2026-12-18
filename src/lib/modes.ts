// R50-04 모드 상태(화면 전체가 공유): 처음·창 복귀·1분마다·대화가 끝날 때 다시 읽는다. 서버가 기준이라 새로고침해도 유지된다.
import { useEffect, useSyncExternalStore } from 'react';
import type { ModeStateDto } from '@shared/personal';
import { api } from '@/lib/api';

const EMPTY: ModeStateDto = { active: [], policy: { holdAlerts: 'none', tts: true, ai: true, background: true, maskNotify: false, maskScreens: false }, lastSummary: null, on: false };
let state: ModeStateDto = EMPTY;
const listeners = new Set<() => void>();
const set = (s: ModeStateDto) => {
  state = s;
  listeners.forEach((l) => l());
};

/** 지금 정책(음성 등 훅 밖에서 읽는 쪽) */
export const modePolicyNow = () => state.policy;

let inflight: Promise<void> | null = null;
export function refreshModes(): Promise<void> {
  inflight ??= api<ModeStateDto>('/api/modes')
    .then(set)
    .catch(() => undefined)
    .finally(() => (inflight = null));
  return inflight;
}
export function applyModes(s: ModeStateDto) {
  set(s);
}

let started = false;
function start() {
  if (started || typeof window === 'undefined') return;
  started = true;
  void refreshModes();
  setInterval(() => document.visibilityState === 'visible' && void refreshModes(), 60_000);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void refreshModes());
}

export function useModes(enabled = true): ModeStateDto {
  useEffect(() => {
    if (enabled) start();
  }, [enabled]);
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
    () => state,
  );
}
