// 대화 상태: SSE 이벤트를 메시지·얼굴 상태·승인 카드로 바꾼다.
import { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import type { ChatEvent, MemoryCategory, MemoryImportance, MemoryKind, SourceChip, TaskDto } from '@shared/types';
import { face } from '@/face/controller';
import { ApiError, streamChat } from '@/lib/api';
import { speak } from '@/voice/speech';
import { refreshSession } from '@/app/session';

export interface ChatMessage {
  id: string;
  role: 'user' | 'rang';
  text: string;
  sources: SourceChip[];
  approval?: TaskDto;
  memory?: { kind: MemoryKind; text: string; category?: MemoryCategory; importance?: MemoryImportance; expiresAt?: string | null; conflict?: { id: string; text: string } | null };
  handoff?: { title: string; links: SourceChip[]; checklist: string[] };
  pending?: boolean;
  /** 만든 시각(ms) — 메시지 위 `RANG · 07:12` */
  at: number;
}

// 절약 모드는 상단 바(ECO 태그)도 읽으므로 모듈 상태로 둔다
let savingNow = false;
const savingListeners = new Set<() => void>();
const setSavingGlobal = (v: boolean) => {
  if (savingNow === v) return;
  savingNow = v;
  savingListeners.forEach((l) => l());
};
export function useSavingMode() {
  return useSyncExternalStore(
    (cb) => {
      savingListeners.add(cb);
      return () => savingListeners.delete(cb);
    },
    () => savingNow,
  );
}

let seq = 0;
const nextId = () => `m${Date.now().toString(36)}${(seq++).toString(36)}`;

export function useChat(opts: { tts: boolean }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const patch = useCallback((id: string, fn: (m: ChatMessage) => ChatMessage) => {
    setMessages((ms) => ms.map((m) => (m.id === id ? fn(m) : m)));
  }, []);

  const push = useCallback((m: ChatMessage) => setMessages((ms) => [...ms.slice(-60), m]), []);

  const send = useCallback(
    async (text: string, voice = false, opt: { proactive?: boolean } = {}) => {
      const t = text.trim();
      if (!t || busy) return;
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      if (!opt.proactive) push({ id: nextId(), role: 'user', text: t, sources: [], at: Date.now() });
      const rid = nextId();
      push({ id: rid, role: 'rang', text: '', sources: [], pending: true, at: Date.now() });
      setBusy(true);
      face.set('thinking');
      let full = '';
      try {
        await streamChat(
          t,
          voice,
          (e: ChatEvent) => {
            switch (e.type) {
              case 'state':
                face.set(e.state, e.tool ?? null);
                break;
              case 'delta':
                full += e.text;
                patch(rid, (m) => ({ ...m, text: m.text + e.text }));
                break;
              case 'sources':
                patch(rid, (m) => ({ ...m, sources: e.sources }));
                break;
              case 'approval':
                patch(rid, (m) => ({ ...m, approval: e.task }));
                void refreshSession();
                break;
              case 'memory_confirm':
                patch(rid, (m) => ({ ...m, memory: { kind: e.kind, text: e.text, category: e.category, importance: e.importance, expiresAt: e.expiresAt, conflict: e.conflict ?? null } }));
                break;
              case 'handoff':
                patch(rid, (m) => ({ ...m, handoff: { title: e.title, links: e.links, checklist: e.checklist } }));
                break;
              case 'budget':
                setSavingGlobal(e.saving);
                break;
              case 'done':
                patch(rid, (m) => ({ ...m, pending: false }));
                break;
            }
          },
          ac.signal,
        );
        patch(rid, (m) => ({ ...m, pending: false }));
        if (voice && opts.tts && full) await speak(full);
        else face.rest();
      } catch (err) {
        if ((err as Error).name === 'AbortError') return;
        const msg = err instanceof ApiError ? err.message : '연결이 끊겼습니다. 잠시 후 다시 물어봐 주세요.';
        patch(rid, (m) => ({ ...m, text: msg, pending: false }));
        face.set('alert');
        setTimeout(() => face.rest(), 2500);
      } finally {
        setBusy(false);
      }
    },
    [busy, opts.tts, patch, push],
  );

  const updateMessage = patch;
  const saving = useSavingMode();
  return { messages, send, busy, saving, updateMessage };
}
