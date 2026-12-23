import { describe, expect, it } from 'vitest';
import { formatKakaoAlerts, formatKakaoText, KAKAO_TEXT_LIMIT } from '../../worker/src/notify/kakaoText';

const MISS = '예정 실행 시간이 지났지만 새 실행 기록이 없습니다.';
const DIGEST = [
  '오늘 할 일 정리: 오늘 확인할 일 3개, 일정 1개, 놓치기 쉬운 일 2개.',
  '',
  '[가장 중요한 일]',
  '1. 새 장애: [이상 징후] repovault 실행 시간이 평소의 58.9배(653분, 중앙값 11분)',
  '2. GitHub 프로필 (Logic-Phantom) 자동화 실패 전환 · 정상이던 작업이 실패로 바뀌었어요.',
  '3. 내일 넷플릭스 결제 예정',
  '',
  '[일정]',
  '— 14:00~15:00 치과 · 강남',
  '',
  '[놓치기 쉬운 일]',
  '— SOX -3.07%',
  '',
  '[선택해서 할 수 있는 일]',
  '— 09:00 루틴: 아침 정리',
  '',
  '[데이터 상태]',
  '— 날씨: 오늘 것 아님 · 마지막 갱신 12/16(수) 01:00',
].join('\n');

describe('카톡 문구: 장애', () => {
  it('"새 장애"는 어디서·무슨 일·할 일로 풀어 쓴다', () => {
    const t = formatKakaoAlerts([{ title: `새 장애: 팩폭AI (Instagram) — ${MISS}` }]);
    expect(t).toBe('⚠️ 랭 | 자동화 확인\n\n🟡 팩폭AI (Instagram)\n예정된 시간에 실행되지 않았어요\n\n👉 HQ에서 실행 기록 확인, 없으면 다시 실행');
    // 예전 경로(문장으로 온 것)도 같은 모양
    expect(formatKakaoText(`중요: 새 장애: 팩폭AI (Instagram) — ${MISS}`)).toBe(t);
  });

  it('HQ 사유를 쉬운 말로 옮기고, 실패는 빨간 원·나머지는 노란 원', () => {
    const one = (reason: string) => formatKakaoAlerts([{ title: `새 장애: 칩플리 — ${reason}` }]);
    expect(one('최근 실행 실패(daily): GitHub Actions failure')).toContain('🔴 칩플리\n마지막 실행이 실패했어요\n\n👉 HQ에서 실패 원인 확인 후 다시 실행');
    expect(one('instagram 게시 실패(190): 오늘의 릴스')).toContain('🔴 칩플리\ninstagram 게시가 실패했어요');
    expect(one('[이상 징후] daily 실행 시간이 평소의 58.9배(653분, 중앙값 11분)')).toContain('🟡 칩플리\n실행 시간이 평소의 58.9배(653분)');
    expect(one('실행 기록 수집 실패(HTTP_500). 프로젝트 자체 실패가 아닐 수 있습니다.')).toContain('🟡 칩플리\nHQ가 실행 기록을 읽지 못했어요');
    // 모르는 사유는 지어내지 않고 원문 그대로
    expect(one('처음 보는 사유입니다')).toContain('🟡 칩플리\n처음 보는 사유입니다\n\n👉 HQ에서 원인 확인');
    // 프로젝트 이름이 없으면 사유 안의 워크플로 이름
    expect(formatKakaoAlerts([{ title: '새 장애: 최근 실행 실패(Generate Contribution Snake): GitHub Actions failure' }])).toContain('🔴 Generate Contribution Snake\n');
  });

  it('여러 원본이 묶인 사건은 가장 급한 원본의 설명을 쓴다', () => {
    const t = formatKakaoAlerts([{ title: '칩플리 장애', detail: '줄1\n줄2', causes: [{ title: '칩플리(증시) 오늘 실행 누락' }, { title: '칩플리 daily 자동화 실행 실패' }] }]);
    expect(t).toContain('🔴 칩플리\n실행이 실패했어요');
  });

  it('이름을 모르는 장애 두 건을 하나로 합치지 않는다', () => {
    expect(formatKakaoAlerts([{ title: `새 장애: ${MISS}` }, { title: '새 장애: 3시간 넘게 실행 중입니다.' }])).toContain('자동화 확인 2건');
  });
});

describe('카톡 문구: 묶음', () => {
  it('한 줄에 하나씩, 급한 것 먼저, 같은 대상은 한 번', () => {
    const t = formatKakaoAlerts([
      { title: 'SOX +5.99%' },
      { title: '결제 임박: 넷플릭스 (12/24)' },
      { title: '청약 마감 임박: 서초 아트팰리스 ~12/17' },
      { title: '청약 신규: 서초 아트팰리스 ~12/17' },
      { title: '칩플리 자동화 실행 실패' },
    ]);
    expect(t).toBe('🔔 랭 | 알림 4건\n\n🔴 칩플리\n   └ 실행이 실패했어요\n📈 SOX +5.99%\n🟡 12/24 넷플릭스 결제 예정\n🟡 서초 아트팰리스 ~12/17\n   └ 청약 마감이 가까워요\n\n👉 HQ에서 실패 원인 확인 후 다시 실행');
  });

  it('문장으로 이어 붙인 묶음(알림 N건)도 줄을 나눈다', () => {
    const t = formatKakaoText('알림 2건: SOX +5.99% / 고정비 전월 대비 +20%');
    expect(t).toBe('🔔 랭 | 알림 2건\n\n📈 SOX +5.99%\n🟡 고정비가 지난달보다 20% 늘었어요');
  });

  it('할 일이 서로 다르면 어디서 볼지만 적는다', () => {
    const t = formatKakaoAlerts([{ title: 'A 자동화 실행 실패' }, { title: `새 장애: B — ${MISS}` }]);
    expect(t).toMatch(/👉 자동화 문제는 HQ에서 원인 확인$/);
  });
});

describe('카톡 문구: 오늘 할 일', () => {
  it('급한 것 먼저, 일정은 달력, 200자 안. 선택 항목·데이터 상태는 뺀다', () => {
    const t = formatKakaoText(DIGEST);
    expect(t.length).toBeLessThanOrEqual(KAKAO_TEXT_LIMIT);
    expect(t).toBe(
      '📋 랭 | 오늘 할 일 정리\n\n🔴 급함 1 · 🟡 챙기기 3 · 📅 일정 1\n\n🔴 GitHub 프로필 (Logic-Phantom)\n   └ 자동화가 실패로 바뀌었어요\n🟡 repovault\n   └ 실행 시간이 평소의 58.9배(653분)\n🟡 내일 넷플릭스 결제 예정\n📅 14:00~15:00 치과 · 강남\n📉 SOX -3.07%',
    );
  });

  it('챙길 일이 없는 날은 체크 한 줄', () => {
    expect(formatKakaoText('오늘 할 일: 오늘 따로 챙길 일은 찾지 못했어요.\n\n[가장 중요한 일]\n— 없음\n\n[일정]\n— 없음')).toBe('📋 랭 | 오늘 할 일\n\n✅ 오늘 따로 챙길 일은 찾지 못했어요.');
  });
});

describe('카톡 문구: 그 밖', () => {
  it('리마인더는 사용자가 적은 말을 풀이하지 않는다', () => {
    expect(formatKakaoText('우산 챙기기', '리마인더')).toBe('⏰ 랭 | 리마인더\n\n우산 챙기기');
    expect(formatKakaoText('새 장애: 확인하기', '리마인더')).toBe('⏰ 랭 | 리마인더\n\n새 장애: 확인하기');
  });

  it('작업·Claude·저녁 정리', () => {
    expect(formatKakaoText('작업 “이번 주 일정 정리”: 확인이 필요해요.')).toBe('📝 랭 | 작업 확인 필요\n\n🟡 “이번 주 일정 정리”\n확인을 기다리고 있어요\n\n👉 랭 작업함에서 답해 주세요');
    expect(formatKakaoText('작업 “보고서”을(를) 끝냈어요.')).toBe('📝 랭 | 작업 완료\n\n✅ “보고서”\n작업을 끝냈어요');
    expect(formatKakaoText('Claude 가 찾았어요: **M5** 맥북 에어입니다. 리뷰는 좋아요.')).toBe('💬 랭 | Claude 답변\n\nM5 맥북 에어입니다.\n리뷰는 좋아요.');
    expect(formatKakaoText('저녁 정리: 완료 3건, 남은 일 2건, 내일 일정 0건')).toBe('🌙 랭 | 저녁 정리\n\n✅ 완료 3건\n🟡 남은 일 2건\n\n👉 남은 일은 랭에서 내일로 옮기기');
  });

  it('루틴 결과 목록은 줄을 살린다', () => {
    expect(formatKakaoText('아침 브리핑: 오늘 챙길 것만 추렸어요.\n날씨: 8~9도\n고정비: 이번 달 43만원\n  내일 넷플릭스\n청약: 아직 안 들어옴')).toBe('☀️ 랭 | 아침 브리핑\n\n✅ 날씨 — 8~9도\n✅ 고정비 — 이번 달 43만원\n⏳ 청약 — 아직 안 들어옴');
    expect(formatKakaoText('다음 주 일정 2개\n— 12/28 14:00 회의\n— 12/29 종일 휴가')).toBe('📅 랭 | 다음 주 일정 2개\n\n· 12/28 14:00 회의\n· 12/29 종일 휴가');
  });

  it('무엇이 와도 200자를 넘지 않고 이모지가 반으로 잘리지 않는다', () => {
    const items = Array.from({ length: 30 }, (_, i) => `항목${i} ${'가'.repeat(80)}`);
    for (const raw of [`변화 30건: ${items.join(' / ')}`, '가'.repeat(1000), '😀'.repeat(300), `루틴: ${'나'.repeat(500)}`, `목록\n${items.map((x) => `— ${x}`).join('\n')}`]) {
      const t = formatKakaoText(raw);
      expect(t.length).toBeLessThanOrEqual(KAKAO_TEXT_LIMIT);
      expect(t).not.toMatch(/\p{Surrogate}/u);
    }
    expect(formatKakaoAlerts(items.map((title) => ({ title })))).toMatch(/외 \d+건은 랭에서 확인$/);
  });
});
