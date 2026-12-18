// R50-03 자연어 → 허용된 명세. 모르는 문장은 null(만들지 않음). 금액·통화·숫자를 검사한다.
import { z } from 'zod';
import type { AutomationAction, AutomationCondition, AutomationDraftDto, AutomationSpec, AutomationTemplate } from '../../../shared/automation';
import { AUTOMATION_TEMPLATE_LABEL } from '../../../shared/automation';
import { parseClockKo, scheduleText } from '../routines/schedule';

const scheduleZ = z.union([
  z.object({ type: z.literal('daily'), time: z.string().regex(/^\d{2}:\d{2}$/), until: z.string().nullable().optional() }),
  z.object({ type: z.literal('weekdays'), time: z.string().regex(/^\d{2}:\d{2}$/), until: z.string().nullable().optional() }),
  z.object({ type: z.literal('weekly'), days: z.array(z.number().int().min(0).max(6)).min(1).max(7), time: z.string().regex(/^\d{2}:\d{2}$/), until: z.string().nullable().optional() }),
]);
export const specZ = z
  .object({
    trigger: z.union([z.object({ type: z.literal('schedule'), schedule: scheduleZ }).strict(), z.object({ type: z.literal('watch'), everyMin: z.number().int().min(15).max(24 * 60) }).strict()]),
    conditions: z
      .array(
        z.union([
          z.object({ type: z.literal('rain_today'), minPct: z.number().int().min(10).max(100) }).strict(),
          z.object({ type: z.literal('has_outing_today') }).strict(),
          z.object({ type: z.literal('workflow_fail_streak'), key: z.string().regex(/^[a-z0-9_-]{1,40}$/).nullable(), count: z.number().int().min(2).max(10) }).strict(),
          z.object({ type: z.literal('fixedcost_increase'), minIncreaseMinor: z.number().int().min(1000).max(100_000_000), currency: z.literal('KRW') }).strict(),
          z.object({ type: z.literal('price_total_at_most'), watchId: z.string().max(40).nullable(), maxMinor: z.number().int().min(100).max(1_000_000_000), currency: z.literal('KRW') }).strict(),
        ]),
      )
      .max(4),
    action: z.union([
      z.object({ type: z.literal('notify'), text: z.string().min(1).max(200) }).strict(),
      z.object({ type: z.literal('notify_before_outing'), leadMin: z.number().int().min(10).max(240) }).strict(),
      z.object({ type: z.literal('next_week_summary') }).strict(),
      z.object({ type: z.literal('rerun_workflow'), key: z.string().regex(/^[a-z0-9_-]{1,40}$/) }).strict(),
    ]),
    window: z.object({ startH: z.number().int().min(0).max(23), endH: z.number().int().min(1).max(24) }).strict().nullable(),
  })
  .strict();

/** "10만 원", "10만원", "100,000원", "5천원" → 원. 원화가 아니면 'foreign' */
export function parseWon(text: string): number | 'foreign' | null {
  if (/(달러|usd|\$|엔|유로|eur|위안)/i.test(text)) return 'foreign';
  const m = /(\d+(?:\.\d+)?)\s*만\s*(\d+)?\s*천?\s*원/.exec(text);
  if (m) return Math.round(Number(m[1]) * 10_000 + (m[2] ? Number(m[2]) * 1000 : 0));
  const k = /(\d+)\s*천\s*원/.exec(text);
  if (k) return Number(k[1]) * 1000;
  const w = /(\d{1,3}(?:,\d{3})+|\d+)\s*원/.exec(text);
  if (w) return Number(w[1]!.replace(/,/g, ''));
  return null;
}

const needs: Record<AutomationCondition['type'] | AutomationAction['type'], string | null> = {
  rain_today: '아침 브리핑(오늘 예보)',
  has_outing_today: 'Google 캘린더',
  workflow_fail_streak: 'GitHub 자동화 실행 기록',
  fixedcost_increase: '고정비 브리핑',
  price_total_at_most: '가격 감시',
  notify: null,
  notify_before_outing: 'Google 캘린더',
  next_week_summary: 'Google 캘린더',
  rerun_workflow: 'GitHub 자동화(허용 목록)',
};
const won = (v: number) => (v >= 10_000 && v % 10_000 === 0 ? `${(v / 10_000).toLocaleString('ko-KR')}만 원` : `${v.toLocaleString('ko-KR')}원`);

export function describeCondition(c: AutomationCondition, labels: Record<string, string> = {}): string {
  switch (c.type) {
    case 'rain_today':
      return `그날 아침 예보 강수확률 ${c.minPct}% 이상`;
    case 'has_outing_today':
      return '그날 장소가 있는 일정이 있음';
    case 'workflow_fail_streak':
      return `${c.key ? (labels[c.key] ?? c.key) : '허용된 자동화 중 하나'}가 ${c.count}번 연속 실패`;
    case 'fixedcost_increase':
      return `고정비 이번 달 예상이 지난달보다 ${won(c.minIncreaseMinor)} 이상 많음`;
    case 'price_total_at_most':
      return `${c.watchId ? '고른 상품' : '감시 중인 상품'}이 재고 있고 상품가+배송비 ${won(c.maxMinor)} 이하(배송비를 모르면 확정하지 않음)`;
  }
}
export function describeAction(a: AutomationAction, labels: Record<string, string> = {}): string {
  switch (a.type) {
    case 'notify':
      return `나에게 알림: “${a.text}”`;
    case 'notify_before_outing':
      return `첫 외출 일정 ${a.leadMin >= 60 && a.leadMin % 60 === 0 ? `${a.leadMin / 60}시간` : `${a.leadMin}분`} 전 알림 예약`;
    case 'next_week_summary':
      return '다음 주 일정 요약을 나에게 알림';
    case 'rerun_workflow':
      return `${labels[a.key] ?? a.key} 다시 돌리기 승인 카드 만들기(실행은 승인 후, A2)`;
  }
}
export const riskOf = (s: AutomationSpec): 'A1' | 'A2' => (s.action.type === 'rerun_workflow' ? 'A2' : 'A1');

export function previewOf(s: AutomationSpec, cooldownMin: number, maxRuns: number | null, labels: Record<string, string> = {}): string {
  const when = s.trigger.type === 'schedule' ? `${scheduleText(s.trigger.schedule)} 한 번(그 주기에 한 번만)` : `${s.trigger.everyMin >= 60 ? `${s.trigger.everyMin / 60}시간` : `${s.trigger.everyMin}분`}마다 확인 — 조건이 안 맞다가 맞게 바뀔 때 한 번`;
  const srcs = [...new Set([...s.conditions.map((c) => needs[c.type]), needs[s.action.type]].filter(Boolean))];
  return [
    `언제: ${when}`,
    `조건: ${s.conditions.length ? s.conditions.map((c) => describeCondition(c, labels)).join(' 그리고 ') : '없음'}`,
    `하는 일: ${describeAction(s.action, labels)}`,
    `쿨다운: ${cooldownMin >= 60 ? `${Math.round(cooldownMin / 60)}시간` : `${cooldownMin}분`}${maxRuns ? ` · 최대 ${maxRuns}회` : ''}${s.window ? ` · ${s.window.startH}~${s.window.endH}시에만` : ''}`,
    `쓰는 정보: ${srcs.length ? srcs.join(', ') : '없음'} · 값이 없거나 오래되면 실행하지 않고 이유를 기록`,
    `승인: ${riskOf(s) === 'A2' ? '외부 실행은 매번 승인 카드' : '나에게 알림만(승인 불필요)'}`,
  ].join('\n');
}

const leadOf = (t: string) => {
  const m = /(\d+)\s*(시간|분)\s*(?:전|먼저|앞)/.exec(t);
  return m ? Number(m[1]) * (m[2] === '시간' ? 60 : 1) : 60;
};

/** 자연어 → 초안. workflows: 허용 목록(key·이름) */
export function parseAutomationKo(text: string, workflows: { key: string; label: string }[]): AutomationDraftDto | { refuse: string } | null {
  const t = text.trim();
  const labels = Object.fromEntries(workflows.map((w) => [w.key, w.label]));
  const make = (template: AutomationTemplate | null, spec: AutomationSpec, cooldownMin: number, notes: string[] = []): AutomationDraftDto => ({ name: template ? AUTOMATION_TEMPLATE_LABEL[template] : t.slice(0, 40), template, spec, preview: previewOf(spec, cooldownMin, null, labels), cooldownMin, maxRuns: null, notes });
  if (/(비|강수|우산).{0,12}(오면|올\s*때|오는\s*날|있으면|예보)/.test(t) && /(외출|나가|나갈|출발)/.test(t)) {
    const pct = /(\d{2})\s*%/.exec(t);
    return make('rain_outing', { trigger: { type: 'schedule', schedule: { type: 'daily', time: '07:30' } }, conditions: [{ type: 'rain_today', minPct: pct ? Number(pct[1]) : 60 }, { type: 'has_outing_today' }], action: { type: 'notify_before_outing', leadMin: leadOf(t) }, window: null }, 12 * 60, ['내일 예보 원천이 없어 그날 아침(7시 30분) 예보로 판단해요.']);
  }
  if (/(연속|내리|두\s*번|\d\s*번|\d\s*회).{0,12}실패/.test(t) && /(자동화|워크플로|실행|돌린|\w+)/.test(t)) {
    const n = /(\d+)\s*(번|회)/.exec(t)?.[1] ?? (/두\s*번/.test(t) ? '2' : /세\s*번/.test(t) ? '3' : '2');
    const w = workflows.find((x) => t.includes(x.label) || t.toLowerCase().includes(x.key));
    const rerun = /(다시\s*돌려|재실행|다시\s*실행)/.test(t);
    if (rerun && !w) return { refuse: '어떤 자동화를 다시 돌릴지 이름을 말해 주세요(허용 목록에 있는 것만).' };
    return make('workflow_fail_twice', { trigger: { type: 'watch', everyMin: 30 }, conditions: [{ type: 'workflow_fail_streak', key: w?.key ?? null, count: Math.min(10, Math.max(2, Number(n))) }], action: rerun ? { type: 'rerun_workflow', key: w!.key } : { type: 'notify', text: `${w?.label ?? '자동화'} ${n}번 연속 실패` }, window: null }, 6 * 60);
  }
  if (/고정비/.test(t) && /(늘|증가|오르|많아)/.test(t)) {
    const v = parseWon(t);
    if (v === 'foreign') return { refuse: '고정비 기준 금액은 원화로만 정할 수 있어요.' };
    return make('fixedcost_up', { trigger: { type: 'watch', everyMin: 360 }, conditions: [{ type: 'fixedcost_increase', minIncreaseMinor: v ?? 100_000, currency: 'KRW' }], action: { type: 'notify', text: `고정비가 지난달보다 ${won(v ?? 100_000)} 이상 늘었어요` }, window: { startH: 8, endH: 22 } }, 24 * 60, v ? [] : ['금액을 못 읽어 10만 원으로 잡았어요.']);
  }
  if (/(재고|품절|살\s*수)/.test(t) && /(이하|아래|밑|안\s*넘)/.test(t)) {
    const v = parseWon(t);
    if (v === 'foreign') return { refuse: '목표 총액은 원화로만 정할 수 있어요.' };
    if (v === null) return { refuse: '총액 기준 금액을 말해 주세요. 예: 10만 원 이하' };
    return make('price_under', { trigger: { type: 'watch', everyMin: 60 }, conditions: [{ type: 'price_total_at_most', watchId: null, maxMinor: v, currency: 'KRW' }], action: { type: 'notify', text: `감시 상품이 배송비 포함 ${won(v)} 이하예요` }, window: { startH: 8, endH: 22 } }, 24 * 60);
  }
  if (/(다음\s*주).{0,8}(일정)/.test(t) && /(요약|정리|알려|보내)/.test(t) && /(금요일|매주|주마다)/.test(t)) {
    const clock = parseClockKo(t) ?? '17:00';
    const dow = '일월화수목금토'.indexOf(/([일월화수목금토])요일/.exec(t)?.[1] ?? '금');
    return make('friday_next_week', { trigger: { type: 'schedule', schedule: { type: 'weekly', days: [dow], time: clock } }, conditions: [], action: { type: 'next_week_summary' }, window: null }, 60);
  }
  return null;
}
