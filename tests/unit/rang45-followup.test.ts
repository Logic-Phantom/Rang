// R45-03 이어 말하기 해석
import { describe, expect, it } from 'vitest';
import { parseFollowUp } from '../../worker/src/dialog/followup';

describe('R45-03 이어 말하기 해석', () => {
  it('지시서 순서: 선택+늦춤 → 날짜만 → 알림', () => {
    expect(parseFollowUp('두 번째 거 한 시간 뒤로')).toMatchObject({ pick: 2, shiftMin: 60, dayText: null });
    expect(parseFollowUp('아니 목요일로')).toMatchObject({ correction: true, dayText: '목요일', dayHasTime: false, shiftMin: null });
    expect(parseFollowUp('한 시간 전에 알려줘')).toMatchObject({ remindBeforeMin: 60, pick: null });
  });
  it('여러 표현', () => {
    expect(parseFollowUp('2번 30분 앞당겨')).toMatchObject({ pick: 2, shiftMin: -30 });
    expect(parseFollowUp('마지막 거 내일 3시로 옮겨')).toMatchObject({ pick: 'last', dayText: '내일 3시', dayHasTime: true });
    expect(parseFollowUp('그거 반 시간 늦춰')).toMatchObject({ pick: 'that', shiftMin: 30 });
    // 운영 시험(2026-12-18): "더"가 끼면 이어 말하기로 알아듣지 못했다
    expect(parseFollowUp('그거 한 시간 더 뒤로')).toMatchObject({ pick: 'that', shiftMin: 60 });
    expect(parseFollowUp('30분만 더 늦춰줘')).toMatchObject({ shiftMin: 30 });
    expect(parseFollowUp('한 시간 반 앞당겨')).toMatchObject({ shiftMin: -90 });
    expect(parseFollowUp('그 일정 취소해 줘')).toMatchObject({ pick: 'that', remove: true, cancel: false });
    expect(parseFollowUp('두 번째 거 지워줘')).toMatchObject({ pick: 2, remove: true });
    expect(parseFollowUp('아니, 취소해 줘')).toMatchObject({ remove: false, cancel: true });
    expect(parseFollowUp('첫 번째 거')).toMatchObject({ pick: 1 });
    expect(parseFollowUp('아니, 하지 마')).toMatchObject({ cancel: true, correction: true });
  });
  it('새 요청은 이어 말하기가 아니다', () => {
    expect(parseFollowUp('내일 일정 알려줘')).toBeNull();
    expect(parseFollowUp('오늘 날씨 어때')).toBeNull();
    expect(parseFollowUp('그거 지워줘')).toBeNull();
    expect(parseFollowUp('금요일 치과 일정 취소해줘')).toBeNull();
    expect(parseFollowUp('목요일 저녁 약속 잡아줘')).toBeNull();
  });
});
