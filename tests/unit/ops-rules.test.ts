// D-67 규칙(순수 함수): 건강검진 판단, 실행 요약 해석, 중요도, 원본 주소, 초안.
import { describe, expect, it } from 'vitest';
import { cycleOf, judge, modelReplaced, parseRunSummary, type HealthInput, type RunObs } from '../../worker/src/ops/health';
import { boardText, importanceOf } from '../../worker/src/ops/inbox';
import { safeLink } from '../../worker/src/ops/links';
import { bucketsOf, draftRecord, sensitivityOf } from '../../worker/src/ops/records';

const at = (s: string) => new Date(`${s}+09:00`);
const schedule = { times: ['07:00', '08:30'] }; // 허용 지연 2시간 → 10:30
const r = (s: string, status: RunObs['status']): RunObs => ({ at: at(s).toISOString(), status, url: null });
const good = { at: at('2026-12-23T07:20:00').toISOString(), current: true, empty: false };
const summary = { schema_version: 1, status: 'PASS', model_requested: 'gemini-3.8-flash', model_actual: 'gemini-3.8-flash-001', fallback_used: false, analytics_status: 'ok', error_code: null };
const state = (i: Partial<HealthInput>) => judge({ now: at('2026-12-23T12:00:00'), schedule, runs: [r('2026-12-23T07:05:00', 'completed')], ...i }).state;

describe('건강검진 규칙', () => {
  it('실행과 결과물을 모두 봤을 때만 정상이다', () => {
    expect(state({ output: good })).toBe('ok');
    expect(state({})).toBe('ran');
    expect(state({ output: null })).toBe('ran');
  });
  it('실패·예비 실행 대기·반복 실패를 구분한다', () => {
    const runs = [r('2026-12-23T07:05:00', 'failed'), r('2026-12-22T07:05:00', 'completed')];
    expect(state({ runs })).toBe('failed');
    expect(state({ runs, now: at('2026-12-23T08:00:00') })).toBe('waiting');
    expect(state({ runs: ['23', '22', '21'].map((d) => r(`2026-12-${d}T07:05:00`, 'failed')) })).toBe('failed_repeat');
    // 예비 실행이 성공했으면 앞의 실패는 문제가 아니다
    expect(state({ runs: [r('2026-12-23T08:31:00', 'completed'), r('2026-12-23T07:05:00', 'failed')], output: good })).toBe('ok');
  });
  it('GitHub 지연은 허용 시간이 지나야 누락이다', () => {
    const runs = [r('2026-12-22T07:05:00', 'completed')];
    expect(state({ runs, now: at('2026-12-23T10:29:00') })).toBe('waiting');
    expect(state({ runs, now: at('2026-12-23T10:31:00') })).toBe('missed');
    expect(state({ runs: [], now: at('2026-12-23T10:31:00') })).toBe('missed');
    expect(state({ runs: [r('2026-12-23T07:05:00', 'running')] })).toBe('waiting');
    expect(state({ runs: [r('2026-12-23T07:05:00', 'cancelled')] })).toBe('unknown');
  });
  it('외부 예약이 GitHub 예약보다 먼저 돌린 실행도 이번 주기다(2026-12-23 오탐: 06:50 실행을 07:26 예약의 누락으로 봄)', () => {
    const s = { times: ['07:26', '08:49'] };
    expect(state({ schedule: s, runs: [r('2026-12-23T06:50:00', 'completed')], output: good })).toBe('ok');
    expect(state({ schedule: s, runs: [r('2026-12-22T08:50:00', 'completed')] })).toBe('missed');
  });
  it('새로 만든 작업은 첫 예정 시각 전까지 누락이 아니다', () => {
    const weekly = { schedule: { times: ['19:23'], dow: 0 }, since: '2026-12-22', runs: [] };
    expect(state(weekly)).toBe('waiting');
    expect(state({ ...weekly, now: at('2026-12-27T21:24:00') })).toBe('missed');
  });
  it('성공한 실행이라도 결과물이 비었거나 오래됐으면 문제다', () => {
    expect(state({ output: { ...good, empty: true } })).toBe('empty_output');
    expect(state({ output: { ...good, current: false } })).toBe('stale');
    expect(state({ output: { ...good, current: false }, now: at('2026-12-23T09:00:00') })).toBe('ran');
  });
  it('볼 길이 없으면 미연결, 읽기 실패는 판단 보류다', () => {
    expect(state({ runs: null, runsReason: '권한 없음' })).toBe('unlinked');
    expect(state({ runs: null, runsError: true })).toBe('unknown');
    expect(state({ runs: null, output: null })).toBe('unlinked');
    expect(state({ runs: null, output: good })).toBe('ok');
    expect(state({ runs: null, output: { ...good, current: false } })).toBe('stale');
  });
  it('실행 요약의 폴백·권한 이상·모르는 버전을 구분한다', () => {
    const s = (o: object) => state({ output: good, summary: { ...summary, ...o } });
    expect(s({})).toBe('ok');
    expect(s({ fallback_used: true, model_actual: 'gemini-3.5-flash-lite' })).toBe('fallback');
    expect(s({ model_actual: 'gemini-3.8-flash-lite' })).toBe('fallback');
    expect(s({ analytics_status: 'api_disabled' })).toBe('source_error');
    expect(s({ analytics_status: 'no_scope' })).toBe('source_error');
    expect(s({ analytics_status: 'none' })).toBe('ok');
    expect(s({ status: 'FAIL' })).toBe('failed');
    expect(s({ status: 'PARTIAL' })).toBe('unknown');
    expect(s({ schema_version: 2 })).toBe('unknown');
    expect(state({ output: good, summary: null })).toBe('unknown');
    expect(parseRunSummary('PASS')).toBeNull();
    expect(modelReplaced({ model_requested: 'gemini-3.8-flash', model_actual: 'models/gemini-3.8-flash-preview-09-2026' })).toBe(false);
  });
  it('매주 하는 작업은 그 요일만 본다. 자정과 첫 시각 사이는 어제 주기다', () => {
    expect(cycleOf({ times: ['19:23'], dow: 0 }, at('2026-12-23T12:00:00')).day).toBe('2026-12-20');
    expect(cycleOf(schedule, at('2026-12-23T00:30:00')).day).toBe('2026-12-22');
  });
});

describe('인박스 규칙', () => {
  const now = at('2026-12-23T12:00:00');
  const row = { priority: 'P3', kind: 'health', due_at: null, occurrences: 1, user_importance: null, source_refs: '[]' };
  it('중요도는 이유를 남기고, 사용자가 정한 값이 앞선다', () => {
    expect(importanceOf(row, now)).toEqual({ level: 'low', why: ['자동화 건강검진 기본값'] });
    expect(importanceOf({ ...row, due_at: at('2026-12-23T20:00:00').toISOString() }, now)).toMatchObject({ level: 'high', why: [expect.any(String), '24시간 안에 마감'] });
    expect(importanceOf({ ...row, due_at: at('2026-12-22T20:00:00').toISOString() }, now).level).toBe('urgent');
    expect(importanceOf({ ...row, source_refs: '[{"ref":"failed_repeat"}]' }, now).level).toBe('high');
    expect(importanceOf({ ...row, occurrences: 3 }, now).level).toBe('high');
    expect(importanceOf({ ...row, priority: 'P0', user_importance: 'low' }, now).level).toBe('low');
  });
  it('생활·금액·혜택 이름은 서버에서 뺀다', () => {
    const t = (kind: string, title: string, detail: string | null = null) => JSON.stringify(boardText({ kind, title, detail, sensitivity: null, source_refs: '[]' }));
    expect(t('life_due', '내일 넷플릭스 결제 17,000원')).not.toMatch(/넷플릭스|17,000/);
    expect(t('fixedcost', '고정비 전월 대비 +12%')).not.toMatch(/12/);
    expect(t('cheongyak', '난임 시술비 지원 새로 열림')).not.toMatch(/난임/);
    expect(t('cheongyak', '새 공고', '한부모 가족 지원금')).not.toMatch(/한부모/);
    expect(t('claude', '결과: 3만 5천원, 010-1234-5678')).not.toMatch(/3만|1234/);
    expect(t('workflow_failed', '칩플리 실행 실패')).toContain('칩플리 실행 실패');
  });
  it('원본 주소는 허용한 곳만 남긴다', () => {
    expect(safeLink('https://github.com/Logic-Phantom/CHIPLY/actions/runs/1')).toContain('/runs/1');
    for (const bad of ['javascript:alert(1)', 'http://github.com/Logic-Phantom/x', 'https://github.com/other/x', 'https://github.com.evil.test/Logic-Phantom/x', 'https://u:p@github.com/Logic-Phantom/x', '없는 주소', '', null]) expect(safeLink(bad)).toBeNull();
  });
});

describe('결정·약속 규칙', () => {
  const now = at('2026-12-23T12:00:00');
  it('초안: 확정이 아닌 말은 검토 후보, 없는 날짜는 비운다', () => {
    expect(draftRecord('도메인을 옮길까 생각 중', now)).toMatchObject({ kind: 'decision', tentative: true, dueDate: null, reviewDate: null });
    expect(draftRecord('12월 30일까지 문서 정리', now)).toMatchObject({ kind: 'commitment', tentative: false, dueDate: '2026-12-30', reviewDate: null });
    expect(draftRecord('12월 30일에 다시 확인', now)).toMatchObject({ dueDate: null, reviewDate: '2026-12-30' });
    expect(draftRecord('D1을 쓰기로 결정', now)).toMatchObject({ kind: 'decision', tentative: false });
  });
  it('건강·돈·연락처가 있으면 비공개로 올리고, 고른 비공개는 낮추지 않는다', () => {
    for (const t of ['병원 예약 확인', '보증금 500만원 송금', '010-1234-5678로 연락']) expect(sensitivityOf(t)).toBe('private');
    expect(sensitivityOf('문서 정리')).toBe('normal');
    expect(sensitivityOf('문서 정리', 'private')).toBe('private');
  });
  it('주간 검토 묶음', () => {
    const b = (o: object) => bucketsOf('commitment', { status: 'planned', due_date: null, review_date: null, status_at: now.toISOString(), ...o }, now);
    expect(b({ due_date: '2026-12-22' })).toEqual(['overdue']);
    expect(b({ due_date: '2026-12-30' })).toEqual(['week']);
    expect(b({ due_date: '2026-12-31' })).toEqual([]);
    expect(b({ review_date: '2026-12-01' })).toEqual(['week']);
    expect(b({ status: 'hold', status_at: '2026-11-01T00:00:00Z' })).toEqual(['long_hold']);
    expect(b({ status: 'done', due_date: '2026-12-01' })).toEqual([]);
  });
});
