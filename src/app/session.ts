// 로그인 상태와 사용자 설정. 첫 화면에서 한 번 읽고 필요할 때 다시 읽는다.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { DEFAULT_SETTINGS, type SettingsDto } from '@shared/types';
import { ApiError, api, setCsrf } from '@/lib/api';

export interface SessionDto {
  authenticated: boolean;
  csrfToken: string;
  mode: 'live' | 'demo';
  settings: SettingsDto;
  pendingApprovals: number;
  alerts: string[];
}

type Status = { kind: 'loading' } | { kind: 'ready'; session: SessionDto } | { kind: 'offline'; message: string };

let status: Status = { kind: 'loading' };
const listeners = new Set<() => void>();
const set = (s: Status) => {
  status = s;
  listeners.forEach((l) => l());
};

let retries = 0;
export async function refreshSession() {
  try {
    const s = await api<SessionDto>('/api/auth/session');
    setCsrf(s.csrfToken);
    retries = 0;
    set({ kind: 'ready', session: { ...s, settings: { ...DEFAULT_SETTINGS, ...s.settings } } });
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      const health = await api<{ mode: 'live' | 'demo' }>('/api/health').catch(() => ({ mode: 'live' as const }));
      set({ kind: 'ready', session: { authenticated: false, csrfToken: '', mode: health.mode, settings: DEFAULT_SETTINGS, pendingApprovals: 0, alerts: [] } });
    } else {
      set({ kind: 'offline', message: (err as Error).message });
      // 서버가 막 뜨는 중이거나 잠깐 끊긴 경우를 위해 몇 번 더 시도한다
      if (retries++ < 5) setTimeout(() => void refreshSession(), 1500 * retries);
    }
  }
}

export function useSession(): Status {
  const s = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => status,
    () => status,
  );
  const [started, setStarted] = useState(false);
  useEffect(() => {
    if (!started) {
      setStarted(true);
      void refreshSession();
    }
  }, [started]);
  return s;
}

export function patchSettings(next: Partial<SettingsDto>) {
  if (status.kind !== 'ready') return;
  set({ kind: 'ready', session: { ...status.session, settings: { ...status.session.settings, ...next } } });
}
