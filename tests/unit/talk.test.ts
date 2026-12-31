// 실시간 음성: 말 끝 알아채기, 답하는 동안 마이크 놓기, 끼어들기, 스스로 끄기. 가짜 인식기로 흐름만 본다(실제 인식률은 재지 않는다).
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { speechParts, spokenText, TALK_MAX } from '../../src/voice/spoken';
import { heardStop, isNoiseText, isTalkEnd, isTalkStart } from '../../src/voice/wake';

class FakeRec {
  static all: FakeRec[] = [];
  onresult: ((e: unknown) => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  open = false;
  constructor() {
    FakeRec.all.push(this);
  }
  start() {
    if (FakeRec.all.some((r) => r.open)) throw new Error('인식기가 동시에 둘');
    this.open = true;
  }
  stop() {
    this.close();
  }
  abort() {
    this.close();
  }
  close() {
    this.open = false;
    this.onend?.();
  }
  hear(text: string, isFinal = true) {
    this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal })] });
  }
  fail(error: string) {
    this.onerror?.({ error });
    this.close();
  }
}
const open = () => FakeRec.all.filter((r) => r.open);
const ear = () => open()[0]!;

let doc: EventTarget & { visibilityState: string };
let mod: typeof import('../../src/voice/talk');
let speech: typeof import('../../src/voice/speech');
const setup = async (userAgent: string, extra: Record<string, unknown> = {}) => {
  vi.resetModules();
  FakeRec.all = [];
  const synth = Object.assign(new EventTarget(), {
    getVoices: () => [{ name: 'ko', lang: 'ko-KR' }],
    current: null as null | { onend?: () => void },
    cancel() {
      const u = this.current;
      this.current = null;
      u?.onend?.();
    },
    speak(u: { onstart?: () => void; onend?: () => void }) {
      this.current = u;
      u.onstart?.();
      setTimeout(() => this.current === u && this.cancel(), 3000);
    },
  });
  vi.stubGlobal('window', Object.assign(new EventTarget(), { SpeechRecognition: FakeRec, speechSynthesis: synth, setTimeout }));
  vi.stubGlobal('speechSynthesis', synth);
  vi.stubGlobal('SpeechSynthesisUtterance', class {});
  doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('navigator', { userAgent, maxTouchPoints: 0, ...extra });
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  mod = await import('../../src/voice/talk');
  speech = await import('../../src/voice/speech');
};
beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** 답은 실제 speak() 로 3초 동안 읽는다 */
const talkOn = (answer = '네, 오늘 일정은 두 개예요') => {
  const log = { said: [] as string[], heard: [] as string[], phase: [] as string[], end: [] as string[], cut: 0 };
  const talk = mod.startTalk({
    onHeard: (t) => log.heard.push(t),
    onSay: (t) => {
      log.said.push(t);
      return speech.speak(answer);
    },
    onInterrupt: () => log.cut++,
    onPhase: (p) => log.phase.push(p),
    onEnd: (why) => log.end.push(why),
  })!;
  return { talk, log };
};
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('휴대폰에서 이어 말하기', () => {
  beforeEach(() => setup('Mozilla/5.0 (Linux; Android 16)'));

  it('말이 끝나면 보내고, 답을 읽는 동안 마이크를 놓았다가, 다 읽으면 다시 듣는다', async () => {
    const { talk, log } = talkOn();
    ear().hear('오늘 일정', false);
    ear().hear('오늘 일정 알려줘');
    await wait(1100);
    expect(log.said).toEqual([]);
    await wait(200);
    expect(log.said).toEqual(['오늘 일정 알려줘']);
    expect(log.phase.at(-1)).toBe('answering');
    await wait(1500);
    expect(open()).toHaveLength(0);
    await wait(2000);
    expect(log.phase.at(-1)).toBe('hearing');
    expect(open()).toHaveLength(1);
    ear().hear('내일은?');
    await wait(1300);
    expect(log.said).toEqual(['오늘 일정 알려줘', '내일은?']);
    talk.stop();
    expect(log.end).toEqual(['user']);
    await wait(60_000);
    expect(open()).toHaveLength(0);
  });

  it('한 마디마다 인식이 끝나는 기기에서도 이어 붙여 한 번만 보낸다', async () => {
    const { talk, log } = talkOn();
    ear().hear('선릉역까지', true);
    ear().close();
    await wait(350);
    ear().hear('두 시까지 가려면 언제 출발해?', true);
    await wait(1300);
    expect(log.said).toEqual(['선릉역까지 두 시까지 가려면 언제 출발해?']);
    talk.stop();
  });

  it('덜 끝난 말 뒤에는 3초를 쉬어도 끊지 않는다(D-89)', async () => {
    const { talk, log } = talkOn();
    ear().hear('그 오늘');
    await wait(3000);
    ear().close();
    await wait(350);
    ear().hear('뮤지컬 7시 30분에');
    await wait(3000);
    expect(log.said).toEqual([]);
    ear().close();
    await wait(350);
    ear().hear('일정 추가해');
    await wait(1300);
    expect(log.said).toEqual(['그 오늘 뮤지컬 7시 30분에 일정 추가해']);
    talk.stop();
  });

  it('읽는 중에 누르면 멈추고 바로 듣는다', async () => {
    const { talk, log } = talkOn();
    ear().hear('오늘 일정 알려줘');
    await wait(1500);
    talk.interrupt();
    await wait(400);
    expect(log.cut).toBe(1);
    expect(log.phase.at(-1)).toBe('hearing');
    expect(open()).toHaveLength(1);
    talk.stop();
  });

  it('글로 쓴 질문도 같은 차례로: 답을 읽는 동안 듣지 않는다', async () => {
    const { talk, log } = talkOn();
    void talk.during(() => speech.speak('답'));
    await wait(500);
    expect(log.phase.at(-1)).toBe('answering');
    expect(open()).toHaveLength(0);
    await wait(3000);
    expect(open()).toHaveLength(1);
    talk.stop();
  });

  it('"대화 끝"이라고 하거나 5분 동안 조용하면 꺼지고 마이크를 놓는다', async () => {
    const a = talkOn();
    ear().hear('이제 대화 끝');
    await wait(1300);
    expect(a.log).toMatchObject({ said: [], end: ['said'] });
    expect(open()).toHaveLength(0);
    const b = talkOn();
    await wait(4 * 60_000);
    expect(b.log.end).toEqual([]);
    await wait(61_000);
    expect(b.log.end).toEqual(['idle']);
    expect(open()).toHaveLength(0);
  });

  it('화면을 떠나면 마이크를 놓고 돌아오면 잇는다', () => {
    const { talk } = talkOn();
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(open()).toHaveLength(0);
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(open()).toHaveLength(1);
    talk.stop();
  });

  it('권한이 없으면 바로 끄고, 연결이 계속 끊기면 헛돌지 않고 끈다', async () => {
    const a = talkOn();
    ear().fail('not-allowed');
    expect(a.log.end).toEqual(['blocked']);
    const b = talkOn();
    const n = FakeRec.all.length;
    for (let i = 0; i < 20 && !b.log.end.length; i++) {
      open()[0]?.fail('network');
      await wait(8000);
    }
    expect(b.log.end).toEqual(['unstable']);
    expect(FakeRec.all.length - n).toBeLessThan(6);
  });
});

describe('컴퓨터에서 말로 끼어들기', () => {
  beforeEach(() => setup('Mozilla/5.0 (Windows NT 10.0)'));
  it('읽는 중에 "잠깐"이면 멈추고, 스피커로 나온 자기 말에는 멈추지 않는다', async () => {
    const { talk, log } = talkOn('두 시에 회의가 있어요. 그만 두려면 말해 주세요');
    ear().hear('오늘 일정 알려줘');
    await wait(1500);
    ear().hear('두 시에 회의가 있어요 그만', false);
    expect(log.cut).toBe(0);
    ear().hear('두 시에 회의가 있어요 잠깐', false);
    expect(log.cut).toBe(1);
    await wait(500);
    expect(log.phase.at(-1)).toBe('hearing');
    expect(log.said).toHaveLength(1);
    talk.stop();
  });
});

describe('말이 끝났나(D-89)', () => {
  it('위젯 앱(Pause.kt)과 같은 예문을 같게 판단한다', async () => {
    const { saidState } = await import('../../src/voice/pause');
    const cases = JSON.parse(readFileSync('tests/fixtures/pause.ko.json', 'utf8')) as { text: string; state: string }[];
    expect(cases.length).toBeGreaterThan(30);
    for (const c of cases) expect(saidState(c.text), c.text).toBe(c.state);
  });
});

describe('말 알아듣기', () => {
  it.each(['대화하자', '이야기 좀 하자', '음성 대화 시작해 줘', '대화 모드'])('시작: %s', (t) => expect(isTalkStart(t)).toBe(true));
  it.each(['대화 기록 보여줘', '이야기 하나 해줘'])('시작 아님: %s', (t) => expect(isTalkStart(t)).toBe(false));
  it.each(['대화 끝', '랭, 이제 그만하자', '대화 종료', '얘기는 여기까지'])('끝: %s', (t) => expect(isTalkEnd(t)).toBe(true));
  it.each(['그만', '회의 끝', '일정 취소해 줘', '대화 끝나면 알려줘', '여기까지 얼마나 걸려'])('끝 아님: %s', (t) => expect(isTalkEnd(t)).toBe(false));
  it('멈추라는 말', () => {
    expect(heardStop('잠깐만', '')).toBe(true);
    expect(heardStop('그만두려면 거절', '')).toBe(false);
  });
  it('조용한 녹음에서 지어낸 자막 문구는 버린다', () => {
    for (const t of ['시청해주셔서 감사합니다.', '한글자막 by 홍길동', '...', '']) expect(isNoiseText(t), t).toBe(true);
    for (const t of ['감사합니다', '오늘 뉴스 알려줘']) expect(isNoiseText(t), t).toBe(false);
  });
});

describe('읽기', () => {
  it('문장으로 나눠 읽고, 숫자 속 점에서는 끊지 않으며, 글자를 잃지 않는다', () => {
    const text = `${'오후 1시 15분에 출발하세요. 평소의 3.5배 걸려요! '.repeat(6)}끝`;
    const parts = speechParts(text);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(120);
    expect(parts.join(' ').replace(/\s/g, '')).toBe(text.replace(/\s/g, ''));
    expect(parts.some((p) => /3\.$/.test(p))).toBe(false);
  });
  it('위젯 앱(Spoken.kt)과 같은 예문을 같게 읽는다', () => {
    const cases = JSON.parse(readFileSync('tests/fixtures/spoken.ko.json', 'utf8')) as { text: string; spoken: string }[];
    expect(cases.length).toBeGreaterThan(10);
    for (const c of cases) expect(spokenText(c.text, TALK_MAX), c.text).toBe(c.spoken);
  });
  it('화면용 날짜와 시각을 말로 바꾸고, 분수·비율은 그대로 둔다', () => {
    expect(spokenText('— 12/28(월) 14:00~15:30 팀 주간 회의')).toBe('12월 28일 월요일 오후 2시부터 오후 3시 30분까지 팀 주간 회의');
    expect(spokenText('07:03에 왔고 3/5단계, 비율 16:9')).toBe('오전 7시 3분에 왔고 3/5단계, 비율 16:9');
    expect(spokenText('00:10 도착')).toBe('오전 12시 10분 도착');
  });
  it('길면 문장 끝에서 자르고 나머지는 화면에 있다고 말한다', () => {
    const s = spokenText('한 문장은 이 정도 길이입니다. '.repeat(60), TALK_MAX);
    expect(s).toMatch(/입니다\. 나머지는 화면에 있어요\.$/);
    expect(s.length).toBeLessThan(TALK_MAX + 30);
  });
});
