// 호출어 "랭" 오탐 측정. 결과는 docs/DECISIONS.md D-06 에 기록한다.
import { matchWake } from '../../src/voice/wake';

// 호출이 아닌 문장 23개(랭킹·랭크처럼 앞소리가 같은 말, 문장 중간의 '랭', 비슷한 소리)
export const NEGATIVE = [
  '랭킹 좀 보여줘',
  '랭크 게임 하자',
  '오늘 랭킹 1위 누구야',
  '랭스 대성당 가 봤어',
  '프랭크가 그러던데',
  '블랭킷 어디 있어',
  '행복하게 살자',
  '냉장고에 뭐 있어',
  '앵무새가 말을 해',
  '탱크 영화 재밌다',
  '랭귀지 교환 모임',
  '오늘 랭 불러서 물어볼까',
  '그 사람 이름이 랭이래',
  '클랭 소리가 났어',
  '랭커 되려면 멀었다',
  '잉글랜드 축구 봤어',
  '랑데뷰 하자',
  'Language exchange tonight',
  'Ranger 시리즈 재밌어',
  '빵 사러 가자',
  '냉 커피 한 잔',
  '랜 선 뽑아',
  '랑 같이 가자',
];

export const POSITIVE: [string, string][] = [
  ['랭', ''],
  ['랭아', ''],
  ['랭아 오늘 뭐 챙겨', '오늘 뭐 챙겨'],
  ['랭, 고정비 알려줘', '고정비 알려줘'],
  ['랭 내일 7시에 깨워줘', '내일 7시에 깨워줘'],
  ['랭야 날씨 어때', '날씨 어때'],
  ['냉아 날씨 어때', '날씨 어때'],
  ['렝 오늘 일정', '오늘 일정'],
  ['Rang what time', 'what time'],
  ['  랭아… 청약 있어?', '청약 있어?'],
];

describe('호출어 판정', () => {
  it('오탐 문장 23개에 반응하지 않는다(오탐률 0/23)', () => {
    const fp = NEGATIVE.filter((s) => matchWake(s).matched);
    expect(NEGATIVE).toHaveLength(23);
    expect(fp).toEqual([]);
  });

  it.each(POSITIVE)('“%s” 은 호출로 인정하고 뒤 명령을 떼어 낸다', (input, command) => {
    const m = matchWake(input);
    expect(m.matched).toBe(true);
    expect(m.command).toBe(command);
  });

  it.each([
    ['냉 유튜브 열어줘', '유튜브 열어줘'],
    ['랭유튜브 열어줘', '유튜브 열어줘'],
    ['야 랭 네이버 열어줘', '네이버 열어줘'],
    ['아 그래서 랭 네이버 열어줘', '네이버 열어줘'],
    ['랭 아 드라이브 열어줘', '드라이브 열어줘'],
    ['헤이 랭', ''],
    ['랭님 지메일 열어줘', '지메일 열어줘'],
  ])('비슷하게 적힌 “%s” 도 여는 말이면 받는다(D-95)', (input, command) => {
    expect(matchWake(input)).toEqual({ matched: true, command });
  });
  it('비슷한 소리라도 아는 것을 여는 말이 아니면 받지 않는다(D-95)', () => {
    for (const t of ['냉', '냉장고 열어줘', '은행 열어줘', '랭크 유튜브 열어줘', '프랭크 유튜브 열어줘', '유튜브 열어줘', '야 랭킹 보여줘', '행 창문 열어줘']) expect(matchWake(t).matched, t).toBe(false);
  });
});
