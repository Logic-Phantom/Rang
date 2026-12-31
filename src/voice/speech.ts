// 음성 입출력. 모두 점진적 향상: 지원하지 않으면 조용히 글 입력만 남는다.
import { modePolicyNow } from '@/lib/modes';
import { face } from '@/face/controller';
import { getCsrf } from '@/lib/api';
import { speechParts } from './spoken';
import { continueSaid, quietAfter } from './pause';
import { joinResults, matchWakeAny } from './wake';

interface RecognitionResultLike {
  isFinal: boolean;
  readonly length: number;
  [i: number]: { transcript: string };
}
export interface RecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: { resultIndex: number; results: ArrayLike<RecognitionResultLike> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognitionCtor = new () => RecognitionLike;

export function recognitionCtor(): RecognitionCtor | null {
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
let meterSeq = 0;
export async function startMeter(): Promise<void> {
  if (meterStop || !navigator.mediaDevices?.getUserMedia) return;
  const seq = ++meterSeq;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    // 마이크가 열리기 전에 이미 끝났으면 바로 놓는다(안 그러면 마이크가 계속 켜져 있다)
    if (seq !== meterSeq) return stream.getTracks().forEach((t) => t.stop());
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
  meterSeq++;
  meterStop?.();
}

// ---------------- 길게 누르기 받아쓰기 ----------------
export interface Dictation {
  stop(): void;
  cancel(): void;
}

const DICTATION_ERROR: Record<string, string> = {
  'not-allowed': '마이크 권한이 필요합니다.',
  'service-not-allowed': '이 브라우저에서 음성 인식이 막혀 있습니다.',
  'audio-capture': '마이크를 찾지 못했습니다. 연결과 다른 앱의 사용 여부를 확인하세요.',
  'no-speech': '말소리가 들리지 않았습니다. 마이크를 확인하고 다시 말해 주세요.',
  network: '음성 인식 서버에 연결하지 못했습니다. 인터넷 연결을 확인하세요.',
};

/** 브라우저 음성 인식이 있으면 그것으로, 없으면 녹음 후 서버 인식(/api/voice/stt)으로 받는다. */
export function startDictation(handlers: { onInterim: (t: string) => void; onFinal: (t: string) => void; onError: (msg: string) => void; onEnd?: () => void }): Dictation | null {
  const Ctor = recognitionCtor();
  // 안드로이드는 마이크를 한 곳만 쓸 수 있어, 음량 재기가 브라우저 음성 인식의 소리를 가로챈다 → 물결 없이 받아쓴다
  if (!Ctor || !/Android/i.test(navigator.userAgent)) void startMeter();
  if (Ctor) {
    // 확정되지 않은 채 인식이 끝나는 일이 있어, 마지막으로 화면에 보인 말을 그대로 쓴다
    let heard = '';
    let carry = ''; // 앞 인식기가 끝나기 전에 들은 말
    let cancelled = false;
    let failed = false;
    let released = false; // 손을 뗐다
    let empty = 0;
    let again: ReturnType<typeof setTimeout> | null = null;
    let rec: RecognitionLike;
    const finish = () => {
      stopMeter();
      handlers.onEnd?.();
      if (cancelled) return;
      if (heard.trim()) handlers.onFinal(heard.trim());
      else if (!failed) handlers.onError(DICTATION_ERROR['no-speech']!);
    };
    const open = () => {
      const r = new Ctor();
      r.lang = 'ko-KR';
      r.continuous = true;
      r.interimResults = true;
      const startedAt = Date.now();
      let got = false;
      r.onresult = (e) => {
        got = true;
        empty = 0;
        heard = continueSaid(carry, joinResults(Array.from(e.results, (x) => x[0]!.transcript)));
        handlers.onInterim(heard);
      };
      r.onerror = (e) => {
        // 누르고 있는 동안의 조용함은 오류가 아니다. 다시 듣는다(D-89)
        if (e.error === 'aborted' || (e.error === 'no-speech' && !released)) return;
        failed = true;
        if (e.error !== 'no-speech' || !heard) handlers.onError(DICTATION_ERROR[e.error] ?? '음성 인식에 실패했습니다.');
      };
      r.onend = () => {
        // 안드로이드는 잠깐만 쉬어도 인식을 끝낸다. 아직 누르고 있으면 들은 말을 두고 이어 듣는다
        if (!got && Date.now() - startedAt < 1000) empty++;
        if (released || cancelled || failed || empty >= 5) return finish();
        carry = heard;
        again = setTimeout(() => {
          again = null;
          try {
            open();
          } catch {
            finish();
          }
        }, 150);
      };
      rec = r;
      r.start();
    };
    try {
      open();
    } catch {
      stopMeter();
      handlers.onEnd?.();
      handlers.onError('음성 인식에 실패했습니다.');
      return null;
    }
    const release = (then: () => void) => {
      released = true;
      if (again === null) return then();
      // 다시 켜려고 쉬는 사이에 손을 뗐다
      clearTimeout(again);
      again = null;
      finish();
    };
    return {
      stop: () => release(() => rec.stop()),
      cancel: () => {
        cancelled = true;
        release(() => rec.abort());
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
  let stopped = false;
  const chunks: Blob[] = [];
  navigator.mediaDevices
    .getUserMedia({ audio: true })
    .then((stream) => {
      // 권한을 묻는 사이에 이미 손을 뗐으면 녹음을 시작하지 않는다
      if (stopped) {
        stream.getTracks().forEach((t) => t.stop());
        stopMeter();
        handlers.onEnd?.();
        return;
      }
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
      stopMeter();
      handlers.onEnd?.();
      handlers.onError('마이크 권한이 필요합니다.');
    });
  return {
    stop: () => {
      stopped = true;
      if (recorder?.state === 'recording') recorder.stop();
    },
    cancel: () => {
      cancelled = stopped = true;
      if (recorder?.state === 'recording') recorder.stop();
    },
  };
}

// ---------------- 호출어 상시 듣기(설정에서 켤 때만) ----------------
// 흐름: "랭"(+명령) → 명령 전송 → 답을 읽는 동안은 듣기를 멈춘다(자기 목소리를 다시 듣지 않게)
//      → 다 읽으면 FOLLOW_UP_MS 동안은 "랭" 없이 이어서 말할 수 있다(대화 모드).
// 브라우저 음성 인식은 몇십 초마다 스스로 끝나므로 다시 시작하되, 오류가 이어지면 간격을 늘리고
// MAX_FAILS 번 넘게 실패하면 쉰다(무한 재시도 금지). 쉬는 중에도 인터넷이 돌아오거나 화면으로 돌아오거나
// 화면을 누르면 다시 듣는다. 화면이 숨겨지면 멈췄다가 다시 보이면 잇는다(D-05).
export type WakeStatus = 'listening' | 'armed' | 'followUp' | 'off' | 'blocked' | 'unstable';
export interface WakeHandlers {
  onCommand: (text: string) => void;
  onStatus?: (s: WakeStatus) => void;
}

const ARMED_MS = 8_000; // "랭"만 부른 뒤 명령을 기다리는 시간
export const FOLLOW_UP_MS = 8_000; // 답한 뒤 호출어 없이 이어 말할 수 있는 시간
const MAX_FAILS = 6;
const STABLE_MS = 5_000; // 이만큼 오류 없이 들었으면 앞의 실패는 잊는다(몇 시간에 걸친 실패가 쌓여 멈추지 않게)

let wakeRec: RecognitionLike | null = null;
let wakeWanted = false;
/** 오류로 쉬는 중(설정은 켜져 있음). reviveWake 가 푼다 */
let stalled: 'blocked' | 'unstable' | null = null;
let wakeHandlers: WakeHandlers | null = null;
let pauseCount = 0;
let armedUntil = 0;
let followUntil = 0;
let fails = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let statusTimer: ReturnType<typeof setTimeout> | null = null;
/** 지금까지 들은 명령. 말이 끝날 때까지 모았다가 한 번에 보낸다(D-89) */
let command = '';
/** 그 뒤에 이어진, 아직 확정되지 않은 말 */
let commandTail = '';
let commandTimer: ReturnType<typeof setTimeout> | null = null;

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
    if (ctx.state === 'suspended') void ctx.resume();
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

function dropCommand() {
  if (commandTimer) clearTimeout(commandTimer);
  commandTimer = null;
  command = commandTail = '';
}
/** 조용해지면 보낸다. 더 들릴 때마다 다시 기다린다 */
function sendWhenQuiet() {
  if (commandTimer) clearTimeout(commandTimer);
  commandTimer = setTimeout(() => deliver(continueSaid(command, commandTail)), quietAfter(continueSaid(command, commandTail), !commandTail));
}

function deliver(text: string) {
  dropCommand();
  armedUntil = 0;
  followUntil = 0;
  setStatus('listening');
  wakeHandlers?.onCommand(text);
}

function startRec() {
  const Ctor = recognitionCtor();
  if (!Ctor || wakeRec || !wakeWanted || stalled || pauseCount > 0 || document.visibilityState !== 'visible') return;
  const rec = new Ctor();
  rec.lang = 'ko-KR';
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 5; // "랭" 한 글자는 다른 말로 적히기 쉬워 후보까지 본다
  let woke = false;
  const startedAt = Date.now();
  let errored = false;
  const arm = () => {
    armedUntil = Date.now() + ARMED_MS;
    statusFor('armed', ARMED_MS);
    setTimeout(() => {
      if (Date.now() >= armedUntil && !command && face.current() === 'listening') face.rest();
    }, ARMED_MS + 100);
  };
  rec.onresult = (e) => {
    fails = 0;
    if (pauseCount > 0) return;
    commandTail = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i]!;
      const text = r[0]!.transcript.trim();
      const now = Date.now();
      const m = matchWakeAny(Array.from(r, (a) => a.transcript));
      const said = m.matched ? m.command || (command ? '' : text) : text;
      // 명령을 듣는 중: 쉬었다가 이은 말도 같은 명령이다
      if (command) {
        if (r.isFinal) command = continueSaid(command, said);
        else commandTail = continueSaid(commandTail, said);
        continue;
      }
      // 대화 모드·호출 직후에는 호출어 없이 받는다(호출어를 또 말해도 떼고 받는다)
      if (now < followUntil || now < armedUntil) {
        if (!text) continue;
        if (r.isFinal) command = said;
        else if (now < armedUntil) armedUntil = now + ARMED_MS; // 말하는 중에 기다리는 시간이 끝나지 않게
        else followUntil = now + FOLLOW_UP_MS;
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
        if (!m.matched) {
          if (face.current() === 'listening') face.rest();
          continue;
        }
        if (m.command) command = m.command;
        else arm();
      }
    }
    if (command) sendWhenQuiet();
  };
  rec.onerror = (e) => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed' || e.error === 'audio-capture') {
      stalled = 'blocked';
      setStatus('blocked');
    } else if (e.error !== 'no-speech' && e.error !== 'aborted') {
      errored = true;
      if (Date.now() - startedAt >= STABLE_MS) fails = 0;
      fails++;
    }
  };
  rec.onend = () => {
    const current = wakeRec === rec;
    if (current) wakeRec = null;
    // 이미 새 인식기로 바뀌었거나 일부러 멈춘 것이면 여기서 다시 켜지 않는다
    if (!current || !wakeWanted || stalled || pauseCount > 0) return;
    // "랭"까지만 듣고 인식이 끝나 버렸으면 부른 것으로 보고 명령을 기다린다
    if (woke) arm();
    // 확정되지 않은 채 끝난 뒷말도 명령의 일부다
    command = continueSaid(command, commandTail);
    commandTail = '';
    if (!errored && Date.now() - startedAt >= STABLE_MS) fails = 0;
    if (fails >= MAX_FAILS) {
      stalled = 'unstable';
      setStatus('unstable');
      return;
    }
    // 정상 종료는 곧바로, 오류가 이어지면 1·2·4·8·16초로 늘린다
    const delay = fails ? Math.min(16_000, 1000 * 2 ** (fails - 1)) : 300;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(startRec, delay);
  };
  wakeRec = rec;
  try {
    rec.start();
  } catch {
    // 시작하지 못하면 onend 도 오지 않으므로 여기서 다시 시도한다
    errored = true;
    fails++;
    rec.onend?.();
  }
}

/** 오류로 쉬던 듣기를 다시 켠다(인터넷 복구·화면 복귀·화면 누르기·콘솔 버튼) */
export function reviveWake() {
  if (!wakeWanted) return;
  if (stalled) {
    stalled = null;
    fails = 0;
    setStatus('listening');
  }
  startRec();
}
/** 권한 거부는 누를 때마다 되풀이해 묻지 않는다 */
const onPointer = () => stalled === 'unstable' && reviveWake();

function onVisibility() {
  if (document.visibilityState === 'visible') reviveWake();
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
  stalled = null;
  fails = 0;
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('online', reviveWake);
  window.addEventListener('pointerdown', onPointer);
  setStatus('listening');
  startRec();
  return true;
}

export function stopWakeWord() {
  wakeWanted = false;
  armedUntil = followUntil = 0;
  dropCommand();
  if (retryTimer) clearTimeout(retryTimer);
  if (statusTimer) clearTimeout(statusTimer);
  document.removeEventListener('visibilitychange', onVisibility);
  window.removeEventListener('online', reviveWake);
  window.removeEventListener('pointerdown', onPointer);
  stalled = null;
  wakeRec?.abort();
  wakeRec = null;
  setStatus('off');
  wakeHandlers = null;
}

/** 랭이 말하는 동안·누르고 말하기 동안 호출어 듣기를 쉰다(한 번에 인식기 하나만 쓸 수 있고, 자기 목소리를 듣지 않게) */
export function pauseWake() {
  pauseCount++;
  dropCommand();
  if (retryTimer) clearTimeout(retryTimer);
  wakeRec?.abort();
  wakeRec = null;
}
/** 쉬던 듣기를 다시 켠다. followUpMs 를 주면 그동안은 "랭" 없이 이어 말할 수 있다 */
export function resumeWake(followUpMs = 0) {
  pauseCount = Math.max(0, pauseCount - 1);
  if (pauseCount > 0 || !wakeWanted) return;
  if (followUpMs > 0 && !stalled) {
    followUntil = Date.now() + followUpMs;
    statusFor('followUp', followUpMs);
  }
  startRec();
}
export const wakeActive = () => wakeWanted && !stalled;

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

/** 소리 내어 읽지 못한 이유. 화면에 알려 주지 않으면 "대답을 안 한다"로 보인다 */
export type SpeakResult = 'spoken' | 'no-voice' | 'not-allowed' | 'failed' | 'muted';

/** 읽지 않고 끝낼 때: 글로 답했으므로 이어 말하기는 똑같이 연다 */
function skipSpeaking(r: SpeakResult, followUpMs = 0): SpeakResult {
  face.rest();
  pauseWake();
  resumeWake(followUpMs);
  return r;
}

/** 누른 순간에 소리 없는 한 마디를 읽어, 나중에 답을 읽을 때 브라우저가 막지 않게 한다(iOS) */
export function primeSpeech() {
  if (!speechSupport.tts() || speechSynthesis.speaking) return;
  const u = new SpeechSynthesisUtterance(' ');
  u.volume = 0;
  speechSynthesis.speak(u);
}

/** 지금 읽는 차례. 멈추거나 새로 읽기 시작하면 앞 차례는 남은 문장과 얼굴을 건드리지 않는다 */
let speakSeq = 0;

export async function speak(text: string, opt: { followUpMs?: number } = {}): Promise<SpeakResult> {
  if (!speechSupport.tts()) return skipSpeaking('no-voice', opt.followUpMs);
  // 랭 5.0(R50-04): 회의·수면·프라이버시 모드면 읽지 않는다(글만)
  if (!text.trim() || !modePolicyNow().tts) return skipSpeaking('muted', opt.followUpMs);
  const voice = await voiceReady();
  if (!voice) return skipSpeaking('no-voice', opt.followUpMs); // 한국어 음성이 없으면 글만 보여 준다
  const turn = ++speakSeq;
  // 실제로 읽기 시작할 때만 적는다(읽지도 않은 말을 에코로 보고 다음 명령을 버리지 않게)
  lastSpoken = { text, endedAt: Number.POSITIVE_INFINITY };
  speechSynthesis.cancel();
  pauseWake();
  let result: SpeakResult = 'spoken';
  for (const part of speechParts(text)) {
    result = await utter(part, voice, () => turn === speakSeq);
    if (result !== 'spoken' || turn !== speakSeq) break;
  }
  if (turn === speakSeq) {
    face.rest();
    lastSpoken = result === 'spoken' ? { text, endedAt: Date.now() } : null;
  }
  resumeWake(turn === speakSeq ? (opt.followUpMs ?? 0) : 0);
  return result;
}

/** 한 문장을 읽는다 */
function utter(text: string, voice: SpeechSynthesisVoice, current: () => boolean): Promise<SpeakResult> {
  return new Promise((resolve) => {
    let result: SpeakResult = 'spoken';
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
      if (!current() || ended) return;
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
      if (current()) face.level(0);
      resolve(result);
    };
    u.onend = end;
    u.onerror = (e) => {
      // 멈춤 버튼·새 답으로 끊긴 것은 실패가 아니다
      if (e.error !== 'interrupted' && e.error !== 'canceled') result = e.error === 'not-allowed' ? 'not-allowed' : 'failed';
      end();
    };
    speechSynthesis.speak(u);
  });
}

export function stopSpeaking() {
  speakSeq++;
  if (lastSpoken?.endedAt === Number.POSITIVE_INFINITY) lastSpoken = { text: lastSpoken.text, endedAt: Date.now() };
  if (!speechSupport.tts()) return;
  speechSynthesis.cancel();
  if (face.current() === 'speaking') face.rest();
}
