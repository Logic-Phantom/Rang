// 2026-12-22 전체 점검에서 찾은 말들: 재계획 안내 예문, 뒤에 붙인 "기억해 줘", 목표 상태, 얼마나인지 없는 "더 뒤로"
import { describe, expect, it } from 'vitest';
import { parseIntent } from '../../worker/src/agent/parser';
import { vagueShift } from '../../worker/src/dialog/followup';
import { parseReplan } from '../../worker/src/replan/engine';

const NOW = new Date('2026-12-22T00:00:00Z');

describe('전체 점검 회귀', () => {
  it('재계획 칸은 안내 예문을 그대로 넣어도 받는다. 대화에서는 여전히 동사가 있어야 한다', () => {
    const buf = { beforeMin: 0, afterMin: 0 };
    expect(parseReplan('내일 13~18시에 3시간', NOW, buf, true)).toMatchObject({ durationMin: 180 });
    expect(parseReplan('내일 13~18시에 3시간', NOW, buf)).toBeNull();
  });
  it.each([
    ['나 땅콩 알레르기 있어 기억해 줘', '나 땅콩 알레르기 있어'],
    ['엄마 생신은 음력이라는 거 기억해둬', ''],
  ])('뒤에 붙인 기억 요청: %s', (t) => {
    expect(parseIntent(t, NOW)).toMatchObject({ kind: 'tool', tool: 'memory_propose' });
  });
  it.each(['방금 말한 거 기억해 줘', '나에 대해 뭐 기억해?', '그거 기억해 줘'])('가리키기만 하거나 묻는 말은 저장하지 않는다: %s', (t) => {
    expect(parseIntent(t, NOW)).not.toMatchObject({ tool: 'memory_propose' });
  });
  it('목표 상태를 묻는 말', () => expect(parseIntent('목표 어떻게 돼 가?', NOW)).toMatchObject({ tool: 'goal_list' }));
  it('얼마나인지 없는 옮기기만 되묻는다', () => {
    expect(vagueShift('더 뒤로')).toBe('later');
    expect(vagueShift('조금 더 앞당겨 줘')).toBe('earlier');
    for (const t of ['한 시간 더 뒤로', '회의 뒤로 미뤄줘', '내일로 옮겨줘']) expect(vagueShift(t)).toBeNull();
  });
});
