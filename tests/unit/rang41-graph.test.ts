// 랭 4.1 R41-01 단계 의존성 그래프·최종 결과(순수 함수)
import { describe, expect, it } from 'vitest';
import { computeOutcome, readiness, stopsTask, validateGraph, type RunStep } from '../../worker/src/verify/graph';

const st = (seq: number, status: string, extra: Partial<RunStep> = {}): RunStep => ({ seq, status, error: null, dependsOn: [], required: true, onFailure: 'block', onRejected: 'block', verifyStatus: 'not_needed', ...extra });

describe('validateGraph', () => {
  it('없는 참조·자기 참조·순환·잘못된 번호를 거절한다', () => {
    expect(validateGraph([{ dependsOn: [2] }])).toMatchObject({ ok: false, error: { code: 'unknown_ref' } });
    expect(validateGraph([{ dependsOn: [1] }])).toMatchObject({ ok: false, error: { code: 'self_ref' } });
    expect(validateGraph([{ dependsOn: [2] }, { dependsOn: [3] }, { dependsOn: [1] }])).toMatchObject({ ok: false, error: { code: 'cycle' } });
    expect(validateGraph([{ dependsOn: [1.5] }, {}])).toMatchObject({ ok: false, error: { code: 'bad_ref' } });
  });
  it('뒤 단계에 기대는 단계는 선행 뒤로 정렬한다(나머지는 원래 순서)', () => {
    expect(validateGraph([{ dependsOn: [3] }, {}, {}])).toEqual({ ok: true, order: [2, 3, 1] });
    expect(validateGraph([{}, { dependsOn: [1] }, { dependsOn: [1, 2] }])).toEqual({ ok: true, order: [1, 2, 3] });
  });
});

describe('readiness', () => {
  it('선행이 끝나지 않았으면 기다리고, 거절·실패·확인 불가면 막는다', () => {
    const all = [st(1, 'waiting_approval'), st(2, 'pending', { dependsOn: [1] })];
    expect(readiness(all[1]!, all).state).toBe('wait');
    for (const dep of [st(1, 'skipped', { error: '사용자가 거절함' }), st(1, 'failed'), st(1, 'done', { verifyStatus: 'unknown' }), st(1, 'done', { verifyStatus: 'mismatch' })]) {
      const r = readiness(st(2, 'pending', { dependsOn: [1] }), [dep]);
      expect(r.state).toBe('blocked');
    }
    expect(readiness(st(2, 'pending', { dependsOn: [1] }), [st(1, 'done', { verifyStatus: 'verified' })]).state).toBe('ready');
    expect(readiness(st(2, 'pending', { dependsOn: [] }), [st(1, 'failed')]).state).toBe('ready');
  });
  it('막힌 단계에 기대는 단계도 막힌다(연쇄)', () => {
    const all = [st(1, 'failed'), st(2, 'skipped', { error: '선행 단계 1이(가) 실패이라 실행하지 않음', verifyStatus: 'blocked' }), st(3, 'pending', { dependsOn: [2] })];
    expect(readiness(all[2]!, all).state).toBe('blocked');
  });
});

describe('computeOutcome', () => {
  it('부분 완료·거절·확인 불가는 성공으로 세지 않는다', () => {
    expect(computeOutcome([st(1, 'done'), st(2, 'done', { verifyStatus: 'verified' })]).outcome).toBe('succeeded');
    expect(computeOutcome([st(1, 'done'), st(2, 'failed')]).outcome).toBe('partial');
    expect(computeOutcome([st(1, 'skipped', { error: '사용자가 거절함' })]).outcome).toBe('rejected');
    expect(computeOutcome([st(1, 'done', { verifyStatus: 'unknown' })]).outcome).toBe('unknown');
    expect(computeOutcome([st(1, 'failed'), st(2, 'skipped', { error: '사용자가 거절함' })]).outcome).toBe('failed');
    expect(computeOutcome([st(1, 'done')], true).outcome).toBe('cancelled');
  });
  it('필수가 아닌 단계의 실패는 결과에 넣지 않는다', () => {
    expect(computeOutcome([st(1, 'done'), st(2, 'failed', { required: false })]).outcome).toBe('succeeded');
  });
  it('stop 설정이면 작업을 멈춘다', () => {
    expect(stopsTask(st(1, 'failed', { onFailure: 'stop' }))).toBe(true);
    expect(stopsTask(st(1, 'failed'))).toBe(false);
    expect(stopsTask(st(1, 'skipped', { error: '사용자가 거절함', onRejected: 'stop' }))).toBe(true);
  });
});
