// 대화 상태: SSE 이벤트를 메시지·얼굴 상태·승인 카드로 바꾼다.
import { refreshModes } from '@/lib/modes';
import { isEcho, voiceApprovalCheck, VOICE_REFUSAL_TEXT } from '@shared/voice';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { DialogStateDto } from '@shared/dialog';
import type { AgentTaskDto, ChatEvent, MemoryCategory, MemoryImportance, MemoryKind, SourceChip, TaskDto } from '@shared/types';
import { face } from '@/face/controller';
import { api, ApiError, streamChat } from '@/lib/api';
import { COPY } from '@/copy';
import { FOLLOW_UP_MS, lastSpokenText, speak, wakeActive, type SpeakResult } from '@/voice/speech';
import { spokenApproval, spokenText, voiceApprovable } from '@/voice/spoken';
import { matchDecision } from '@/voice/wake';
import { refreshSession } from '@/app/session';

export interface ChatMessage {
  id: string;
  role: 'user' | 'rang';
  text: string;
  sources: SourceChip[];
  approval?: TaskDto;
  memory?: { kind: MemoryKind; text: string; category?: MemoryCategory; importance?: MemoryImportance; expiresAt?: string | null; conflict?: { id: string; text: string } | null };
  handoff?: { title: string; links: SourceChip[]; checklist: string[]; lead?: string };
  /** 랭 3.0: 여러 단계 작업 카드 */
  agentTask?: AgentTaskDto;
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

const SPEAK_NOTICE: Partial<Record<SpeakResult, string>> = { 'no-voice': COPY.voice.noKoVoice, 'not-allowed': COPY.voice.ttsBlocked, failed: COPY.voice.ttsFailed };

/** onNotice: 말을 받지 못했거나 소리 내어 답하지 못한 이유(조용히 넘어가지 않게) */
export function useChat(opts: { tts: boolean; onNotice?: (msg: string) => void }) {
  const noticeRef = useRef(opts.onNotice);
  noticeRef.current = opts.onNotice;
  const say = useCallback(async (text: string, followUpMs: number) => {
    const why = SPEAK_NOTICE[await speak(text, { followUpMs })];
    if (why) noticeRef.current?.(why);
  }, []);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [busy, setBusy] = useState(false);
  // R45-03: 이어 말하기 상태(서버가 세션별로 가진 것과 같다 — 음성·화면 공용)
  const [dialog, setDialog] = useState<DialogStateDto | null>(null);
  const draftCardRef = useRef<string | null>(null);
  const loadDialog = useCallback(() => {
    api<DialogStateDto | null>('/api/dialog')
      .then((d) => {
        draftCardRef.current = d?.draft?.taskId ?? null;
        setDialog(d);
      })
      .catch(() => undefined);
  }, []);
  useEffect(loadDialog, [loadDialog]);
  // 만료 시각이 지나면 화면에서도 내린다
  useEffect(() => {
    if (!dialog) return;
    const ms = new Date(dialog.expiresAt).getTime() - Date.now();
    const t = setTimeout(() => setDialog(null), Math.max(0, ms));
    return () => clearTimeout(t);
  }, [dialog]);
  const dropDialog = useCallback(async () => {
    const prev = draftCardRef.current;
    if (prev) setMessages((ms) => ms.map((m) => (m.approval?.id === prev && m.approval.status === 'awaiting_approval' ? { ...m, approval: { ...m.approval, status: 'cancelled' } } : m)));
    draftCardRef.current = null;
    setDialog(null);
    await api('/api/dialog', { method: 'DELETE' }).catch(() => undefined);
    void refreshSession();
  }, []);
  const abortRef = useRef<AbortController | null>(null);
  // 음성으로 만든 승인 카드: 바로 다음 말로 "승인/거절"을 받을 수 있다(A1~A3, 2분 이내)
  const voiceCardRef = useRef<{ rid: string; task: TaskDto } | null>(null);
  const followUp = () => (wakeActive() ? FOLLOW_UP_MS : 0);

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
      let card: TaskDto | null = null;
      if (voice) voiceCardRef.current = null;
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
                card = e.task;
                void refreshSession();
                break;
              case 'memory_confirm':
                patch(rid, (m) => ({ ...m, memory: { kind: e.kind, text: e.text, category: e.category, importance: e.importance, expiresAt: e.expiresAt, conflict: e.conflict ?? null } }));
                break;
              case 'handoff':
                patch(rid, (m) => ({ ...m, handoff: { title: e.title, links: e.links, checklist: e.checklist, lead: e.lead } }));
                break;
              case 'agent_task':
                patch(rid, (m) => ({ ...m, agentTask: e.task }));
                break;
              case 'dialog': {
                // 초안이 바뀌면 앞 카드(서버에서 이미 취소됨)도 화면에서 취소로 보인다
                const keep = e.state?.draft?.taskId ?? null;
                const prev = draftCardRef.current;
                if (prev && prev !== keep) setMessages((ms) => ms.map((m) => (m.approval?.id === prev && m.approval.status === 'awaiting_approval' ? { ...m, approval: { ...m.approval, status: 'cancelled' } } : m)));
                draftCardRef.current = keep;
                setDialog(e.state);
                break;
              }
              case 'budget':
                setSavingGlobal(e.saving);
                break;
              case 'done':
                patch(rid, (m) => ({ ...m, pending: false }));
                // 랭 5.0(R50-04): "집중할게"·"회의 끝" 같은 말이 모드를 바꿨을 수 있다
                void refreshModes();
                break;
            }
          },
          ac.signal,
        );
        patch(rid, (m) => ({ ...m, pending: false }));
        const c = card as TaskDto | null;
        const voiceOk = !!c && voice && voiceApprovable(c, Date.now());
        if (c && voiceOk) voiceCardRef.current = { rid, task: c };
        if (voice && opts.tts && (full || c)) {
          // 화면 글은 그대로 두고, 읽을 때만 짧게. 승인 카드는 무엇을 할지 읽어 준다
          await say(c ? spokenApproval(c, voiceOk) : spokenText(full), c && voiceOk ? Math.max(followUp(), 15_000) : followUp());
        } else if (c && c.status === 'awaiting_approval') face.set('waiting');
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
    [busy, opts.tts, patch, push, say],
  );

  /** 음성 입력 처리: 방금 음성으로 만든 승인 카드에 "승인/거절"이면 그 결정을, 아니면 보통 대화로 */
  const handleVoice = useCallback(
    async (text: string) => {
      // 랭 4.1: 랭이 방금 읽은 말이 마이크로 다시 들어온 것은 버린다(승인 카드를 읽다가 "승인"이 들리는 경우)
      if (isEcho(text, lastSpokenText(), Date.now())) {
        noticeRef.current?.(VOICE_REFUSAL_TEXT.echo);
        return face.rest();
      }
      const pending = voiceCardRef.current;
      const decision = pending ? matchDecision(text) : null;
      if (!pending || !decision) {
        if (busy) return noticeRef.current?.(COPY.voice.busy);
        return send(text, true);
      }
      voiceCardRef.current = null;
      push({ id: nextId(), role: 'user', text: text.trim(), sources: [], at: Date.now() });
      let answer: string;
      const refusal =
        decision === 'approve'
          ? voiceApprovalCheck({ transcript: text, card: pending.task, now: Date.now(), pendingCards: 1, sameSession: true })
          : null;
      if (!voiceApprovable(pending.task, Date.now())) answer = COPY.voice.expired;
      else if (refusal) answer = VOICE_REFUSAL_TEXT[refusal];
      else {
        try {
          const task = await api<TaskDto>(`/api/tasks/${pending.task.id}/${decision}`, { method: 'POST', body: { via: 'voice', transcript: text.slice(0, 200) } });
          patch(pending.rid, (m) => ({ ...m, approval: task }));
          void refreshSession();
          const last = task.events.at(-1);
          answer = decision === 'reject' ? COPY.voice.rejectedSay : last && last.kind !== 'approved' ? `${COPY.voice.approvedSay} ${last.text}` : COPY.voice.approvedSay;
        } catch (e) {
          answer = e instanceof ApiError ? e.message : COPY.voice.decisionFailed;
        }
      }
      push({ id: nextId(), role: 'rang', text: answer, sources: [], at: Date.now() });
      if (opts.tts) await say(spokenText(answer), followUp());
      else face.rest();
    },
    [busy, opts.tts, patch, push, say, send],
  );

  // 카드를 승인·거절하면 이어 말하기 줄의 '승인 대기'도 같이 바뀐다
  const updateMessage = useCallback<typeof patch>(
    (id, fn) => {
      patch(id, fn);
      loadDialog();
    },
    [patch, loadDialog],
  );
  const saving = useSavingMode();
  return { messages, send, handleVoice, busy, saving, updateMessage, dialog, dropDialog };
}
