// 호출어 듣기·받아쓰기·읽기의 끊김 복구. 가짜 인식기로 브라우저 동작만 흉내 낸다(실제 마이크 인식률은 재지 않는다).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { joinResults } from '../../src/voice/wake';

class FakeRec {
  static all: FakeRec[] = [];
  static throwOnStart = 0;
  onresult: ((e: unknown) => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  started = false;
  constructor() {
    FakeRec.all.push(this);
  }
  start() {
    if (FakeRec.throwOnStart-- > 0) throw new Error('InvalidStateError');
    this.started = true;
  }
  stop() {
    this.onend?.();
  }
  abort() {
    this.onend?.();
  }
  hear(alts: string[], isFinal = true) {
    const r = Object.assign(alts.map((transcript) => ({ transcript })), { isFinal });
    this.onresult?.({ resultIndex: 0, results: [r] });
  }
  fail(error: string) {
    this.onerror?.({ error });
    this.onend?.();
  }
}
const last = () => FakeRec.all.at(-1)!;

let speech: typeof import('../../src/voice/speech');
let win: EventTarget & Record<string, unknown>;
let utterError: string | null;
let voices: { name: string; lang: string }[];

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  FakeRec.all = [];
  FakeRec.throwOnStart = 0;
  utterError = null;
  voices = [{ name: 'ko', lang: 'ko-KR' }];
  const synth = Object.assign(new EventTarget(), {
    getVoices: () => voices,
    cancel: () => undefined,
    speak: (u: { onstart?: () => void; onend?: () => void; onerror?: (e: { error: string }) => void }) => {
      if (utterError) return u.onerror?.({ error: utterError });
      u.onstart?.();
      setTimeout(() => u.onend?.(), 1000);
    },
  });
  win = Object.assign(new EventTarget(), { SpeechRecognition: FakeRec, speechSynthesis: synth, setTimeout }) as never;
  vi.stubGlobal('window', win);
  vi.stubGlobal('speechSynthesis', synth);
  vi.stubGlobal('SpeechSynthesisUtterance', class {});
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('navigator', { userAgent: 'test' });
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  speech = await import('../../src/voice/speech');
});
afterEach(() => {
  speech.stopWakeWord();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const listen = () => {
  const cmds: string[] = [];
  const status: string[] = [];
  speech.startWakeWord({ onCommand: (c) => cmds.push(c), onStatus: (s) => status.push(s) });
  return { cmds, status };
};

describe('호출어 듣기', () => {
  it('첫 후보가 틀려도 다른 후보가 호출이면 명령을 보낸다', () => {
    const { cmds } = listen();
    last().hear(['냉 오늘 일정', '랭 오늘 일정']);
    vi.advanceTimersByTime(2300);
    expect(cmds).toEqual(['오늘 일정']);
  });

  it('명령 중간에 쉬어도 이어서 한 번에 보낸다(D-89)', () => {
    const { cmds } = listen();
    last().hear(['랭 오늘']);
    vi.advanceTimersByTime(3000);
    last().stop(); // 안드로이드처럼 한 마디마다 끝난다
    vi.advanceTimersByTime(300);
    last().hear(['뮤지컬 7시 30분에'], false);
    vi.advanceTimersByTime(3000);
    expect(cmds).toEqual([]);
    last().hear(['뮤지컬 7시 30분에 일정 추가해줘']);
    vi.advanceTimersByTime(1100);
    expect(cmds).toEqual([]);
    vi.advanceTimersByTime(200);
    expect(cmds).toEqual(['오늘 뮤지컬 7시 30분에 일정 추가해줘']);
  });

  it('확정되지 않은 뒷말을 남기고 끝나도 잃지 않는다', () => {
    const { cmds } = listen();
    last().hear(['랭 내일 치과']);
    last().hear(['일정 알려줘'], false);
    last().stop();
    vi.advanceTimersByTime(1900);
    expect(cmds).toEqual(['내일 치과 일정 알려줘']);
  });

  it('부른 뒤 말하는 중에는 기다리는 시간이 끝나지 않는다', () => {
    const { cmds } = listen();
    last().hear(['랭']);
    vi.advanceTimersByTime(7000);
    last().hear(['오늘 저녁에'], false);
    vi.advanceTimersByTime(4000);
    last().hear(['오늘 저녁에 뭐 있어?']);
    vi.advanceTimersByTime(1300);
    expect(cmds).toEqual(['오늘 저녁에 뭐 있어?']);
  });

  it('듣기를 쉬면 모으던 말을 버린다', () => {
    const { cmds } = listen();
    last().hear(['랭 오늘']);
    speech.pauseWake();
    vi.advanceTimersByTime(10_000);
    expect(cmds).toEqual([]);
    speech.resumeWake();
  });

  it('"랭"만 확정 전에 듣고 인식이 끝나도 다음 말을 명령으로 받는다', () => {
    const { cmds, status } = listen();
    last().hear(['랭'], false);
    last().stop();
    vi.advanceTimersByTime(300);
    expect(status).toContain('armed');
    last().hear(['오늘 일정']);
    vi.advanceTimersByTime(2300);
    expect(cmds).toEqual(['오늘 일정']);
  });

  const failSix = () => {
    for (let i = 0; i < 6; i++) {
      last().fail('network');
      vi.advanceTimersByTime(i < 5 ? 1000 * 2 ** i : 0);
    }
  };
  it.each(['online', 'pointerdown'])('여섯 번 실패해 쉬어도 %s 이면 다시 듣는다', (ev) => {
    const { status } = listen();
    failSix();
    expect(status.at(-1)).toBe('unstable');
    const n = FakeRec.all.length;
    vi.advanceTimersByTime(600_000);
    expect(FakeRec.all).toHaveLength(n); // 저절로 무한 재시도하지는 않는다
    win.dispatchEvent(new Event(ev));
    expect(FakeRec.all).toHaveLength(n + 1);
    expect(status.at(-1)).toBe('listening');
  });

  it('오래 잘 듣다가 가끔 나는 오류는 쌓이지 않는다', () => {
    const { status } = listen();
    for (let i = 0; i < 12; i++) {
      vi.advanceTimersByTime(60_000);
      last().fail('network');
      vi.advanceTimersByTime(1000);
    }
    expect(status).not.toContain('unstable');
  });

  it('권한 거부는 화면을 누를 때마다 되묻지 않고, 버튼(reviveWake)으로 다시 켠다', () => {
    const { status } = listen();
    last().fail('not-allowed');
    expect(status.at(-1)).toBe('blocked');
    win.dispatchEvent(new Event('pointerdown'));
    expect(FakeRec.all).toHaveLength(1);
    speech.reviveWake();
    expect(FakeRec.all).toHaveLength(2);
  });

  it('start() 가 실패해도 다시 시도한다', () => {
    FakeRec.throwOnStart = 1;
    listen();
    vi.advanceTimersByTime(1000);
    expect(FakeRec.all).toHaveLength(2);
    expect(last().started).toBe(true);
  });
});

describe('읽어 주기', () => {
  it('한국어 음성이 없으면 이유를 알리고, 읽지 않은 말을 에코로 남기지 않으며, 이어 말하기를 연다', async () => {
    voices = [];
    const { cmds } = listen();
    const p = speech.speak('오늘 일정 두 개예요', { followUpMs: 8000 });
    await vi.advanceTimersByTimeAsync(1500);
    expect(await p).toBe('no-voice');
    expect(speech.lastSpokenText()).toBeNull();
    last().hear(['오늘 일정']);
    await vi.advanceTimersByTimeAsync(2300);
    expect(cmds).toEqual(['오늘 일정']);
  });

  it('브라우저가 소리를 막으면 알리고 듣기는 이어진다', async () => {
    listen();
    utterError = 'not-allowed';
    expect(await speech.speak('네')).toBe('not-allowed');
    expect(FakeRec.all).toHaveLength(2);
  });

  it('정상으로 읽으면 그동안 듣기를 쉬고 끝나면 다시 듣는다', async () => {
    listen();
    const p = speech.speak('네');
    await vi.advanceTimersByTimeAsync(500);
    expect(FakeRec.all).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(600);
    expect(await p).toBe('spoken');
    expect(FakeRec.all).toHaveLength(2);
  });
});

describe('받아쓰기', () => {
  const dictate = () => {
    const out = { final: [] as string[], err: [] as string[], ended: 0 };
    const d = speech.startDictation({ onInterim: () => undefined, onFinal: (t) => out.final.push(t), onError: (m) => out.err.push(m), onEnd: () => out.ended++ })!;
    return { d, out };
  };
  it('확정 전에 끝나도 들은 말을 보낸다', () => {
    const { d, out } = dictate();
    last().hear(['내일 일정 알려줘'], false);
    d.stop();
    expect(out).toEqual({ final: ['내일 일정 알려줘'], err: [], ended: 1 });
  });
  it('아무 말도 못 들으면 한 번 알린다', () => {
    const { d, out } = dictate();
    last().fail('no-speech');
    d.stop();
    expect(out.final).toEqual([]);
    expect(out.err).toHaveLength(1);
  });
  it('누르고 있는 동안은 인식이 끝나도 이어 듣고, 손을 떼면 한 번에 보낸다(D-89)', () => {
    const { d, out } = dictate();
    last().hear(['오늘 뮤지컬']);
    vi.advanceTimersByTime(1500);
    last().stop();
    vi.advanceTimersByTime(200);
    expect(out.ended).toBe(0);
    last().fail('no-speech');
    vi.advanceTimersByTime(200);
    last().hear(['7시 30분 일정 추가해']);
    expect(out.final).toEqual([]);
    d.stop();
    expect(out).toEqual({ final: ['오늘 뮤지컬 7시 30분 일정 추가해'], err: [], ended: 1 });
    const n = FakeRec.all.length;
    vi.advanceTimersByTime(5000);
    expect(FakeRec.all).toHaveLength(n);
  });
  it('다시 켜는 사이에 손을 떼도 한 번만 보내고, 마이크가 막히면 되풀이하지 않는다', () => {
    const a = dictate();
    last().hear(['내일 날씨 알려줘']);
    last().stop();
    a.d.stop();
    vi.advanceTimersByTime(1000);
    expect(a.out).toEqual({ final: ['내일 날씨 알려줘'], err: [], ended: 1 });
    const b = dictate();
    const n = FakeRec.all.length;
    last().fail('not-allowed');
    vi.advanceTimersByTime(5000);
    expect(b.out).toMatchObject({ final: [], ended: 1 });
    expect(b.out.err).toHaveLength(1);
    expect(FakeRec.all).toHaveLength(n);
  });
  it('되풀이해 온 조각은 겹치지 않게 합친다', () => {
    expect(joinResults(['오늘', '오늘 일정', '오늘 일정 알려줘'])).toBe('오늘 일정 알려줘');
    expect(joinResults(['오늘 일정', ' 알려줘'])).toBe('오늘 일정 알려줘');
  });
});
