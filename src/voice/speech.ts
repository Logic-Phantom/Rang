// 음성 입출력. 모두 점진적 향상: 지원하지 않으면 조용히 글 입력만 남는다.
import { modePolicyNow } from '@/lib/modes';
import { face } from '@/face/controller';
import { getCsrf } from '@/lib/api';
import { matchWake } from './wake';

interface RecognitionResultLike {
  isFinal: boolean;
  0: { transcript: string };
}
interface RecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<RecognitionResultLike> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognitionCtor = new () => RecognitionLike;

function recognitionCtor(): RecognitionCtor | null {
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export const speechSupport = {
  stt: () => recognitionCtor() !== null,
  record: () => typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia,
  tts: () => 'speechSynthesis' in window,
};

// ---------------- 마이크 음량(AnalyserNode RMS) → 얼굴 물결 ----------------
let meterStop: (() => void) | null = null;
export async function startMeter(): Promise<void> {
  if (meterStop || !navigator.mediaDevices?.getUserMedia) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const ctx = new AudioContext();
    const src = ctx.createMediaStreamSource(stream);
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    src.connect(an);
    const buf = new Float32Array(an.fftSize);
    let raf = 0;
    let smooth = 0;
    const loop = () => {
      an.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      const rms = Math.sqrt(sum / buf.length);
      smooth = smooth * 0.7 + Math.min(1, rms * 6) * 0.3;
      face.level(smooth);
      raf = requestAnimationFrame(loop);
    };
    loop();
    meterStop = () => {
      cancelAnimationFrame(raf);
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close();
      face.level(0);
      meterStop = null;
    };
  } catch {
    /* 권한 거부: 물결 없이 진행 */
  }
}
export function stopMeter() {
  meterStop?.();
}

// ---------------- 길게 누르기 받아쓰기 ----------------
export interface Dictation {
  stop(): void;
  cancel(): void;
}

/** 브라우저 음성 인식이 있으면 그것으로, 없으면 녹음 후 서버 인식(/api/voice/stt)으로 받는다. */
export function startDictation(handlers: { onInterim: (t: string) => void; onFinal: (t: string) => void; onError: (msg: string) => void; onEnd?: () => void }): Dictation | null {
  const Ctor = recognitionCtor();
  void startMeter();
  if (Ctor) {
    const rec = new Ctor();
    rec.lang = 'ko-KR';
    rec.continuous = true;
    rec.interimResults = true;
    let finalText = '';
    let cancelled = false;
    rec.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i]!;
        if (r.isFinal) finalText += r[0].transcript;
        else interim += r[0].transcript;
      }
      handlers.onInterim(finalText + interim);
    };
    rec.onerror = (e) => {
      if (e.error !== 'aborted' && e.error !== 'no-speech') handlers.onError(e.error === 'not-allowed' ? '마이크 권한이 필요합니다.' : '음성 인식에 실패했습니다.');
    };
    rec.onend = () => {
      stopMeter();
      handlers.onEnd?.();
      if (!cancelled && finalText.trim()) handlers.onFinal(finalText.trim());
    };
    try {
      rec.start();
    } catch {
      stopMeter();
      handlers.onEnd?.();
      handlers.onError('음성 인식에 실패했습니다.');
      return null;
    }
    return {
      stop: () => rec.stop(),
      cancel: () => {
        cancelled = true;
        rec.abort();
      },
    };
  }
  if (!speechSupport.record()) {
    stopMeter();
    handlers.onEnd?.();
    handlers.onError('이 브라우저는 음성 입력을 지원하지 않습니다.');
    return null;
  }
  // 대체 경로: 녹음 → 업로드 → Workers AI 음성 인식
  let recorder: MediaRecorder | null = null;
  let cancelled = false;
  const chunks: Blob[] = [];
  navigator.mediaDevices
    .getUserMedia({ audio: true })
    .then((stream) => {
      recorder = new MediaRecorder(stream);
      recorder.ondataavailable = (e) => chunks.push(e.data);
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        stopMeter();
        handlers.onEnd?.();
        if (cancelled || chunks.length === 0) return;
        try {
          const res = await fetch('/api/voice/stt', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': recorder?.mimeType || 'audio/webm', 'x-csrf-token': getCsrf() },
            body: new Blob(chunks),
          });
          const body = (await res.json()) as { ok: boolean; data?: { text: string }; error?: { message: string } };
          if (body.ok && body.data?.text) handlers.onFinal(body.data.text);
          else handlers.onError(body.error?.message ?? '음성 인식에 실패했습니다.');
        } catch {
          handlers.onError('음성 인식에 실패했습니다.');
        }
      };
      recorder.start();
    })
    .catch(() => {
      handlers.onEnd?.();
      handlers.onError('마이크 권한이 필요합니다.');
    });
  return {
    stop: () => recorder?.state === 'recording' && recorder.stop(),
    cancel: () => {
      cancelled = true;
      if (recorder?.state === 'recording') recorder.stop();
    },
  };
}

// ---------------- 호출어 상시 듣기(설정에서 켤 때만) ----------------
// 흐름: "랭"(+명령) → 명령 전송 → 답을 읽는 동안은 듣기를 멈춘다(자기 목소리를 다시 듣지 않게)
//      → 다 읽으면 FOLLOW_UP_MS 동안은 "랭" 없이 이어서 말할 수 있다(대화 모드).
// 브라우저 음성 인식은 몇십 초마다 스스로 끝나므로 다시 시작하되, 오류가 이어지면 간격을 늘리고
// MAX_FAILS 번 넘게 실패하면 멈춘다(무한 재시도 금지). 화면이 숨겨지면 멈췄다가 다시 보이면 잇는다(D-05).
export type WakeStatus = 'listening' | 'armed' | 'followUp' | 'off' | 'blocked' | 'unstable';
export interface WakeHandlers {
  onCommand: (text: string) => void;
  onStatus?: (s: WakeStatus) => void;
}

const ARMED_MS = 8_000; // "랭"만 부른 뒤 명령을 기다리는 시간
export const FOLLOW_UP_MS = 8_000; // 답한 뒤 호출어 없이 이어 말할 수 있는 시간
const MAX_FAILS = 6;

let wakeRec: RecognitionLike | null = null;
let wakeWanted = false;
let wakeHandlers: WakeHandlers | null = null;
let pauseCount = 0;
let armedUntil = 0;
let followUntil = 0;
let fails = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let statusTimer: ReturnType<typeof setTimeout> | null = null;

function setStatus(s: WakeStatus) {
  wakeHandlers?.onStatus?.(s);
}
/** 기다리는 시간이 끝나면 기본 상태로 되돌린다 */
function statusFor(s: 'armed' | 'followUp', ms: number) {
  setStatus(s);
  if (statusTimer) clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    if (wakeWanted && Date.now() >= Math.max(armedUntil, followUntil)) setStatus('listening');
  }, ms + 50);
}

/** 깨어났다는 짧은 소리. 오디오 파일 없이 WebAudio 로 만든다 */
let chimeCtx: AudioContext | null = null;
function chime() {
  try {
    chimeCtx ??= new AudioContext();
    const ctx = chimeCtx;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(660, ctx.currentTime);
    o.frequency.setValueAtTime(880, ctx.currentTime + 0.08);
    g.gain.setValueAtTime(0.0001, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.22);
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + 0.24);
  } catch {
    /* 소리 없이 진행 */
  }
}

function deliver(text: string) {
  armedUntil = 0;
  followUntil = 0;
  setStatus('listening');
  wakeHandlers?.onCommand(text);
}

function startRec() {
  const Ctor = recognitionCtor();
  if (!Ctor || wakeRec || !wakeWanted || pauseCount > 0 || document.visibilityState !== 'visible') return;
  const rec = new Ctor();
  rec.lang = 'ko-KR';
  rec.continuous = true;
  rec.interimResults = true;
  let woke = false;
  rec.onresult = (e) => {
    fails = 0;
    if (pauseCount > 0) return;
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i]!;
      const text = r[0].transcript.trim();
      const now = Date.now();
      const m = matchWake(text);
      // 대화 모드·호출 직후에는 호출어 없이 받는다(호출어를 또 말해도 떼고 받는다)
      if (now < followUntil || now < armedUntil) {
        if (r.isFinal && text) deliver(m.matched ? m.command || text : text);
        continue;
      }
      if (m.matched && !woke) {
        woke = true;
        face.wake();
        face.set('listening');
        chime();
      }
      if (r.isFinal) {
        woke = false;
        if (!m.matched) continue;
        if (m.command) deliver(m.command);
        else {
          armedUntil = now + ARMED_MS;
          statusFor('armed', ARMED_MS);
          setTimeout(() => {
            if (Date.now() >= armedUntil && face.current() === 'listening') face.rest();
          }, ARMED_MS + 100);
        }
      }
    }
  };
  rec.onerror = (e) => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed' || e.error === 'audio-capture') {
      wakeWanted = false;
      setStatus('blocked');
    } else if (e.error !== 'no-speech' && e.error !== 'aborted') {
      fails++;
    }
  };
  rec.onend = () => {
    if (wakeRec === rec) wakeRec = null;
    if (!wakeWanted || pauseCount > 0) return;
    if (fails >= MAX_FAILS) {
      wakeWanted = false;
      setStatus('unstable');
      return;
    }
    // 정상 종료는 곧바로, 오류가 이어지면 1·2·4·8·16초로 늘린다
    const delay = fails ? Math.min(16_000, 1000 * 2 ** (fails - 1)) : 300;
    retryTimer = setTimeout(startRec, delay);
  };
  try {
    rec.start();
    wakeRec = rec;
  } catch {
    fails++;
  }
}

function onVisibility() {
  if (document.visibilityState === 'visible') startRec();
  else {
    // 숨겨진 동안은 듣지 않는다(브라우저도 끊는다). 다시 보이면 이어서 듣는다
    wakeRec?.abort();
    wakeRec = null;
  }
}

/** 앱이 화면에 있는 동안만 동작한다(DECISIONS D-05). 지원하지 않으면 false */
export function startWakeWord(handlers: WakeHandlers): boolean {
  if (!recognitionCtor()) return false;
  wakeHandlers = handlers;
  if (wakeWanted) return true;
  wakeWanted = true;
  fails = 0;
  document.addEventListener('visibilitychange', onVisibility);
  setStatus('listening');
  startRec();
  return true;
}

export function stopWakeWord() {
  wakeWanted = false;
  armedUntil = followUntil = 0;
  if (retryTimer) clearTimeout(retryTimer);
  if (statusTimer) clearTimeout(statusTimer);
  document.removeEventListener('visibilitychange', onVisibility);
  wakeRec?.abort();
  wakeRec = null;
  setStatus('off');
  wakeHandlers = null;
}

/** 랭이 말하는 동안·누르고 말하기 동안 호출어 듣기를 쉰다(한 번에 인식기 하나만 쓸 수 있고, 자기 목소리를 듣지 않게) */
export function pauseWake() {
  pauseCount++;
  if (retryTimer) clearTimeout(retryTimer);
  wakeRec?.abort();
  wakeRec = null;
}
/** 쉬던 듣기를 다시 켠다. followUpMs 를 주면 그동안은 "랭" 없이 이어 말할 수 있다 */
export function resumeWake(followUpMs = 0) {
  pauseCount = Math.max(0, pauseCount - 1);
  if (pauseCount > 0 || !wakeWanted) return;
  if (followUpMs > 0) {
    followUntil = Date.now() + followUpMs;
    statusFor('followUp', followUpMs);
  }
  startRec();
}
export const wakeActive = () => wakeWanted;

// ---------------- 읽어 주기(TTS) ----------------
// 목소리는 늦게 불러와지므로(getVoices 가 처음엔 빈 배열) 찾을 때까지 기다리고, 못 찾은 결과는 기억하지 않는다.
let koVoice: SpeechSynthesisVoice | null = null;
function pickVoice(): SpeechSynthesisVoice | null {
  if (koVoice) return koVoice;
  const ko = speechSynthesis.getVoices().filter((v) => v.lang?.toLowerCase().replace('_', '-').startsWith('ko'));
  // 온라인 음성(Google·Microsoft 온라인)이 더 자연스럽다
  koVoice = ko.find((v) => /google/i.test(v.name)) ?? ko.find((v) => /online|natural/i.test(v.name)) ?? ko[0] ?? null;
  return koVoice;
}
function voiceReady(): Promise<SpeechSynthesisVoice | null> {
  const v = pickVoice();
  if (v) return Promise.resolve(v);
  return new Promise((resolve) => {
    const done = () => {
      speechSynthesis.removeEventListener('voiceschanged', done);
      clearTimeout(t);
      resolve(pickVoice());
    };
    const t = setTimeout(done, 1500);
    speechSynthesis.addEventListener('voiceschanged', done);
  });
}
/** 한국어 음성이 있는가(설정 화면 안내용) */
export async function hasKoreanVoice(): Promise<boolean> {
  return speechSupport.tts() && !!(await voiceReady());
}

/**
 * speechSynthesis 는 오디오 스트림을 주지 않아 실제 음량을 잴 수 없다.
 * 낱말 경계 이벤트마다 입을 크게 열고 그 사이를 감쇠시켜 말하는 리듬을 흉내 낸다(DECISIONS D-07).
 * 말하는 동안 호출어 듣기를 쉬고, 끝나면 followUpMs 동안 "랭" 없이 이어 말할 수 있게 한다.
 */
/** 랭 4.1: 마지막으로 읽은 말(마이크 에코 거르기용) */
let lastSpoken: { text: string; endedAt: number } | null = null;
export function lastSpokenText(): { text: string; endedAt: number } | null {
  return lastSpoken;
}

export async function speak(text: string, opt: { followUpMs?: number } = {}): Promise<void> {
  if (!speechSupport.tts() || !text.trim()) return;
  // 랭 5.0(R50-04): 회의·수면·프라이버시 모드면 읽지 않는다(글만)
  if (!modePolicyNow().tts) return face.rest();
  lastSpoken = { text, endedAt: Number.POSITIVE_INFINITY };
  const voice = await voiceReady();
  if (!voice) return face.rest(); // 한국어 음성이 없으면 글만 보여 준다
  speechSynthesis.cancel();
  pauseWake();
  await new Promise<void>((resolve) => {
    const u = new SpeechSynthesisUtterance(text);
    u.voice = voice;
    u.lang = voice.lang;
    u.rate = 1.05;
    let level = 0;
    let raf = 0;
    let ended = false;
    const decay = () => {
      level *= 0.88;
      face.level(level + Math.random() * 0.08);
      raf = requestAnimationFrame(decay);
    };
    u.onstart = () => {
      face.set('speaking');
      decay();
    };
    u.onboundary = () => {
      level = 0.7 + Math.random() * 0.3;
    };
    // 크롬은 긴 문장에서 onend 를 빠뜨리기도 하므로 길이로 잡은 상한에서도 끝낸다
    const guard = setTimeout(() => end(), 4000 + text.length * 180);
    const end = () => {
      if (ended) return;
      ended = true;
      clearTimeout(guard);
      cancelAnimationFrame(raf);
      face.level(0);
      face.rest();
      lastSpoken = { text, endedAt: Date.now() };
      resolve();
    };
    u.onend = end;
    u.onerror = end;
    speechSynthesis.speak(u);
  });
  resumeWake(opt.followUpMs ?? 0);
}

export function stopSpeaking() {
  if (speechSupport.tts()) speechSynthesis.cancel();
}
