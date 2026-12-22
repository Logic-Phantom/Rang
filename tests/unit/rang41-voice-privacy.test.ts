// R41-03: 음성 승인 규칙 + 개인정보 정책(분류 × 목적지)
import { describe, expect, it } from 'vitest';
import { approvalTarget, isEcho, targetMatches, voiceApprovalCheck } from '../../shared/voice';
import { matchDecision } from '../../src/voice/wake';
import { classifyText, egress, logSafe, POLICY } from '../../worker/src/privacy/policy';
import { claudeAskUrl } from '../../worker/src/claude/jobs';

const NOW = Date.parse('2026-12-18T00:00:00Z');
const card = (risk: string, agoSec = 10) => ({ risk, createdAt: new Date(NOW - agoSec * 1000).toISOString(), title: '칩플리 다시 돌리기', what: 'CHIPLY daily.yml 워크플로를 다시 실행' });
const check = (transcript: string, c = card('A2'), extra: Partial<{ pendingCards: number; sameSession: boolean }> = {}) =>
  voiceApprovalCheck({ transcript, card: c, now: NOW, pendingCards: 1, sameSession: true, ...extra });

describe('R41-03 음성 승인', () => {
  it('A1: "승인" 만으로 2분 안에 된다, 2분 지나면 만료', () => {
    expect(check('승인', card('A1'))).toBeNull();
    expect(check('랭아 승인해 줘', card('A1'))).toBeNull();
    expect(check('승인', card('A1', 121))).toBe('expired');
  });
  it('A2: 대상 이름이 맞을 때만', () => {
    expect(check('승인')).toBe('target');
    expect(check('칩플리 승인')).toBeNull();
    expect(check('칩플리를 승인해')).toBeNull();
    expect(check('일정 승인')).toBe('target');
    expect(check('자비스 승인')).toBe('target');
  });
  it('A3·A4 는 음성으로 승인하지 않는다(카드만)', () => {
    expect(check('칩플리 승인', card('A3'))).toBe('risk');
    expect(check('승인', card('A4'))).toBe('risk');
  });
  it('부정·여러 카드·다른 세션은 거부', () => {
    expect(check('승인하지 마')).toBe('negated');
    expect(check('칩플리 승인 취소')).toBe('negated');
    expect(check('아니 승인 말고')).toBe('negated');
    expect(check('칩플리 승인', card('A2'), { pendingCards: 2 })).toBe('multiple');
    expect(check('칩플리 승인', card('A2'), { sameSession: false })).toBe('session');
  });
  it('화면 판정: "승인하지 마" 는 거절, "<대상> 승인" 은 승인 시도', () => {
    expect(matchDecision('승인하지 마')).toBe('reject');
    expect(matchDecision('승인 취소')).toBe('reject');
    expect(matchDecision('칩플리 승인')).toBe('approve');
    expect(matchDecision('승인')).toBe('approve');
    expect(matchDecision('오늘 날씨 어때')).toBeNull();
    expect(approvalTarget('랭아 칩플리 승인해')).toBe('칩플리');
    expect(targetMatches('칩플리', card('A2'))).toBe(true);
  });
  it('TTS 에코: 방금 읽은 말이 3초 안에 다시 들리면 버린다', () => {
    const spoken = { text: '칩플리 다시 돌리기: 진행하려면 “칩플리 승인”, 그만두려면 “거절”이라고 말해 주세요.', endedAt: NOW - 1000 };
    expect(isEcho('칩플리 승인', spoken, NOW)).toBe(true);
    expect(isEcho('칩플리 승인', { ...spoken, endedAt: NOW - 5000 }, NOW)).toBe(false);
    expect(isEcho('칩플리 승인', { ...spoken, endedAt: Number.POSITIVE_INFINITY }, NOW)).toBe(true);
    expect(isEcho('자비스 알려줘', spoken, NOW)).toBe(false);
  });
});

// 가짜 식별자(실제 사람 것 아님): 주민번호 형식·Luhn 통과 테스트 카드·계좌 문맥·토큰 모양
const FAKE = { rrn: '900101-1234567', card: '4111 1111 1111 1111', account: '계좌번호 110-123-456789', token: 'sk-ant-FAKEFAKEFAKEFAKE1234' };

describe('R41-03 개인정보 정책', () => {
  it('분류: 일반 / 생활 / 금액 / 식별 번호 / 비밀', () => {
    expect(classifyText('광합성이 뭐야')).toEqual(['general']);
    expect(classifyText('넷플릭스 구독 해지일')).toContain('life');
    expect(classifyText('이번 달 13,500원 나갔어')).toContain('financial');
    expect(classifyText(`주민번호 ${FAKE.rrn}`)).toContain('identifier');
    expect(classifyText('인증번호: 482913')).toContain('credential');
  });
  it('Gemini 는 일반만, 개인 맥락이 섞이면 보내지 않는다', () => {
    expect(egress('gemini', '광합성이 뭐야').allowed).toBe(true);
    expect(egress('gemini', '내 보험 계약 언제 끝나').allowed).toBe(false);
    expect(egress('gemini', `카드 ${FAKE.card} 뭐야`).allowed).toBe(false);
  });
  it('PC 러너: 자동 질문은 일반만, 승인 카드는 식별 번호를 가리고 비밀은 금지', () => {
    expect(egress('pc_runner', '내 주문 내역 찾아줘').allowed).toBe(false);
    const ok = egress('pc_runner_approved', `내 주문 찾아줘 ${FAKE.card}`);
    expect(ok.allowed).toBe(true);
    expect(ok.text).not.toContain('4111');
    expect(egress('pc_runner_approved', '비밀번호: hunter22 로 로그인해서').allowed).toBe(false);
  });
  it('URL 쿼리·서비스 워커 캐시에는 개인 내용이 없다', () => {
    expect(claudeAskUrl('광합성 설명')).toContain('?q=');
    expect(claudeAskUrl(`내 계좌 ${FAKE.account} 확인`)).toBe('https://claude.ai/new');
    expect(Object.keys(POLICY.sw_cache)).toHaveLength(0);
  });
  it('연락처와 여러 금액 표기를 놓치지 않는다', () => {
    for (const s of ['010-1234-5678 누구 번호야', '01012345678 스팸인지', 'hong@example.com 이 누구야']) {
      expect(classifyText(s), s).toContain('identifier');
      expect(egress('gemini', s).allowed, s).toBe(false);
      expect(claudeAskUrl(s), s).toBe('https://claude.ai/new');
    }
    for (const s of ['USD 20.00 결제', '$20 환율', '집값 5억', '3만 5천원', '3천만 모으기', '300엔', '20유로']) expect(classifyText(s), s).toContain('financial');
  });
  it('돈이 아닌 큰 수와 낱말은 일반 질문으로 둔다', () => {
    for (const s of ['지구는 45억 년 됐어?', '인구 3천만 명인 나라', '헌법 3조 알려줘', 'V8 엔진 원리', '유로 2024 우승국', '2024 유로 축구 우승국', '4기통 2엔진 비행기']) expect(classifyText(s), s).toEqual(['general']);
  });
  it('로그: 가짜 식별자가 원문으로 남지 않는다', () => {
    const line = logSafe(`fail ${FAKE.rrn} ${FAKE.card} ${FAKE.account} Bearer ${FAKE.token}`, 1000);
    for (const v of [FAKE.rrn, FAKE.card, '110-123-456789', FAKE.token]) expect(line).not.toContain(v);
  });
});
