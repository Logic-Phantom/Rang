// 콘솔: 왼쪽(모바일은 위) 얼굴과 큰 타이포, 오른쪽(모바일은 아래 시트) 판독값·대화·입력.
import { useEffect, useRef, useState } from 'react';
import type { Readout } from '@shared/types';
import { Message } from '@/chat/Message';
import { useChat } from '@/chat/useChat';
import { face } from '@/face/controller';
import { api } from '@/lib/api';
import { linkHandler } from '@/lib/router';
import { speechSupport, startDictation, startWakeWord, stopSpeaking, stopWakeWord, type Dictation } from '@/voice/speech';
import { FaceStage } from './FaceStage';
import type { SessionDto } from './session';

const BRIEF_KEY = 'rang.briefedOn';
const todayKst = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());

export function Console({ session }: { session: SessionDto }) {
  const { settings } = session;
  const { messages, send, busy, saving, updateMessage } = useChat({ tts: settings.tts });
  const [text, setText] = useState('');
  const [readouts, setReadouts] = useState<Readout[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [listening, setListening] = useState(false);
  const [hint, setHint] = useState('');
  const logRef = useRef<HTMLDivElement>(null);
  const dictRef = useRef<Dictation | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api<Readout[]>('/api/readouts')
      .then(setReadouts)
      .catch(() => setReadouts([]));
  }, []);

  // 선제 브리핑: 하루 첫 접속 때 랭이 먼저 요약한다
  useEffect(() => {
    if (localStorage.getItem(BRIEF_KEY) === todayKst()) return;
    const t = setTimeout(() => {
      localStorage.setItem(BRIEF_KEY, todayKst());
      void send('오늘 브리핑', false, { proactive: true });
    }, 1600);
    return () => clearTimeout(t);
    // 처음 한 번만
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages]);

  // 호출어: 설정에서 켰을 때만 상시 듣는다
  useEffect(() => {
    if (!settings.wakeWord) return;
    const ok = startWakeWord((cmd) => void send(cmd, true));
    if (!ok) setHint('이 브라우저는 호출어 듣기를 지원하지 않습니다. 마이크 버튼을 길게 누르세요.');
    return () => stopWakeWord();
  }, [settings.wakeWord, send]);

  const beginTalk = () => {
    if (dictRef.current) return;
    stopSpeaking();
    setHint('');
    setListening(true);
    face.set('listening');
    dictRef.current = startDictation({
      onInterim: (t) => setText(t),
      onFinal: (t) => {
        setText('');
        void send(t, true);
      },
      onError: (msg) => {
        setHint(msg);
        face.rest();
      },
    });
    if (!dictRef.current) {
      setListening(false);
      face.rest();
    }
  };
  const endTalk = () => {
    setListening(false);
    dictRef.current?.stop();
    dictRef.current = null;
    if (!busy) setTimeout(() => face.current() === 'listening' && face.rest(), 600);
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const t = text;
    setText('');
    void send(t, false);
  };

  return (
    <main className="console">
      <FaceStage back="오늘, 무엇을" front="대신할까요" sub={saving ? '절약 모드 — 규칙 기반 응답 우선' : '랭 — 나를 아는 비서'} />
      <section className="panel" data-expanded={expanded} aria-label="랭과 대화">
        <button className="grabber" type="button" aria-label={expanded ? '대화 접기' : '대화 펼치기'} aria-expanded={expanded} onClick={() => setExpanded((v) => !v)} />
        <div className="readouts mono" aria-label="오늘 판독값">
          {readouts.map((r) => (
            <a key={r.key} className="readout" data-state={r.state} href={r.href ?? '#'} onClick={r.href?.startsWith('/') ? linkHandler : undefined} target={r.href && !r.href.startsWith('/') ? '_blank' : undefined} rel="noopener noreferrer">
              <span>{r.label}</span>
              <b>{r.value}</b>
            </a>
          ))}
          {saving && (
            <span className="readout">
              <span>모드</span>
              <b>절약</b>
            </span>
          )}
        </div>
        <div className="log" ref={logRef} aria-live="polite">
          {messages.length === 0 && (
            <p className="hint mono">
              “오늘 뭐 챙겨야 해?” “고정비 왜 늘었어?” “내일 7시에 우산 챙기라고 알려줘” — 글로 쓰거나 마이크를 길게 누르세요.
            </p>
          )}
          {messages.map((m) => (
            <Message
              key={m.id}
              m={m}
              onUpdate={(fn) => updateMessage(m.id, fn)}
              onEdit={(t) => {
                setText(t);
                inputRef.current?.focus();
              }}
            />
          ))}
        </div>
        <form className="composer" onSubmit={submit}>
          <button
            className="mic"
            type="button"
            aria-label="누르고 있는 동안 말하기"
            aria-pressed={listening}
            disabled={!speechSupport.stt() && !speechSupport.record()}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              beginTalk();
            }}
            onPointerUp={endTalk}
            onPointerCancel={endTalk}
            onKeyDown={(e) => {
              if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
                e.preventDefault();
                beginTalk();
              }
            }}
            onKeyUp={(e) => {
              if (e.key === ' ' || e.key === 'Enter') endTalk();
            }}
            onContextMenu={(e) => e.preventDefault()}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <rect x="9" y="3" width="6" height="11" />
              <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
            </svg>
          </button>
          <label className="sr-only" htmlFor="ask">
            랭에게 묻기
          </label>
          <input id="ask" ref={inputRef} value={text} onChange={(e) => setText(e.target.value)} placeholder={listening ? '듣고 있어요…' : '랭에게 묻기'} autoComplete="off" enterKeyHint="send" />
          <a className="mic tasks-shortcut" href="/tasks" onClick={linkHandler} aria-label={`작업함${session.pendingApprovals ? `, 승인 대기 ${session.pendingApprovals}건` : ''}`}>
            <span className="mono">{session.pendingApprovals > 0 ? session.pendingApprovals : '작업'}</span>
          </a>
        </form>
        {hint && <p className="hint mono" role="status">{hint}</p>}
      </section>
    </main>
  );
}
