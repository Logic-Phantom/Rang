// 대화 상태: SSE 이벤트를 메시지·얼굴 상태·승인 카드로 바꾼다.
import { refreshModes } from '@/lib/modes';
import { isEcho, voiceApprovalCheck, VOICE_REFUSAL_TEXT } from '@shared/voice';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { DialogStateDto } from '@shared/dialog';
import type { AgentTaskDto, ChatEvent, MemoryCategory, MemoryImportance, MemoryKind, SourceChip, TaskDto } from '@shared/types';
import { face } from '@/face/controller';
import { api, ApiError, streamChat } from '@/lib/api';
import { COPY } from '@/copy';
import { findMacFiles, openMacFolder, type MacFile } from '@/lib/macFiles';
import { openTab } from '@/lib/openTab';
import { navigate } from '@/lib/router';
import { FOLLOW_UP_MS, lastSpokenText, speak, wakeActive, type SpeakResult } from '@/voice/speech';
import { spokenApproval, spokenText, TALK_MAX, voiceApprovable } from '@/voice/spoken';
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
  /** 이 맥에서 찾은 파일(D-93). 화면에만 있고 서버로 보내지 않는다 */
  files?: { items: MacFile[]; drive?: string };
  /** 랭 3.0: 여러 단계 작업 카드 */
  agentTask?: AgentTaskDto;
  pending?: boolean;
  /** 답을 기다리는 동안 하는 일("Claude 클라우드 · 찾는 중") */
  doing?: string;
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

/** 맥의 도우미에 묻고 답을 만든다. 맥에 없고 어디인지 말하지 않았으면 드라이브를 연다 */
async function lookInMac(e: Extract<ChatEvent, { type: 'files' }>): Promise<Pick<ChatMessage, 'text' | 'files' | 'handoff'>> {
  const C = COPY.chat;
  if (!e.query) return { text: e.folder && (await openMacFolder(e.folder)) ? C.filesFolder : C.filesOff };
  const r = await findMacFiles(e.query, e.folder, e.kind);
  if (r?.files.length) return { text: C.filesFound(r.total, r.files[0]!.name), files: { items: r.files, drive: e.drive } };
  if (!e.drive) return { text: r ? C.filesNone(e.query) : C.filesOff };
  const opened = openTab(e.drive);
  return {
    text: opened ? C.filesToDrive : C.tabBlocked,
    handoff: { title: '구글 드라이브', links: [{ label: C.filesDrive, href: e.drive }], checklist: [], lead: opened ? (r ? C.filesNone(e.query) : C.filesOff) : C.tabBlockedHow },
  };
}

let seq = 0;
const nextId = () => `m${Date.now().toString(36)}${(seq++).toString(36)}`;

const SPEAK_NOTICE: Partial<Record<SpeakResult, string>> = { 'no-voice': COPY.voice.noKoVoice, 'not-allowed': COPY.voice.ttsBlocked, failed: COPY.voice.ttsFailed };

export interface VoiceOpts {
  /** 실시간 음성으로 온 말. 다 끝날 때 아직 켜져 있어야 읽는다(도중에 끄면 글로만) */
  talk?: () => boolean;
  /** 받아쓰기: 답은 글로만 */
  quiet?: boolean;
}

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
    async (text: string, voice = false, opt: VoiceOpts & { proactive?: boolean } = {}) => {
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
      let asking = false; // Claude 의 답을 기다리는 중
      let told = false;
      let goTo: string | null = null; // 답을 다 받은 뒤에 옮겨 갈 랭의 화면
      let look: Extract<ChatEvent, { type: 'files' }> | null = null; // 이 맥에서 찾을 파일
      const aloud = () => (opt.talk ? opt.talk() : voice && opts.tts && !opt.quiet);
      if (voice) voiceCardRef.current = null;
      try {
        await streamChat(
          t,
          voice,
          (e: ChatEvent) => {
            switch (e.type) {
              case 'state':
                face.set(e.state, e.tool ?? null);
                asking = e.state === 'working' && !!e.tool?.startsWith('Claude');
                patch(rid, (m) => (m.doing === e.tool ? m : { ...m, doing: e.tool }));
                // 음성 대화에서는 화면을 안 보므로, 오래 걸릴 것을 한 번 말해 준다
                if (asking && !told && opt.talk?.()) {
                  told = true;
                  const tool = e.tool ?? null;
                  void speak(COPY.voice.talk.asking).then(() => asking && !ac.signal.aborted && face.set('working', tool));
                }
                break;
              case 'delta':
                asking = false;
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
                // "유튜브 열고 네이버도 열어줘": 카드 하나에 버튼을 모은다
                patch(rid, (m) => ({ ...m, handoff: { title: m.handoff ? `${m.handoff.title}, ${e.title}` : e.title, links: [...(m.handoff?.links ?? []), ...e.links], checklist: e.checklist, lead: e.lead } }));
                // 말로 부탁하면 누른 것이 없어 브라우저가 새 탭을 막기도 한다. 열렸다고 하지 않고 알려 준다
                if (e.open?.startsWith('/')) goTo = e.open;
                else if (e.open && !openTab(e.open)) {
                  const rest = full.replace(/[^\n]*열게(?:요)?\.\s*$/, '');
                  // 두 개가 다 막혔으면 한 번만 알린다
                  const text = rest.includes(COPY.chat.tabBlocked) ? rest.trimEnd() : `${rest}${COPY.chat.tabBlocked}`;
                  full = text;
                  patch(rid, (m) => ({ ...m, text, handoff: m.handoff && { ...m.handoff, lead: COPY.chat.tabBlockedHow } }));
                }
                break;
              case 'files':
                look = e;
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
        const want = look as Extract<ChatEvent, { type: 'files' }> | null;
        if (want) {
          patch(rid, (m) => ({ ...m, text: '', pending: true, doing: COPY.chat.filesLooking }));
          const r = await lookInMac(want);
          full = r.text;
          patch(rid, (m) => ({ ...m, ...r, doing: undefined }));
        }
        patch(rid, (m) => ({ ...m, pending: false }));
        if (goTo) navigate(goTo);
        const c = card as TaskDto | null;
        const voiceOk = !!c && voice && voiceApprovable(c, Date.now());
        if (c && voiceOk) voiceCardRef.current = { rid, task: c };
        if ((full || c) && aloud()) {
          // 화면 글은 그대로 두고, 읽을 때만 짧게. 승인 카드는 무엇을 할지 읽어 준다
          await say(c ? spokenApproval(c, voiceOk) : spokenText(full, opt.talk ? TALK_MAX : undefined), c && voiceOk ? Math.max(followUp(), 15_000) : followUp());
        } else if (c && c.status === 'awaiting_approval') face.set('waiting');
        else face.rest();
      } catch (err) {
        // 사용자가 멈춤. 받은 글까지는 남긴다
        if (ac.signal.aborted) {
          patch(rid, (m) => ({ ...m, text: m.text || (asking ? `${COPY.voice.talk.stopped} Claude 가 답을 찾으면 알림으로 보내 드립니다.` : COPY.voice.talk.stopped), pending: false }));
          return face.rest();
        }
        const msg = err instanceof ApiError ? err.message : asking ? '연결이 끊겼습니다. Claude 가 답을 찾으면 알림으로 보내 드립니다. 작업함에서도 볼 수 있습니다.' : '연결이 끊겼습니다. 잠시 후 다시 물어봐 주세요.';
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
    async (text: string, opt: VoiceOpts = {}) => {
      // 랭 4.1: 랭이 방금 읽은 말이 마이크로 다시 들어온 것은 버린다(승인 카드를 읽다가 "승인"이 들리는 경우)
      // 음성 대화는 다 읽은 뒤에 마이크를 새로 켜므로 짧은 대답("회사", "내일")은 버리지 않는다. 승인·거절은 똑같이 막고 다시 말해 달라고 한다
      const decided = !!voiceCardRef.current && !!matchDecision(text);
      if (isEcho(text, lastSpokenText(), Date.now()) && (!opt.talk || decided || text.replace(/\s/g, '').length > 6)) {
        if (opt.talk) return decided ? say(COPY.voice.talk.again, 0) : face.rest();
        noticeRef.current?.(VOICE_REFUSAL_TEXT.echo);
        return face.rest();
      }
      const pending = voiceCardRef.current;
      const decision = pending ? matchDecision(text) : null;
      if (!pending || !decision) {
        if (busy) return noticeRef.current?.(COPY.voice.busy);
        return send(text, true, opt);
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
      if (opt.talk ? opt.talk() : opts.tts && !opt.quiet) await say(spokenText(answer), followUp());
      else face.rest();
    },
    [busy, opts.tts, patch, push, say, send],
  );

  /** 답을 기다리는 것을 멈춘다. Claude 에게 맡긴 일은 이어져 답이 오면 알림으로 간다 */
  const cancel = useCallback(() => abortRef.current?.abort(), []);

  // 카드를 승인·거절하면 이어 말하기 줄의 '승인 대기'도 같이 바뀐다
  const updateMessage = useCallback<typeof patch>(
    (id, fn) => {
      patch(id, fn);
      loadDialog();
    },
    [patch, loadDialog],
  );
  const saving = useSavingMode();
  return { messages, send, cancel, handleVoice, busy, saving, updateMessage, dialog, dropDialog };
}
