// 콘솔: 왼쪽 7열(인사 → 두상 → 판독값 한 줄), 오른쪽 5열 대화(입력창은 패널 맨 아래 고정).
// 휴대폰: 인사 → 두상(40vh) → 판독값 가로 스크롤 → 대화 시트(기본은 최근 메시지 1개) → 하단 고정 입력.
import { FRESH_LABEL, freshLine } from '@shared/freshness';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { HEALTH_STATE_LABEL, type AgentOverviewDto, type Readout } from '@shared/types';
import type { DialogStateDto } from '@shared/dialog';
import type { LifeOverviewDto } from '@shared/life';
import { COPY } from '@/copy';
import { Message } from '@/chat/Message';
import { useChat } from '@/chat/useChat';
import { face, useFaceQr, useFaceState } from '@/face/controller';
import { draft, publicLabel } from '@/live/draft';
import { kstHour } from '@/lib/time';
import { api } from '@/lib/api';
import { takeHandoff } from '@/lib/composeHandoff';
import { linkHandler } from '@/lib/router';
import { pauseWake, resumeWake, reviveWake, speechSupport, startDictation, startWakeWord, stopSpeaking, stopWakeWord, type Dictation, type WakeStatus } from '@/voice/speech';
import { startTalk, talkSupported, type Talk, type TalkPhase } from '@/voice/talk';
import { isTalkStart } from '@/voice/wake';
import { modePolicyNow } from '@/lib/modes';
import { FaceStage } from './FaceStage';
import { fmtLeft, usePoll, useSecondsLeft } from './pairing';
import { patchSettings, type SessionDto } from './session';

const TodayPeek = lazy(() => import('./TodayPeek'));

const fmtKstShort = (iso: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));

const HANDOFF_OWNER = 'handoff';
const HANDOFF_MS = 60_000;

const BRIEF_KEY = 'rang.briefedOn';
const todayKst = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());

export function Console({ session }: { session: SessionDto }) {
  const { settings } = session;
  const [hint, setHint] = useState('');
  const { messages, send, cancel, handleVoice, busy, updateMessage, dialog, dropDialog } = useChat({ tts: settings.tts, onNotice: setHint });
  // 오늘 화면 등에서 넘긴 문장은 입력창에만 채운다(자동 전송 없음)
  const [text, setText] = useState(() => takeHandoff() ?? '');
  const [readouts, setReadouts] = useState<Readout[] | null>(null);
  const { state, tool } = useFaceState();
  const greetRef = useRef<HTMLHeadingElement>(null);
  const readoutsRef = useRef<HTMLDivElement>(null);
  const runRef = useRef<HTMLSpanElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [listening, setListening] = useState(false);
  const [wake, setWake] = useState<WakeStatus>('off');
  // 호출어 듣기는 한 번만 켜고, 최신 처리 함수는 ref 로 넘긴다(대화할 때마다 인식기를 껐다 켜지 않게)
  const voiceRef = useRef(handleVoice);
  voiceRef.current = handleVoice;
  const logRef = useRef<HTMLDivElement>(null);
  const dictRef = useRef<Dictation | null>(null);
  const talkSeq = useRef(0);
  // 실시간 음성: 켜 두면 듣기 → 소리 내어 답하기 → 다시 듣기. 끄면 글로만
  const [talk, setTalk] = useState<{ phase: TalkPhase; heard: string } | null>(null);
  const talkRef = useRef<Talk | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api<Readout[]>('/api/readouts')
      .then(setReadouts)
      .catch(() => setReadouts([]));
  }, []);

  // 랭 3.0: 진행 중 작업·확인 필요·제안·시스템 이상(DB 만 읽는다). 대화가 끝날 때마다 다시 본다
  const [overview, setOverview] = useState<AgentOverviewDto | null>(null);
  useEffect(() => {
    if (busy) return;
    api<AgentOverviewDto>('/api/agent/overview')
      .then(setOverview)
      .catch(() => setOverview(null));
  }, [busy]);

  // 랭 4.0: 생활 정보(Inbox 확인 대기·오늘·내일 마감). 없으면 칸을 만들지 않는다
  const [life, setLife] = useState<LifeOverviewDto | null>(null);
  useEffect(() => {
    if (busy) return;
    api<LifeOverviewDto>('/api/life/overview')
      .then(setLife)
      .catch(() => setLife(null));
  }, [busy]);

  // 선제 브리핑: 하루 첫 접속 때 랭이 먼저 요약한다
  useEffect(() => {
    if (localStorage.getItem(BRIEF_KEY) === todayKst()) return;
    const t = setTimeout(() => {
      localStorage.setItem(BRIEF_KEY, todayKst());
      void send(COPY.proactive, false, { proactive: true });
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
    const ok = startWakeWord({
      onCommand: (cmd) => {
        setHint('');
        if (isTalkStart(cmd)) return openTalkRef.current();
        void voiceRef.current(cmd);
      },
      onStatus: (s) => {
        setWake(s);
        if (s === 'blocked') setHint(COPY.voice.blocked);
        if (s === 'unstable') setHint(COPY.voice.unstable);
        if (s === 'listening') setHint((h) => (h === COPY.voice.blocked || h === COPY.voice.unstable ? '' : h));
      },
    });
    if (!ok) setHint(COPY.chat.noWake);
    return () => stopWakeWord();
  }, [settings.wakeWord]);

  // 꺼져 있으면 불러도 아무 반응이 없는 것처럼 보이므로, 상태를 늘 보여 주고 여기서 바로 켠다
  const wakeStalled = settings.wakeWord && (wake === 'blocked' || wake === 'unstable');
  const toggleWake = async () => {
    if (wakeStalled) return reviveWake();
    const next = !settings.wakeWord;
    setHint('');
    patchSettings({ wakeWord: next });
    try {
      await api('/api/settings', { method: 'PUT', body: { wakeWord: next } });
    } catch (e) {
      patchSettings({ wakeWord: !next });
      setHint((e as Error).message);
    }
  };

  const openTalk = () => {
    if (talkRef.current) return;
    dictRef.current?.cancel();
    stopSpeaking();
    pauseWake(); // 인식기는 한 번에 하나만. 끝나면 호출어 듣기로 돌아간다
    setHint(modePolicyNow().tts ? '' : COPY.voice.talk.muted);
    let on = true;
    const t = startTalk({
      onHeard: (heard) => setTalk({ phase: 'hearing', heard }),
      onSay: (said) => voiceRef.current(said, { talk: talkIsOn(t) }),
      onInterrupt: cancel,
      onPhase: (phase) => {
        setTalk({ phase, heard: '' });
        if (phase === 'hearing') face.set('listening');
      },
      onEnd: (why) => {
        on = false;
        talkRef.current = null;
        setTalk(null);
        setHint(COPY.voice.talk.end[why]);
        if (face.current() === 'listening') face.rest();
        resumeWake();
      },
    });
    if (t && on) talkRef.current = t;
    else if (!t) resumeWake();
  };
  const openTalkRef = useRef(openTalk);
  openTalkRef.current = openTalk;
  /** 끄면 읽던 말은 멈추지만, 기다리던 답은 이어서 글로 온다 */
  const closeTalk = () => {
    talkRef.current?.stop();
    stopSpeaking();
  };
  /** 이 대화가 아직 켜져 있나(껐다 다시 켰으면 앞 대화의 답은 읽지 않는다) */
  const talkIsOn = (t: Talk | null) => () => !!t && talkRef.current === t;
  /** 글·버튼으로 묻기. 실시간 음성이 켜져 있으면 답을 소리로도 읽는다 */
  const ask = (q: string) => {
    const t = talkRef.current;
    if (t) void t.during(() => send(q, false, { talk: talkIsOn(t) }));
    else void send(q, false);
  };
  useEffect(() => () => talkRef.current?.stop(), []);

  const beginTalk = () => {
    if (dictRef.current || talkRef.current) return;
    stopSpeaking();
    pauseWake();
    setHint('');
    setListening(true);
    face.set('listening');
    const seq = ++talkSeq.current;
    dictRef.current = startDictation({
      onInterim: (t) => setText(t),
      onFinal: (t) => {
        setText('');
        void voiceRef.current(t, { quiet: true });
      },
      onError: (msg) => {
        setHint(msg);
        face.rest();
      },
      // 받아쓰기 인식기가 완전히 끝난 뒤에 호출어 듣기를 다시 켠다(인식기는 한 번에 하나만)
      // 브라우저가 스스로 끝낸 경우에도 "듣는 중" 표시를 푼다
      onEnd: () => {
        resumeWake();
        if (seq !== talkSeq.current) return; // 그새 다시 말하기 시작했으면 새 것을 건드리지 않는다
        dictRef.current = null;
        setListening(false);
        if (face.current() === 'listening') face.rest();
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

  // R50-06 두상 조작: 탭 = 말하기 시작/끝(말하는 중이면 음성 중단), 이중 탭 = 작업 요약, 길게 누르기 = 누르는 동안 말하기, 아래로 당기기 = 브리핑
  // 화면을 떠나면 받아쓰기(마이크)를 놓는다
  useEffect(
    () => () => {
      dictRef.current?.stop();
      dictRef.current = null;
    },
    [],
  );
  const faceTap = () => {
    // 음성 대화 중에는 끼어들기. 듣는 중이면 그대로 둔다(끝내기는 버튼으로)
    if (talkRef.current) return talkRef.current.interrupt();
    if (face.current() === 'speaking' || (typeof speechSynthesis !== 'undefined' && speechSynthesis.speaking)) {
      stopSpeaking();
      face.rest();
      return;
    }
    if (dictRef.current) endTalk();
    else beginTalk();
  };
  const askSummary = () => ask(COPY.gesture.summaryAsk);
  const askBriefing = () => ask(COPY.gesture.briefingAsk);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const t = text;
    setText('');
    ask(t);
  };

  // 살아 있는 화면: 인사는 글리프에서 풀려 나오고, 판독값은 커서가 한 칸씩 테두리를 그으며 놓는다
  useEffect(() => {
    if (greetRef.current) draft.decode(greetRef.current, greetRef.current.textContent ?? '', 640);
  }, []);
  useEffect(() => {
    if (!readouts || !readoutsRef.current) return;
    readoutsRef.current.querySelectorAll('.readout').forEach((el) => draft.build(el));
  }, [readouts]);
  useEffect(() => {
    if ((state === 'working' || state === 'searching') && tool && runRef.current) draft.mark('tool', runRef.current, COPY.chat.running(publicLabel(tool)));
    else draft.unmark('tool');
  }, [state, tool]);
  useEffect(() => () => draft.unmark('tool'), []);

  // 휴대폰으로 이어서: 두상 탭 → 확인 없이 바로 1회용 QR(본인 화면). 60초 뒤 자동 복귀, 닫으면 그 요청을 즉시 무효로.
  const [handoff, setHandoff] = useState<{ id: string; expiresAt: string } | null>(null);
  const qr = useFaceQr();
  const handoffLeft = useSecondsLeft(handoff?.expiresAt ?? null);
  const startHandoff = async () => {
    if (handoff) return;
    try {
      const d = await api<{ id: string; url: string; ttlSeconds: number }>('/api/pair/handoff', { method: 'POST' });
      setHandoff({ id: d.id, expiresAt: new Date(Date.now() + d.ttlSeconds * 1000).toISOString() });
      setHint(COPY.pair.handoffHint);
      face.qr(d.url, { holdMs: HANDOFF_MS, owner: HANDOFF_OWNER });
    } catch {
      setHint(COPY.pair.handoffFailed);
    }
  };
  // QR 이 닫히면(탭·닫기·60초·다른 QR) 서버에서도 바로 무효로 만든다
  useEffect(() => {
    if (handoff && qr.owner !== HANDOFF_OWNER) {
      void api(`/api/pair/${handoff.id}/cancel`, { method: 'POST' }).catch(() => undefined);
      setHandoff(null);
      setHint((h) => (h === COPY.pair.handoffHint ? '' : h));
    }
  }, [handoff, qr.owner]);
  usePoll(handoff !== null, async () => {
    if (!handoff) return;
    const d = await api<{ status: string }>(`/api/pair/${handoff.id}`);
    if (d.status === 'consumed') {
      setHandoff(null);
      face.qrHide(HANDOFF_OWNER);
      setHint(COPY.pair.handoffUsed);
    }
  });
  useEffect(() => () => face.qrHide(), []);

  // 메시지 링크 → 얼굴 QR(30초). 휴대폰에서 대화 시트를 끝까지 올려 두상이 작은 아이콘이면 시트를 내려 큰 무대로 보여 준다
  const showMessageQr = (url: string) => {
    setExpanded(false);
    face.qr(url, { holdMs: 30_000, owner: 'message' });
  };

  const list = readouts ?? [];
  const okCount = list.filter((r) => r.state === 'ok').length;
  const headline = COPY.headline({ alerts: session.alerts.length, approvals: session.pendingApprovals, readoutsOk: okCount, readoutsTotal: list.length });
  const latest = messages.length ? messages[messages.length - 1]!.id : null;

  return (
    <main className="console" data-expanded={expanded}>
      <section className="console-left">
        <div className="greet">
          <h1 ref={greetRef} className="g1 rise" style={{ '--i': 0 } as React.CSSProperties}>
            {COPY.greeting(kstHour())}
          </h1>
          <p className="g2 rise" style={{ '--i': 1 } as React.CSSProperties}>
            {readouts === null ? '\u00a0' : headline}
          </p>
        </div>
        <FaceStage
          className="console-face"
          frame={[0, 0.02, 1.08]}
          onTap={faceTap}
          gestures={{ onDouble: askSummary, onLongStart: beginTalk, onLongEnd: () => endTalk(), onPull: askBriefing }}
          qrCaption={handoff ? COPY.pair.handoffLeft(fmtLeft(handoffLeft)) : undefined}
        />
        <div className="face-actions mono" role="group" aria-label={COPY.gesture.label}>

          <button type="button" aria-pressed={listening} onClick={faceTap} title={COPY.gesture.tapTip}>
            {listening ? COPY.gesture.stopTalk : COPY.gesture.talk}
          </button>
          {speechSupport.stt() && (
            <button type="button" aria-pressed={settings.wakeWord && !wakeStalled} onClick={() => void toggleWake()} title={COPY.voice.toggleTip}>
              {COPY.voice.toggle[!settings.wakeWord ? 'off' : wakeStalled ? 'stalled' : 'on']}
            </button>
          )}
          <button type="button" onClick={askSummary} title={COPY.gesture.doubleTip}>
            {COPY.gesture.summary}
          </button>
          <button type="button" onClick={askBriefing} title={COPY.gesture.pullTip}>
            {COPY.gesture.briefing}
          </button>
          <button type="button" onClick={() => face.front()} title={COPY.gesture.frontTip}>
            {COPY.gesture.front}
          </button>
          <button type="button" onClick={() => void startHandoff()}>
            {COPY.gesture.qr}
          </button>
        </div>
        <div className="readouts mono" ref={readoutsRef} aria-label={COPY.chat.readouts}>
          {(state === 'working' || state === 'searching') && tool && (
            <span className="readout readout-run" ref={runRef}>
              <span className="r-label">{COPY.state[state]}</span>
              <b className="r-value">{publicLabel(tool)}</b>
              <span className="r-delta">{COPY.stateSr[state]}</span>
            </span>
          )}
          {[...agentReadouts(overview), ...lifeReadouts(life)].map((r) => (
            <a key={r.key} className="readout" data-state={r.state} href={r.href} onClick={linkHandler} title={r.title}>
              <span className="r-label">{r.label}</span>
              <b className="r-value">{r.value}</b>
              <span className="r-delta">{r.delta}</span>
            </a>
          ))}
          {list.map((r) => (
            <a
              key={r.key}
              className="readout"
              data-state={r.state}
              href={r.href ?? '#'}
              onClick={r.href?.startsWith('/') ? linkHandler : undefined}
              target={r.href && !r.href.startsWith('/') ? '_blank' : undefined}
              rel="noopener noreferrer"
              title={r.freshness ? freshLine(r.freshness, fmtKstShort) : undefined}
            >
              <span className="r-label">{r.label}</span>
              <b className="r-value">{r.value}</b>
              <span className="r-delta">{r.freshness && r.freshness.state !== 'fresh' ? FRESH_LABEL[r.freshness.state] : COPY.readoutState[r.state]}</span>
            </a>
          ))}
        </div>
      </section>
      <section className="panel" aria-label={COPY.chat.panel}>
        <button className="grabber" type="button" aria-label={expanded ? COPY.chat.sheetClose : COPY.chat.sheetOpen} aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          <span aria-hidden="true" />
        </button>
        <Suspense fallback={null}>
          <TodayPeek />
        </Suspense>
        <div className="log" ref={logRef} aria-live="polite" aria-label={COPY.chat.log}>
          {messages.length === 0 && (
            <div className="examples">
              <p className="mono label">{COPY.chat.examplesTitle}</p>
              {COPY.chat.examples.map((q) => (
                <button key={q} className="example" type="button" onClick={() => ask(q)}>
                  {q} <span aria-hidden="true">↵</span>
                </button>
              ))}
            </div>
          )}
          {messages.map((m) => (
            <Message
              key={m.id}
              m={m}
              latest={m.id === latest}
              onUpdate={(fn) => updateMessage(m.id, fn)}
              onQr={showMessageQr}
              onEdit={(t) => {
                setText(t);
                inputRef.current?.focus();
              }}
            />
          ))}
        </div>
        {hint && (
          <p className="hint mono" role="status">
            {hint}
          </p>
        )}
        {dialog && <DialogBar state={dialog} onDrop={dropDialog} />}
        {talkSupported() && (
          <div className="dialog-bar talk-bar" data-phase={talk?.phase ?? 'off'}>
            <button type="button" className="switch" role="switch" aria-checked={!!talk} title={COPY.voice.talk.tip} onClick={talk ? closeTalk : openTalk}>
              <span className="switch-track" aria-hidden="true" />
              {COPY.voice.talk.name}
            </button>
            <span className="dialog-line">
              <span className={talk?.heard ? 'sr-only' : undefined} role="status">
                {COPY.voice.talk[talk?.phase ?? 'off']}
              </span>
              {talk?.heard && <span>{talk.heard}</span>}
            </span>
            {talk?.phase === 'answering' && (
              <button type="button" className="btn btn-text btn-sm" onClick={() => talkRef.current?.interrupt()}>
                {COPY.voice.talk.interrupt}
              </button>
            )}
          </div>
        )}
        <form className="composer" onSubmit={submit}>
          <button
            className="mic"
            type="button"
            aria-label={COPY.chat.mic}
            aria-pressed={listening}
            disabled={!!talk || (!speechSupport.stt() && !speechSupport.record())}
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
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <rect x="9" y="3" width="6" height="11" />
              <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
            </svg>
          </button>
          <label className="sr-only" htmlFor="ask">
            {COPY.chat.ask}
          </label>
          <input id="ask" ref={inputRef} value={text} onChange={(e) => setText(e.target.value)} placeholder={listening ? COPY.chat.askListening : wake === 'listening' || wake === 'armed' || wake === 'followUp' ? COPY.voice.placeholder[wake] : COPY.chat.ask} autoComplete="off" enterKeyHint="send" />
          <button className="send mono" type="submit" aria-label={COPY.chat.send} disabled={!text.trim() || busy}>
            ↵
          </button>
        </form>
      </section>
    </main>
  );
}

/** 콘솔 판독값 줄에 붙는 3.0 요약(있을 때만). 얼굴·대화 배치는 건드리지 않는다 */
function lifeReadouts(o: LifeOverviewDto | null) {
  if (!o) return [];
  const inbox = o.inboxNew + o.inboxNeedsConfirm;
  if (!inbox && !o.today.length && !o.priceReached) return [];
  const first = o.today[0];
  return [
    {
      key: 'life',
      label: COPY.life.consoleTitle,
      value: String(o.today.length || inbox),
      delta: first ? first.title.slice(0, 14) : COPY.life.consoleInbox(o.inboxNew, o.inboxNeedsConfirm),
      href: '/life',
      title: [COPY.life.consoleInbox(o.inboxNew, o.inboxNeedsConfirm), ...o.today.map((u) => `${u.title} ${u.label}`)].join(' · '),
      state: (o.inboxNeedsConfirm || o.today.length ? 'stale' : 'ok') as 'ok' | 'stale',
    },
  ];
}

function agentReadouts(o: AgentOverviewDto | null) {
  if (!o) return [];
  const C = COPY.console3;
  const out: { key: string; label: string; value: string; delta: string; href: string; title: string; state: 'ok' | 'stale' }[] = [];
  const run = o.running[0];
  if (run) out.push({ key: 'a3-run', label: C.running, value: `${run.currentStep}/${run.totalSteps}`, delta: o.running.length > 1 ? `+${o.running.length - 1}` : COPY.agent.filters.running, href: '/tasks', title: run.title, state: 'ok' });
  if (o.waiting.length) out.push({ key: 'a3-wait', label: C.waiting, value: String(o.waiting.length), delta: COPY.agent.filters.waiting, href: '/tasks', title: o.waiting[0]!.reason ?? o.waiting[0]!.title, state: 'stale' });
  if (o.suggestion) out.push({ key: 'a3-sug', label: C.suggestion, value: '1', delta: o.suggestion.title.slice(0, 14), href: '/tasks', title: `${o.suggestion.title} · ${o.suggestion.reason}`, state: 'ok' });
  if (o.system.overall === 'error' || o.system.overall === 'disconnected' || o.system.overall === 'degraded') out.push({ key: 'a3-sys', label: C.system, value: HEALTH_STATE_LABEL[o.system.overall], delta: String(o.system.issues.length), href: '/settings#system', title: o.system.issues.join(' · '), state: 'stale' });
  return out;
}

/** R45-03: 지금 이어 가는 대화(고른 일정·초안). 음성으로 바꾼 초안도 같은 줄에 보인다 */
function DialogBar({ state, onDrop }: { state: DialogStateDto; onDrop: () => void }) {
  const sel = state.list.find((x) => x.ref === (state.draft?.ref ?? state.selectedRef));
  const fmt = (iso: string) => new Date(new Date(iso).getTime() + 9 * 3_600_000).toISOString().slice(5, 16).replace('-', '/').replace('T', ' ');
  const line = state.draft?.tool === 'calendar_delete' && sel
    ? COPY.chat.dialogDelete(sel.title)
    : state.draft && sel
    ? COPY.chat.dialogDraft(sel.title, `${state.draft.start ? fmt(state.draft.start) : fmt(sel.start)}${state.draft.remindBeforeMin != null ? ` · ${state.draft.remindBeforeMin >= 60 && state.draft.remindBeforeMin % 60 === 0 ? `${state.draft.remindBeforeMin / 60}시간` : `${state.draft.remindBeforeMin}분`} 전 알림` : ''}`)
    : sel
      ? COPY.chat.dialogPicked(sel.title)
      : COPY.chat.dialogList(state.list.length);
  return (
    <div className="dialog-bar" role="status" aria-live="polite">
      <span className="mono dialog-tag">{COPY.chat.dialogLabel}</span>
      <span className="dialog-line">{line}</span>
      {(state.draft || state.selectedRef) && (
        <button type="button" className="btn btn-text btn-sm" onClick={onDrop}>
          {COPY.chat.dialogCancel}
        </button>
      )}
    </div>
  );
}
