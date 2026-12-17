// 랭 3.0 순수 규칙: 상태 전이 · 권한 합치기 · 계획 검증 · 제안 계산 · 진단 요약 · 가리기.
import { describe, expect, it } from 'vitest';
import { AGENT_TASK_STATUSES, AGENT_TASK_TERMINAL, type AgentTaskStatus } from '../../shared/types';
import { canTransition, TRANSITIONS } from '../../worker/src/taskengine/states';
import { combinePolicy, CONNECTORS, defaultMode, modesFor } from '../../worker/src/hub/registry';
import { matchTemplate, MAX_PLAN_STEPS, validatePlan, deadlineFrom } from '../../worker/src/taskengine/planner';
import { computeCandidates, type ProactiveInput } from '../../worker/src/proactive/suggestions';
import { categoryOf, goalTitle, progressOf, targetDateFrom } from '../../worker/src/proactive/goals';
import { overallOf } from '../../worker/src/diag/selfcheck';
import { maskPersonal } from '../../worker/src/activity/log';
import { getTool } from '../../worker/src/agent/tools/registry';
import { isResumable } from '../../worker/src/taskengine/store';

const NOW = new Date('2026-12-15T00:00:00Z');

describe('상태 전이', () => {
  it('완료·취소·만료에서는 어디로도 가지 않는다(실패만 다시 시도 가능)', () => {
    for (const t of AGENT_TASK_TERMINAL.filter((x) => x !== 'failed')) for (const s of AGENT_TASK_STATUSES) expect(canTransition(t, s)).toBe(false);
  });
  it('멈춘 작업은 스스로 실행되지 않는다(재개만 queued)', () => {
    expect(canTransition('paused', 'running')).toBe(false);
    expect(canTransition('paused', 'queued')).toBe(true);
  });
  it('실패는 다시 시도(queued)로만 돌아간다', () => expect(TRANSITIONS.failed).toEqual(['queued']));
  it('승인 대기에서 바로 완료될 수 없다', () => expect(canTransition('pending_approval', 'completed')).toBe(false));
  it('모든 상태가 정의돼 있다', () => expect(Object.keys(TRANSITIONS).sort()).toEqual([...AGENT_TASK_STATUSES].sort()));
});

describe('권한 합치기(기존 A0~A4 보다 넓어질 수 없다)', () => {
  it('A4 는 무엇을 골라도 차단', () => {
    for (const m of ['allow', 'ask', 'deny'] as const) expect(combinePolicy('blocked', 'A4', m)).toBe('blocked');
    expect(modesFor('A4')).toEqual(['deny']);
  });
  it('A3 는 허용을 골라도 승인 필요', () => {
    expect(combinePolicy('required', 'A3', 'allow')).toBe('required');
    expect(modesFor('A3')).not.toContain('allow');
  });
  it('거부는 차단, 확인 필요는 승인', () => {
    expect(combinePolicy('none', 'A0', 'deny')).toBe('blocked');
    expect(combinePolicy('none', 'A1', 'ask')).toBe('required');
  });
  it('기본값: A0·A1 허용, A2·A3 확인, A4 거부', () => {
    expect(['A0', 'A1', 'A2', 'A3', 'A4'].map((r) => defaultMode(r as never))).toEqual(['allow', 'allow', 'ask', 'ask', 'deny']);
  });
  it('커넥터 액션의 위험도는 실제 도구 위험도와 같다', () => {
    for (const c of CONNECTORS)
      for (const a of c.actions)
        for (const t of a.tools) {
          const tool = getTool(t);
          expect(tool, t).not.toBeNull();
          expect(tool!.risk, t).toBe(a.risk);
        }
  });
});

describe('계획 검증', () => {
  it('없는 도구·계획 불가 도구·잘못된 입력은 뺀다', () => {
    const r = validatePlan([
      { title: '없음', tool: 'rm_rf', args: {} },
      { title: '기억 저장', tool: 'memory_propose', args: { text: 'x' } },
      { title: '재실행', tool: 'workflow_rerun', args: {} },
      { title: '변화', tool: 'changes_recent', args: {} },
    ]);
    expect(r.steps.map((s) => s.tool)).toEqual(['changes_recent']);
    expect(r.dropped.map((d) => d.reason)).toEqual(['없는 도구', '계획에 넣을 수 없는 도구', '입력값이 맞지 않음']);
  });
  it(`최대 ${MAX_PLAN_STEPS}단계`, () => {
    const r = validatePlan(Array.from({ length: 12 }, () => ({ title: 'x', tool: 'changes_recent', args: {} })));
    expect(r.steps).toHaveLength(MAX_PLAN_STEPS);
  });
  it('외부에 쓰는 단계만 재시작 불가(A0 만 자동 재개)', () => {
    expect(isResumable('A0')).toBe(true);
    expect(isResumable('A2')).toBe(false);
    expect(isResumable('A3')).toBe(false);
  });
  it('규칙 템플릿 매칭', () => {
    expect(matchTemplate('자동화 상태 확인하고 실패한 것 해결 방안 정리해 줘')?.type).toBe('automation_check');
    expect(matchTemplate('이번 주 일정 확인하고 중요한 것만 정리해 줘')?.type).toBe('week_schedule');
    expect(matchTemplate('생활비 분석해서 줄일 방법 알려 줘')?.type).toBe('spending_review');
    expect(matchTemplate('오늘 날씨 어때')).toBeNull();
  });
  it('“이번 주 안에” 마감은 이번 주 일요일 밤', () => {
    expect(deadlineFrom('이번 주 안에 처리해 줘', NOW)).toMatch(/^2026-12-20T14:59/);
  });
});

describe('제안 계산(코드 우선, 근거 없으면 없음)', () => {
  const base: ProactiveInput = { now: NOW, goals: [], tasks: [], failedRuns: [], fixedcostChanges: [], oldApprovals: [] };
  it('데이터가 없으면 제안도 없다', () => expect(computeCandidates(base)).toEqual([]));
  it('7일 넘게 진행이 없는 목표 → 일정 잡기 제안(근거에 일수)', () => {
    const c = computeCandidates({ ...base, goals: [{ id: 'g1', title: '정보처리기사', status: 'active', targetDate: null, createdAt: '2026-12-01T00:00:00Z', lastProgressAt: null, total: 5, done: 0, nextStep: '시험 일정 확인' }] });
    expect(c.map((x) => x.kind)).toEqual(['goal_stalled']);
    expect(c[0]!.reason).toContain('14일');
    expect(c[0]!.action?.template).toBe('goal_schedule');
  });
  it('멈춘 목표·끝난 목표는 제안하지 않는다', () => {
    const g = { id: 'g1', title: 't', targetDate: null, createdAt: '2026-11-01T00:00:00Z', lastProgressAt: null, total: 3, done: 0, nextStep: null };
    expect(computeCandidates({ ...base, goals: [{ ...g, status: 'paused' }, { ...g, id: 'g2', status: 'done' }] })).toEqual([]);
  });
  it('마감 7일 이내면 마감 제안', () => {
    const c = computeCandidates({ ...base, goals: [{ id: 'g1', title: 't', status: 'active', targetDate: '2026-12-20', createdAt: '2026-12-14T00:00:00Z', lastProgressAt: '2026-12-14T00:00:00Z', total: 3, done: 1, nextStep: 'x' }] });
    expect(c.map((x) => x.kind)).toContain('goal_deadline');
  });
  it('자동화가 7일에 2번 이상 실패하면 제안', () => {
    expect(computeCandidates({ ...base, failedRuns: [{ workflowId: 'w', name: '칩플리', count: 1, lastAt: '2026-12-14T00:00:00Z' }] })).toEqual([]);
    expect(computeCandidates({ ...base, failedRuns: [{ workflowId: 'w', name: '칩플리', count: 2, lastAt: '2026-12-14T00:00:00Z' }] }).map((x) => x.kind)).toEqual(['automation_failing']);
  });
  it('같은 데이터 상태면 같은 조건 키(중복 차단)', () => {
    const input = { ...base, tasks: [{ id: 't1', title: 'x', status: 'waiting_user' as AgentTaskStatus, lastActivityAt: '2026-12-10T00:00:00Z' }] };
    expect(computeCandidates(input)[0]!.conditionKey).toBe(computeCandidates(input)[0]!.conditionKey);
  });
});

describe('목표 규칙', () => {
  it('진행률은 끝낸 단계로만(건너뜀 제외), 단계 없으면 null', () => {
    expect(progressOf([])).toBeNull();
    expect(progressOf([{ status: 'done' }, { status: 'todo' }, { status: 'skipped' }])).toEqual({ done: 1, total: 2, percent: 50 });
  });
  it('분야·마감·제목', () => {
    expect(categoryOf('정보처리기사 따기')).toBe('study');
    expect(categoryOf('매일 30분 달리기')).toBe('health');
    expect(targetDateFrom('올해 안에 자격증 따기', NOW)).toBe('2026-12-31');
    expect(goalTitle('목표: 올해 안에 정보처리기사 따고 싶어')).not.toContain('목표');
  });
});

describe('진단·가리기', () => {
  it('전체 상태: 핵심(Worker·D1) 오류만 오류, 선택 기능 연결 끊김은 저하, 확인 불가는 정상을 깨지 않는다', () => {
    const c = (key: string, state: string) => ({ key, label: key, state, detail: '', fix: null }) as never;
    expect(overallOf([c('d1', 'healthy'), c('gemini', 'unknown')])).toBe('healthy');
    expect(overallOf([c('d1', 'healthy'), c('kakao', 'disconnected')])).toBe('degraded');
    expect(overallOf([c('d1', 'healthy'), c('calendar', 'error')])).toBe('degraded');
    expect(overallOf([c('d1', 'error'), c('kakao', 'healthy')])).toBe('error');
  });
  it('활동 기록 요약에서 이메일·긴 숫자·비밀값을 가린다', () => {
    const m = maskPersonal('test@example.com 1234-5678-9012-3456 sk-abcdefghijklmnopqrstuvwxyz123456');
    expect(m).not.toContain('test@example.com');
    expect(m).not.toContain('1234-5678-9012-3456');
    expect(m).not.toContain('sk-abcdefghijklmnopqrstuvwxyz123456');
  });
});
