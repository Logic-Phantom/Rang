// 답을 한 글자씩 보여 주기(D-81): 속도와 자르기
import { describe, expect, it } from 'vitest';
import { advance, cut, typingRate } from '@/chat/typing';

describe('한 글자씩 보여 주기', () => {
  it('짧은 답은 일정한 빠르기로, 긴 답도 5초 안에 끝난다', () => {
    expect(typingRate(20)).toBe(45);
    expect(600 / typingRate(600)).toBeLessThanOrEqual(5);
    expect(5000 / typingRate(5000)).toBeLessThanOrEqual(5);
  });
  it('그리기가 잠깐 멈춰도 한꺼번에 쏟지 않고, 오래 떠나 있었으면 다 보인다', () => {
    expect(advance(0, 500, 100, 50)).toBe(5);
    expect(advance(0, 500, 100, 800)).toBe(10);
    expect(advance(498, 500, 100, 50)).toBe(500);
    expect(advance(10, 500, 100, 5000)).toBe(500);
    expect(advance(10, 500, 100, -5)).toBe(10);
  });
  it('그림 문자를 반으로 자르지 않고, 범위를 벗어나도 안전하다', () => {
    expect(cut('가😀나', 2)).toBe('가😀');
    expect(cut('가나다', 1.9)).toBe('가');
    expect(cut('가나', 99)).toBe('가나');
    expect(cut('가나', -1)).toBe('');
  });
});
