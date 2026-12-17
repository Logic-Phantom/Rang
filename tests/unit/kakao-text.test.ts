import { describe, expect, it } from 'vitest';
import { formatKakaoText, KAKAO_TEXT_LIMIT } from '../../worker/src/notify/kakaoText';

const DIGEST = [
  '오늘 할 일 정리: 오늘 확인할 일 3개, 일정 0개, 놓치기 쉬운 일 2개.',
  '',
  '[가장 중요한 일]',
  '1. 새 장애: [이상 징후] repovault 실행 시간이 평소의 58.9배(653분, 중앙값 11분)',
  '2. GitHub 프로필 (Logic-Phantom) 자동화 실패 전환 · 정상이던 작업이 실패로 바뀌었어요.',
  '3. 새 장애: 최근 실행 실패(Generate Contribution Snake): GitHub Actions failure',
  '',
  '[일정]',
  '— 없음',
  '',
  '[놓치기 쉬운 일]',
  '— SOX -3.07%',
  '',
  '[데이터 상태]',
  '— 날씨: 오늘 것 아님 · 마지막 갱신 12/16(수) 01:00',
].join('\n');

describe('카톡 알림 문구', () => {
  it('긴 브리핑은 제목·요약·가장 중요한 일만, 200자 안', () => {
    const t = formatKakaoText(DIGEST);
    expect(t.length).toBeLessThanOrEqual(KAKAO_TEXT_LIMIT);
    expect(t.split('\n')[0]).toBe('[랭] 오늘 할 일 정리');
    expect(t).toContain('\n1. 새 장애: repovault');
    expect(t).not.toContain('[이상 징후]');
    expect(t).not.toContain('정상이던 작업이');
    expect(t).not.toContain('데이터 상태');
    expect(t).toMatch(/외 1건$/);
  });

  it('변화 묶음은 줄마다 하나, 같은 대상은 한 번', () => {
    const t = formatKakaoText('변화 3건: SOX +5.99% / 청약 마감 임박: 서초 아트팰리스 접수중 ~12/17 마감 D-day / 청약 신규: 서초 아트팰리스 접수중 ~12/17 마감 D-day');
    expect(t).toBe('[랭] 변화 3건\n· SOX +5.99%\n· 청약 마감 임박: 서초 아트팰리스 접수중 ~12/17 마감 D-day');
  });

  it('중요 알림은 종류를 제목으로, 태그는 뺀다', () => {
    expect(formatKakaoText('중요: 새 장애: [이상 징후] repovault 실행 시간이 평소의 58.9배')).toBe('[랭] 중요 · 새 장애\nrepovault 실행 시간이 평소의 58.9배');
  });

  it('리마인더·작업·Claude 결과', () => {
    expect(formatKakaoText('우산 챙기기', '리마인더')).toBe('[랭] 리마인더\n우산 챙기기');
    expect(formatKakaoText('작업 “이번 주 일정 정리”: 확인이 필요해요.')).toBe('[랭] 작업 확인 필요\n“이번 주 일정 정리”');
    expect(formatKakaoText('작업 “보고서”을(를) 끝냈어요.')).toBe('[랭] 작업 완료\n“보고서”');
    expect(formatKakaoText('Claude 가 찾았어요: **M5** 맥북 에어입니다. 리뷰는 좋아요.')).toBe('[랭] Claude 답변\nM5 맥북 에어입니다.\n리뷰는 좋아요.');
  });

  it('무엇이 와도 200자를 넘지 않는다', () => {
    const items = Array.from({ length: 30 }, (_, i) => `항목${i} ${'가'.repeat(80)}`);
    for (const raw of [`변화 30건: ${items.join(' / ')}`, '가'.repeat(1000), `루틴: ${'나'.repeat(500)}`]) {
      expect(formatKakaoText(raw).length).toBeLessThanOrEqual(KAKAO_TEXT_LIMIT);
    }
    expect(formatKakaoText(`변화 30건: ${items.join(' / ')}`)).toMatch(/외 \d+건$/);
  });
});
