// 실시간 음성: 마이크 버튼을 켜 두는 동안 듣기 → 소리 내어 답하기 → 다시 듣기를 이어 간다(DECISIONS D-79). 끄면 답은 글로만 온다.
// - 말이 끝난 것은 "잠깐 조용함"으로 안다. 덜 끝난 말("오늘 7시에") 뒤에는 더 기다린다(pause.ts, D-89). 인식기가 중간에 끝나도(안드로이드는 한 마디마다 끝난다) 이어 붙인다.
// - 휴대폰은 답하는 동안 마이크를 놓는다(iOS 는 읽기와 인식을 겹치면 다음부터 듣지 못한다). 끼어들기는 화면 누르기로.
//   컴퓨터는 답하는 동안 "잠깐·그만·멈춰"만 듣는다. 스피커 소리를 말로 잘못 받지 않게 다른 말은 버린다.
// - 브라우저 음성 인식이 없거나 막히면 녹음해서 서버 인식(/api/voice/stt)으로 받는다.
// - 5분 동안 아무 말이 없으면 스스로 꺼서 마이크를 놓는다.
import { face } from '@/face/controller';
import { getCsrf } from '@/lib/api';
import { lastSpokenText, primeSpeech, recognitionCtor, speechSupport, stopSpeaking, type RecognitionLike } from './speech';
import { continueSaid, quietAfter } from './pause';
import { heardStop, isNoiseText, isTalkEnd, joinResults } from './wake';

export type TalkPhase = 'hearing' | 'answering';
/** user: 버튼, said: "대화 끝", idle: 오래 조용함, blocked: 마이크 못 씀, unstable: 인식이 계속 끊김 */
export type TalkEnd = 'user' | 'said' | 'idle' | 'blocked' | 'unstable';
export interface TalkHandlers {
  /** 지금까지 들은 말(화면 표시용) */
  onHeard: (text: string) => void;
  /** 한 마디가 끝났다. 답을 다 읽으면 끝나는 Promise 를 돌려준다 */
  onSay: (text: string) => Promise<unknown> | undefined;
  /** 답을 기다리거나 읽는 중에 멈추라고 했다 */
  onInterrupt: () => void;
  onPhase: (p: TalkPhase) => void;
  onEnd: (why: TalkEnd) => void;
}
export interface Talk {
  stop(): void;
  /** 답을 멈추고 바로 듣는다 */
  interrupt(): void;
  /** 글로 쓴 질문처럼 말이 아닌 일도 같은 차례로 처리한다(답을 읽는 동안 마이크를 놓는다) */
  during(job: () => Promise<unknown> | undefined): Promise<void>;
}

const RELISTEN_MS = 300; // 앞 인식기가 완전히 끝나고, 스피커 끝소리가 지나가게
export const TALK_IDLE_MS = 5 * 60_000;
const MAX_FAILS = 5;
const MAX_HEARD = 500;

const isPhone = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
export const talkSupported = () => speechSupport.stt() || speechSupport.record();

/** 누른 순간에 불러야 한다(소리 허용). 지원하지 않으면 null */
export function startTalk(h: TalkHandlers): Talk | null {
  if (!talkSupported()) return null;
  const Ctor = recognitionCtor();
  const canCutIn = !isPhone();
  let live = true;
  let answering = false;
  let rec: RecognitionLike | null = null;
  let recorder: RecorderEar | null = null;
  let carry = ''; // 앞 인식기가 끝나기 전에 들은 말
  let heard = '';
  let fails = 0;
  const timers: { quiet?: ReturnType<typeof setTimeout>; idle?: ReturnType<typeof setTimeout>; retry?: ReturnType<typeof setTimeout> } = {};
  let lock: { release(): Promise<void> } | null = null;

  const holdScreen = () => {
    const w = (navigator as { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock;
    void w?.request('screen').then(
      (l) => (live ? (lock = l) : void l.release()),
      () => undefined,
    );
  };
  const drop = () => {
    clearTimeout(timers.retry);
    const r = rec;
    rec = null;
    r?.abort();
    recorder?.pause();
  };
  const end = (why: TalkEnd) => {
    if (!live) return;
    live = false;
    clearTimeout(timers.quiet);
    clearTimeout(timers.idle);
    drop();
    recorder?.close();
    document.removeEventListener('visibilitychange', onVisible);
    void lock?.release().catch(() => undefined);
    h.onEnd(why);
  };
  const waitQuietly = () => {
    clearTimeout(timers.idle);
    timers.idle = setTimeout(() => end('idle'), TALK_IDLE_MS);
  };
  const listenSoon = (ms: number) => {
    clearTimeout(timers.retry);
    timers.retry = setTimeout(listen, ms);
  };
  /** 브라우저 인식이 안 되면 녹음으로 바꾼다. 그것도 안 되면 끝낸다 */
  const toRecorder = () => {
    if (recorder || !speechSupport.record()) return end('unstable');
    recorder = recorderEar({ onVoice: () => clearTimeout(timers.idle), onQuiet: waitQuietly, onText: (t) => void turn(t), onFail: end });
    listen();
  };

  const turn = async (text: string) => {
    clearTimeout(timers.quiet);
    clearTimeout(timers.idle);
    carry = heard = '';
    const said = text.trim();
    if (!live || answering || !said) return;
    if (isTalkEnd(said)) return end('said');
    return during(() => h.onSay(said));
  };
  const during = async (job: () => Promise<unknown> | undefined) => {
    if (!live || answering) return;
    clearTimeout(timers.quiet);
    clearTimeout(timers.idle);
    carry = heard = '';
    answering = true;
    drop();
    h.onPhase('answering');
    if (canCutIn) listenSoon(RELISTEN_MS);
    try {
      await job();
    } catch {
      /* 이유는 대화창에 보인다. 대화는 이어 간다 */
    }
    if (!live) return;
    answering = false;
    drop();
    h.onPhase('hearing');
    waitQuietly();
    listenSoon(RELISTEN_MS);
  };
  const interrupt = () => {
    if (!live || !answering) return;
    stopSpeaking();
    h.onInterrupt();
  };

  function listen() {
    if (!live || rec || document.visibilityState !== 'visible' || (answering && !canCutIn)) return;
    if (recorder) return answering ? undefined : void recorder.resume();
    if (!Ctor) return toRecorder();
    const r = new Ctor();
    r.lang = 'ko-KR';
    r.continuous = true;
    r.interimResults = true;
    const startedAt = Date.now();
    let errored = false;
    let gotAny = false;
    r.onresult = (e) => {
      if (rec !== r) return;
      gotAny = true;
      fails = 0;
      const now = joinResults(Array.from(e.results, (x) => x[0]!.transcript)).trim();
      if (answering) {
        const said = lastSpokenText();
        if (heardStop(now, said && Date.now() - said.endedAt < 3000 ? said.text : '')) interrupt();
        return;
      }
      heard = continueSaid(carry, now);
      if (!heard) return;
      h.onHeard(heard);
      clearTimeout(timers.idle);
      clearTimeout(timers.quiet);
      if (heard.length >= MAX_HEARD) return void turn(heard);
      timers.quiet = setTimeout(() => void turn(heard), quietAfter(heard, e.results[e.results.length - 1]!.isFinal));
    };
    r.onerror = (e) => {
      if (rec !== r) return;
      if (e.error === 'not-allowed' || e.error === 'audio-capture') return end('blocked');
      if (e.error === 'service-not-allowed' || e.error === 'language-not-supported') {
        rec = null;
        return toRecorder();
      }
      if (e.error !== 'no-speech' && e.error !== 'aborted') errored = true;
    };
    r.onend = () => {
      if (rec !== r) return;
      rec = null;
      carry = heard;
      // 시작하자마자 끝나기를 되풀이하는 것도 실패로 센다(헛돌지 않게)
      if (errored || (!gotAny && Date.now() - startedAt < 1000)) fails++;
      else fails = 0;
      if (fails >= MAX_FAILS) return toRecorder();
      listenSoon(fails ? Math.min(8000, 500 * 2 ** fails) : RELISTEN_MS);
    };
    rec = r;
    try {
      r.start();
    } catch {
      errored = true;
      r.onend?.();
    }
  }
  function onVisible() {
    if (document.visibilityState === 'visible') {
      holdScreen();
      listen();
    } else drop();
  }

  primeSpeech();
  holdScreen();
  document.addEventListener('visibilitychange', onVisible);
  h.onPhase('hearing');
  waitQuietly();
  listen();
  return { stop: () => end('user'), interrupt, during };
}

// ---------------- 녹음으로 듣기 ----------------
interface RecorderEar {
  resume(): Promise<void>;
  pause(): void;
  close(): void;
}
const STEP_MS = 50;
const SPOKEN_MS = 200; // 이만큼 소리가 나야 말로 본다
const PAUSE_MS = 2200; // 말한 뒤 이만큼 조용하면 끝. 녹음은 무슨 말인지 모르므로 넉넉히 기다린다
const CLIP_MAX_MS = 30_000;
const CLIP_RENEW_MS = 8_000; // 조용한 녹음은 버리고 새로 시작한다

function recorderEar(on: { onVoice: () => void; onQuiet: () => void; onText: (t: string) => void; onFail: (why: 'blocked' | 'unstable') => void }): RecorderEar {
  let stream: MediaStream | null = null;
  let ctx: AudioContext | null = null;
  let level = () => 0;
  let wanted = false;
  let closed = false;
  let opening = false;
  let floor = 0.005;
  let fails = 0;
  let halt: () => void = () => undefined;

  const upload = async (clip: Blob) => {
    let text = '';
    try {
      const res = await fetch('/api/voice/stt', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': clip.type || 'audio/webm', 'x-csrf-token': getCsrf() }, body: clip });
      const body = (await res.json()) as { ok: boolean; data?: { text: string } };
      if (!body.ok) throw new Error('stt');
      text = body.data?.text ?? '';
      fails = 0;
    } catch {
      if (++fails >= 3) return on.onFail('unstable');
    }
    if (closed || !wanted) return;
    if (text && !isNoiseText(text)) return on.onText(text);
    on.onQuiet();
    begin();
  };
  const begin = () => {
    if (!stream || !wanted || closed) return;
    const parts: Blob[] = [];
    const r = new MediaRecorder(stream);
    let keep = false;
    let spoken = 0;
    let quiet = 0;
    let total = 0;
    r.ondataavailable = (e) => parts.push(e.data);
    r.onstop = () => keep && void upload(new Blob(parts, { type: r.mimeType }));
    const timer = setInterval(() => {
      const v = level();
      total += STEP_MS;
      face.level(Math.min(1, v * 6));
      if (v > Math.max(0.015, floor * 3)) {
        quiet = 0;
        spoken += STEP_MS;
        if (spoken === SPOKEN_MS) on.onVoice();
      } else {
        quiet += STEP_MS;
        floor = floor * 0.95 + v * 0.05;
        if (spoken < SPOKEN_MS && quiet >= 500) spoken = 0; // 딸깍 소리
      }
      if (spoken >= SPOKEN_MS && (quiet >= PAUSE_MS || total >= CLIP_MAX_MS)) {
        keep = true;
        halt();
      } else if (spoken === 0 && total >= CLIP_RENEW_MS) {
        halt();
        begin();
      }
    }, STEP_MS);
    halt = () => {
      clearInterval(timer);
      halt = () => undefined;
      face.level(0);
      if (r.state === 'recording') r.stop();
    };
    r.start();
  };
  return {
    async resume() {
      if (closed || wanted) return;
      wanted = true;
      if (opening) return; // 권한을 묻는 중. 끝나면 스스로 시작한다
      void ctx?.resume(); // 답을 읽는 동안 기기가 소리 처리를 재워 두기도 한다
      if (!stream) {
        opening = true;
        try {
          const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
          if (closed) return s.getTracks().forEach((t) => t.stop());
          stream = s;
          ctx = new AudioContext();
          const an = ctx.createAnalyser();
          an.fftSize = 1024;
          ctx.createMediaStreamSource(s).connect(an);
          const buf = new Float32Array(an.fftSize);
          level = () => {
            an.getFloatTimeDomainData(buf);
            return Math.sqrt(buf.reduce((a, v) => a + v * v, 0) / buf.length);
          };
        } catch {
          return on.onFail('blocked');
        } finally {
          opening = false;
        }
      }
      begin();
    },
    pause() {
      wanted = false;
      halt();
    },
    close() {
      closed = true;
      wanted = false;
      halt();
      stream?.getTracks().forEach((t) => t.stop());
      void ctx?.close();
    },
  };
}
