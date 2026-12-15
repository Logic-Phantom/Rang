import { FACE_STATES } from '../../shared/types';
import { sortByInk } from '../../src/face/glyphAtlas';
import { downgrade, initialTier } from '../../src/face/quality';
import { STATE_PARAMS, approach } from '../../src/face/states';

describe('얼굴 상태 머신', () => {
  it('상태 6개 모두 파라미터가 있다', () => {
    expect(FACE_STATES).toHaveLength(6);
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
