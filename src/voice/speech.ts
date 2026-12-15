// 음성 입출력. 모두 점진적 향상: 지원하지 않으면 조용히 글 입력만 남는다.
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
export function startDictation(handlers: { onInterim: (t: string) => void; onFinal: (t: string) => void; onError: (msg: string) => void }): Dictation | null {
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
      if (!cancelled && finalText.trim()) handlers.onFinal(finalText.trim());
    };
    rec.start();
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
    .catch(() => handlers.onError('마이크 권한이 필요합니다.'));
  return {
    stop: () => recorder?.state === 'recording' && recorder.stop(),
    cancel: () => {
      cancelled = true;
      if (recorder?.state === 'recording') recorder.stop();
    },
  };
}

// ---------------- 호출어 상시 듣기(설정에서 켤 때만) ----------------
let wakeRec: RecognitionLike | null = null;
let wakeWanted = false;

/** 앱이 열려 있는 동안만 동작한다. 화면이 꺼지거나 앱이 닫히면 브라우저가 마이크를 끊는다(DECISIONS D-05). */
export function startWakeWord(onCommand: (command: string) => void): boolean {
  const Ctor = recognitionCtor();
  if (!Ctor) return false;
  wakeWanted = true;
  if (wakeRec) return true;
  const rec = new Ctor();
  rec.lang = 'ko-KR';
  rec.continuous = true;
  rec.interimResults = true;
  let armed = false; // 호출어만 듣고 명령을 기다리는 중
  let woke = false;
  rec.onresult = (e) => {
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i]!;
      const text = r[0].transcript.trim();
      if (armed) {
        if (r.isFinal && text) {
          armed = false;
          onCommand(text);
        }
        continue;
      }
      const m = matchWake(text);
      if (m.matched && !woke) {
        woke = true;
        face.wake();
        face.set('listening');
      }
      if (r.isFinal) {
        woke = false;
        if (m.matched) {
          if (m.command) onCommand(m.command);
          else armed = true;
        }
      }
    }
  };
  rec.onerror = () => undefined;
  rec.onend = () => {
    wakeRec = null;
    // 브라우저가 몇십 초마다 인식을 끝내므로 원할 때만 다시 시작한다
    if (wakeWanted && document.visibilityState === 'visible') setTimeout(() => wakeWanted && startWakeWord(onCommand), 400);
  };
  try {
    rec.start();
    wakeRec = rec;
  } catch {
    return false;
  }
  return true;
}

export function stopWakeWord() {
  wakeWanted = false;
  wakeRec?.abort();
  wakeRec = null;
}

// ---------------- 읽어 주기(TTS) ----------------
let koVoice: SpeechSynthesisVoice | null | undefined;
function pickVoice() {
  if (koVoice !== undefined) return koVoice;
  const voices = speechSynthesis.getVoices();
  koVoice = voices.find((v) => v.lang?.toLowerCase().startsWith('ko')) ?? null;
  return koVoice;
}

/**
 * speechSynthesis 는 오디오 스트림을 주지 않아 실제 음량을 잴 수 없다.
 * 낱말 경계 이벤트마다 입을 크게 열고 그 사이를 감쇠시켜 말하는 리듬을 흉내 낸다(DECISIONS D-07).
 */
export function speak(text: string): Promise<void> {
  return new Promise((resolve) => {
    if (!speechSupport.tts() || !text.trim()) return resolve();
    const voice = pickVoice();
    if (!voice) return resolve(); // 한국어 음성이 없으면 글만 보여 준다
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.voice = voice;
    u.lang = voice.lang;
    u.rate = 1.05;
    let level = 0;
    let raf = 0;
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
    const end = () => {
      cancelAnimationFrame(raf);
      face.level(0);
      face.rest();
      resolve();
    };
    u.onend = end;
    u.onerror = end;
    speechSynthesis.speak(u);
  });
}

export function stopSpeaking() {
  if (speechSupport.tts()) speechSynthesis.cancel();
}
