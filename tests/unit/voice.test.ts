// 음성 대화: 음성 승인 판정, 읽을 문장 줄이기, 음성 승인 가능 조건
import { matchDecision } from '../../src/voice/wake';
import { spokenApproval, spokenText, voiceApprovable } from '../../src/voice/spoken';

describe('음성 승인 판정', () => {
  it.each(['승인', '승인해', '승인해 줘', '승인할게요', '랭 승인', '승인!'])('승인: %s', (t) => expect(matchDecision(t)).toBe('approve'));
  it.each(['거절', '거절해', '취소해 줘', '하지 마', '안 해요'])('거절: %s', (t) => expect(matchDecision(t)).toBe('reject'));
  // 짧고 흔한 대답·문장 속 낱말은 결정으로 보지 않는다(오인식으로 실행되지 않게)
  it.each(['응', '네', '좋아', '그래', '해 줘', '승인 대기 몇 개야', '승인한 거 취소할 수 있어?', '내일 일정 취소해 줘', '오늘 할 일 정리해 줘'])('결정 아님: %s', (t) =>
    expect(matchDecision(t)).toBeNull(),
  );
});

describe('읽을 문장', () => {
  it('머리말·글머리·주소·출처 번호를 걷고 앞부분만 읽는다', () => {
    const full = '오늘 확인할 일 2개, 일정 0개.\n\n[가장 중요한 일]\n1. HQ 장애: 실행 시간이 평소의 25배\n2. 청약: 접수중 ~12/17 마감 D-1\n\n[일정]\n— 없음\n[1] Alarms https://example.com/a';
    const s = spokenText(full);
    expect(s.startsWith('오늘 확인할 일 2개, 일정 0개.')).toBe(true);
    expect(s).not.toMatch(/\[|https?:|—/);
    expect(s.length).toBeLessThanOrEqual(200);
  });
  it('짧은 답은 그대로', () => expect(spokenText('12월 18일(금) 오후 3시에는 비어 있어요.')).toBe('12월 18일(금) 오후 3시에는 비어 있어요.'));
  it('긴 답은 화면을 보라고 덧붙인다', () => expect(spokenText(Array.from({ length: 12 }, (_, i) => `${i + 1}. 확인할 일이 하나 더 있습니다 번호 ${i}`).join('\n'))).toContain('나머지는 화면에 있어요.'));
  it('승인 카드는 무엇을 할지와 말하는 방법을 읽는다', () => {
    expect(spokenApproval({ title: '일정 등록', what: '“치과” 12월 18일(금) 오후 3시~16:00', risk: 'A3' }, true)).toBe('일정 등록: 치과 12월 18일(금) 오후 3시부터 오후 4시까지. 진행하려면 “승인”, 그만두려면 “거절”이라고 말해 주세요.');
    expect(spokenApproval({ title: '일정 등록', what: '치과', risk: 'A3' }, false)).toContain('화면에서 승인해 주세요');
  });
});

describe('음성 승인 가능 조건', () => {
  const now = new Date('2026-12-16T05:00:00Z').getTime();
  const at = (sec: number) => new Date(now - sec * 1000).toISOString();
  it('A1·A2 이고 2분 이내만(랭 4.1: A3 는 음성으로 카드만 만들고 승인은 화면에서)', () => {
    expect(voiceApprovable({ risk: 'A3', status: 'awaiting_approval', createdAt: at(30) }, now)).toBe(false);
    expect(voiceApprovable({ risk: 'A2', status: 'awaiting_approval', createdAt: at(30) }, now)).toBe(true);
    expect(voiceApprovable({ risk: 'A1', status: 'awaiting_approval', createdAt: at(119) }, now)).toBe(true);
    expect(voiceApprovable({ risk: 'A3', status: 'awaiting_approval', createdAt: at(121) }, now)).toBe(false);
    expect(voiceApprovable({ risk: 'A4', status: 'awaiting_approval', createdAt: at(5) }, now)).toBe(false);
    expect(voiceApprovable({ risk: 'A3', status: 'running', createdAt: at(5) }, now)).toBe(false);
  });
});
