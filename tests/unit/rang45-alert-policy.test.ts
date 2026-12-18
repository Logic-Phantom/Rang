// R45-04 알림 정책(순수 함수)
import { describe, expect, it } from 'vitest';
import { decide, DAILY_CAP } from '../../worker/src/alerts/policy';
import { changeToAlert } from '../../worker/src/alerts/cause';

const base = { explicit: false, muted: false, snoozedUntil: null, now: new Date('2026-12-18T01:00:00Z'), quiet: false, p0AtNight: false, sentToday: 0 };

describe('R45-04 알림 정책', () => {
  it('P0~P4 기본 결정', () => {
    expect(decide({ ...base, priority: 'P0' })).toBe('send');
    expect(decide({ ...base, priority: 'P1' })).toBe('send');
    expect(decide({ ...base, priority: 'P2' })).toBe('bundle');
    expect(decide({ ...base, priority: 'P3' })).toBe('app');
    expect(decide({ ...base, priority: 'P4' })).toBe('log');
  });
  it('조용한 시간: P0 도 기다리고, 사용자가 켠 경우만 예외. 사용자가 시각을 정한 것은 보낸다', () => {
    expect(decide({ ...base, priority: 'P0', quiet: true })).toBe('hold_quiet');
    expect(decide({ ...base, priority: 'P0', quiet: true, p0AtNight: true })).toBe('send');
    expect(decide({ ...base, priority: 'P1', quiet: true, p0AtNight: true })).toBe('hold_quiet');
    expect(decide({ ...base, priority: 'P1', quiet: true, explicit: true })).toBe('send');
  });
  it('하루 상한·끄기·미룸', () => {
    expect(decide({ ...base, priority: 'P1', sentToday: DAILY_CAP })).toBe('bundle');
    expect(decide({ ...base, priority: 'P0', muted: true })).toBe('muted');
    expect(decide({ ...base, priority: 'P1', snoozedUntil: new Date('2026-12-18T02:00:00Z') })).toBe('snoozed');
  });
  it('같은 원인 ID 는 근거(서비스 key)가 있을 때만', () => {
    const map = { labels: { chiply: '칩플리' }, links: {} };
    const gh = changeToAlert({ source: 'workflow:chiply', category: 'workflow', kind: 'run_failed', severity: 'critical', title: '칩플리 실패', fingerprint: 'w1' }, map);
    const hq = changeToAlert({ source: 'hq', category: 'automation', kind: 'ok_to_failed', severity: 'critical', title: '칩플리 자동화 실패 전환', ref: '7', fingerprint: 'h1' }, map);
    const br = changeToAlert({ source: 'brief', category: 'automation', kind: 'missed_run', severity: 'normal', title: '칩플리(증시) 오늘 실행 누락', fingerprint: 'brief:missing:chiply:2026-12-18' }, map);
    const other = changeToAlert({ source: 'hq', category: 'automation', kind: 'ok_to_failed', severity: 'critical', title: '블로그 백업 자동화 실패 전환', ref: '9', fingerprint: 'h2' }, map);
    const key = (r: ReturnType<typeof changeToAlert>) => (r && 'candidate' in r ? r.candidate.causeKey : null);
    expect([key(gh), key(hq), key(br)]).toEqual(['svc:chiply', 'svc:chiply', 'svc:chiply']);
    expect(key(other)).toBe('hq:project:9');
    expect(changeToAlert({ source: 'workflow:chiply', category: 'workflow', kind: 'run_completed', severity: 'normal', title: 'ok', fingerprint: 'w2' }, map)).toEqual({ resolve: 'svc:chiply' });
  });
});
