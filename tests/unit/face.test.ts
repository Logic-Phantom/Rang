import { FACE_STATES } from '../../shared/types';
import { sortByInk } from '../../src/face/glyphAtlas';
import { applyLook, downgrade, initialTier, PROFILES, sceneScale } from '../../src/face/quality';
import { STATE_PARAMS, approach, outcomeFace } from '../../src/face/states';

describe('얼굴 상태 머신', () => {
  it('검증 전 성공 연출 금지: 끝났어도 확인 불가·불일치·추적 중이면 성공이 아니다', () => {
    expect(outcomeFace({ status: 'done', verify: 'verified' })).toBe('success');
    expect(outcomeFace({ status: 'done', verify: 'unknown' })).toBe('alert');
    expect(outcomeFace({ status: 'failed', verify: 'mismatch' })).toBe('alert');
    expect(outcomeFace({ status: 'running', verify: 'pending' })).toBe('working');
    expect(outcomeFace({ status: 'done', verify: 'not_needed' })).toBe('rest');
    expect(outcomeFace({ status: 'done' })).toBe('rest');
    expect(outcomeFace({ status: 'cancelled' })).toBe('rest');
  });
  it('기존 6상태(순서·debug 1~6 그대로) + R50-06 추가 5상태 모두 파라미터가 있다', () => {
    expect(FACE_STATES.slice(0, 6)).toEqual(['idle', 'listening', 'thinking', 'working', 'speaking', 'alert']);
    expect(FACE_STATES.slice(6)).toEqual(['searching', 'waiting', 'verifying', 'success', 'offline']);
    for (const s of FACE_STATES) expect(STATE_PARAMS[s]).toBeDefined();
  });
  it('전환은 0.4~0.8초 안에 목표의 95%에 닿는다(갑자기 바뀌지 않음)', () => {
    let p = { ...STATE_PARAMS.idle };
    const dt = 1 / 60;
    let t = 0;
    while (Math.abs(p.dissolve - STATE_PARAMS.thinking.dissolve) > STATE_PARAMS.thinking.dissolve * 0.05) {
      p = approach(p, STATE_PARAMS.thinking, dt);
      t += dt;
    }
    expect(t).toBeGreaterThan(0.4);
    expect(t).toBeLessThan(0.8);
    // 첫 프레임에 순간 이동하지 않는다
    const first = approach(STATE_PARAMS.idle, STATE_PARAMS.alert, dt);
    expect(first.alert).toBeLessThan(0.2);
  });
});

describe('성능 등급', () => {
  it('기기 단서로 첫 등급을 정한다', () => {
    expect(initialTier({ width: 1440, cores: 8, memoryGb: 8, coarsePointer: false })).toBe('high');
    expect(initialTier({ width: 390, cores: 8, memoryGb: 6, coarsePointer: true })).toBe('medium');
    expect(initialTier({ width: 390, cores: 2, memoryGb: 2, coarsePointer: true })).toBe('low');
  });
  it('느리면 한 단계씩만 내리고 올리지는 않는다', () => {
    expect(downgrade('high', 30)).toBe('medium');
    expect(downgrade('medium', 60)).toBe('low');
    expect(downgrade('medium', 10)).toBe('medium');
  });
});

describe('글자 아틀라스', () => {
  it('잉크 비율 오름차순으로 정렬하고 같은 비율은 하나만 남긴다', () => {
    const ink: Record<string, number> = { ' ': 0, '.': 0.02, ':': 0.04, '@': 0.4, '#': 0.3, ',': 0.02 };
    expect(sortByInk(Object.keys(ink), (g) => ink[g]!)).toEqual([' ', '.', ':', '#', '@']);
  });
});

describe('장면 픽셀 상한', () => {
  it('콘솔 크기(1054×723)는 높음 등급에서 그대로 그린다', () => expect(sceneScale(1054, 723, PROFILES.high.scenePx)).toBe(1));
  it('전체 화면 로그인(1920×1080, 배율 1.5)은 상한 넓이로 줄인다', () => {
    const w = 1920 * 1.5;
    const h = 1080 * 1.5;
    const k = sceneScale(w, h, PROFILES.high.scenePx);
    expect(k).toBeLessThan(0.5);
    expect(Math.round(w * k) * Math.round(h * k)).toBeLessThanOrEqual(PROFILES.high.scenePx * 1.01);
  });
  it('등급이 낮을수록 상한이 작다', () => expect(PROFILES.medium.scenePx).toBeLessThan(PROFILES.high.scenePx));
});

describe('픽셀 모양(로그인)', () => {
  it('안티앨리어싱·블룸 끔, 30fps, 장면 더 작게', () => {
    const p = applyLook(PROFILES.high, 'pixel');
    expect(p).toMatchObject({ tier: 'high', fps: 30, msaa: 0, bloom: false });
    expect(p.scenePx).toBeLessThan(PROFILES.high.scenePx);
    expect(applyLook(PROFILES.low, 'pixel').fps).toBe(0);
    expect(applyLook(PROFILES.high, 'chrome')).toBe(PROFILES.high);
  });
  it('30fps 로 낮춘 모양은 30fps 기준으로 느림을 판단한다(33ms 간격을 느리다고 보지 않음)', () => {
    expect(downgrade('high', 34, 30)).toBe('high');
    expect(downgrade('high', 50, 30)).toBe('medium');
  });
});
