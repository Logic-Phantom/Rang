// 루틴 행동 실행기: 읽기 전용 정리만 한다(외부 변경·재실행·남에게 보내기 없음). 결과 문장은 engine 이 나에게만 보낸다.
import type { RoutineDto } from '../../../shared/types';
import { DEFAULT_SETTINGS, EXECUTION_STATUS_LABEL, type ExecutionStatus } from '../../../shared/types';
import { getTool } from '../agent/tools/registry';
import { CalendarNotConnected, calendarStatus, listEvents, notConnectedText } from '../connectors/gcal';
import type { AppDeps, Env } from '../env';
import { all } from '../lib/db';
import { getSetting } from '../lib/kv';
import { SETTINGS_KEY } from '../routes/auth';
import { fromKst, kstParts } from '../lib/time';
import { lifeForKakao } from '../life/kakaoDetail';
import { dailyPlan, planText } from '../plan/dailyPlan';
import type { RoutineExecutor } from './engine';

const hm = (iso: string) => {
  const p = kstParts(new Date(iso));
  return `${p.m}/${p.d} ${String(p.h).padStart(2, '0')}:${String(p.min).padStart(2, '0')}`;
};

async function runTool(env: Env, deps: AppDeps, name: string): Promise<string> {
  const tool = getTool(name);
  if (!tool || tool.risk !== 'A0') return '이 루틴은 실행할 수 없어요.';
  const settings = { ...DEFAULT_SETTINGS, ...(await getSetting(env.DB, SETTINGS_KEY, {})) };
  return (await tool.run({ env, deps, settings, userText: '' }, {})).text;
}

async function planResult(env: Env, deps: AppDeps, range: 'today' | 'week') {
  const plan = await dailyPlan(env, deps, range);
  const text = planText(plan);
  // 모닝브리핑·HQ 카톡으로 이미 온 항목은 뺀다(D-84). 남는 것이 없으면 보내지 않는다. 선택 항목은 원래 카톡에 넣지 않는다
  const own = plan.items.filter((i) => !i.via);
  if (!own.some((i) => i.section !== 'optional')) return { ok: true, text, path: '/', send: false };
  return { ok: true, text, kakao: planText({ ...plan, items: await lifeForKakao(env, own) }), path: '/' };
}

export const executeRoutine: RoutineExecutor = async (env, deps, r: RoutineDto) => {
  const now = deps.now();
  switch (r.action) {
    case 'message':
      return { ok: true, text: r.message ?? r.title, path: '/' };
    case 'daily_plan':
      return planResult(env, deps, 'today');
    case 'week_plan':
      return planResult(env, deps, 'week');
    case 'briefing':
      return { ok: true, text: await runTool(env, deps, 'briefing_today'), path: '/' };
    case 'fixedcost_check':
      return { ok: true, text: await runTool(env, deps, 'fixed_cost'), path: '/' };
    case 'calendar_week': {
      const cal = await calendarStatus(env);
      if (!cal.connected) return { ok: false, text: notConnectedText(cal.needsReauth ? 'reauth' : cal.configured ? 'not_connected' : 'not_configured'), path: '/settings' };
      const p = kstParts(now);
      // 다음 주 월요일 0시 ~ 그다음 월요일
      const toMon = ((8 - p.dow) % 7) || 7;
      const from = fromKst(p.y, p.m, p.d + toMon, 0, 0);
      const to = fromKst(p.y, p.m, p.d + toMon + 7, 0, 0);
      try {
        const evs = await listEvents(env, deps, from, to);
        return { ok: true, text: evs.length ? `다음 주 일정 ${evs.length}개\n${evs.slice(0, 12).map((e) => `— ${e.allDay ? hm(e.start).split(' ')[0] + ' 종일' : hm(e.start)} ${e.title}`).join('\n')}` : '다음 주 일정은 없어요.', path: '/' };
      } catch (err) {
        return { ok: false, text: err instanceof CalendarNotConnected ? notConnectedText(err.reason) : '캘린더를 읽지 못했어요.', path: '/settings' };
      }
    }
    case 'automation_report': {
      const since = new Date(now.getTime() - 7 * 86400_000).toISOString();
      const rows = await all<{ workflow_name: string; status: ExecutionStatus; n: number }>(env.DB, `SELECT workflow_name, status, COUNT(*) AS n FROM workflow_executions WHERE requested_at >= ? GROUP BY workflow_name, status ORDER BY workflow_name`, since);
      const changes = await all<{ title: string }>(env.DB, `SELECT title FROM change_events WHERE category IN ('automation','workflow') AND severity = 'critical' AND detected_at >= ? ORDER BY detected_at DESC LIMIT 5`, since);
      if (!rows.length && !changes.length) return { ok: true, text: '지난 7일 동안 랭이 실행한 자동화와 감지된 자동화 장애가 없어요.', path: '/tasks' };
      const by = new Map<string, string[]>();
      for (const x of rows) by.set(x.workflow_name, [...(by.get(x.workflow_name) ?? []), `${EXECUTION_STATUS_LABEL[x.status] ?? x.status} ${x.n}`]);
      return { ok: true, text: [`지난 7일 자동화 결과`, ...[...by].map(([k, v]) => `— ${k}: ${v.join(', ')}`), ...changes.map((c) => `— 장애: ${c.title}`)].join('\n'), path: '/tasks' };
    }
    case 'reminders_review': {
      const rows = await all<{ title: string; due_at: string }>(env.DB, `SELECT title, due_at FROM tasks WHERE status = 'planned' AND tool = 'reminder' AND due_at >= ? AND due_at < ? ORDER BY due_at LIMIT 10`, now.toISOString(), new Date(now.getTime() + 7 * 86400_000).toISOString());
      return { ok: true, text: rows.length ? `앞으로 7일 예약 알림 ${rows.length}개\n${rows.map((x) => `— ${hm(x.due_at)} ${x.title.replace(/^알림:\s*/, '')}`).join('\n')}` : '앞으로 7일 예약 알림은 없어요.', path: '/tasks' };
    }
  }
};
