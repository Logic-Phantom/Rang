// 반복 루틴 스케줄: 다음 실행 시각 계산(순수 함수)과 한국어 표현 해석.
// - 시간대 기본 Asia/Seoul. 서머타임이 있는 시간대도 zone.ts 로 벽시계 기준 계산.
// - 매월 31일처럼 그 달에 없는 날은 그 달의 마지막 날로 당긴다(건너뛰지 않음).
// - "매월 다섯째 월요일"처럼 없는 달은 건너뛴다.
import type { RoutineAction, RoutineSchedule } from '../../../shared/types';
import { DEFAULT_TZ, daysInMonth, nthWeekdayOfMonth, zonedParts, zonedToUtc } from '../lib/zone';

const hm = (time: string) => {
  const [h, m] = time.split(':').map(Number);
  return { h: h ?? 0, m: m ?? 0 };
};

function dayMatches(s: RoutineSchedule, y: number, m: number, d: number, dow: number): boolean {
  switch (s.type) {
    case 'daily':
      return true;
    case 'weekdays':
      return dow >= 1 && dow <= 5;
    case 'weekends':
      return dow === 0 || dow === 6;
    case 'weekly':
      return s.days.includes(dow);
    case 'monthly_day':
      return d === Math.min(s.day, daysInMonth(y, m));
    case 'monthly_nth':
      return nthWeekdayOfMonth(y, m, s.nth, s.weekday) === d;
    default:
      return false;
  }
}

/** after 보다 엄격히 뒤인 가장 가까운 실행 시각. until 을 넘으면 null */
export function nextRun(s: RoutineSchedule, after: Date, tz = DEFAULT_TZ): Date | null {
  const until = s.until ? new Date(s.until).getTime() : Infinity;
  if (s.type === 'interval') {
    const anchor = new Date(s.anchor).getTime();
    const step = s.minutes * 60_000;
    const k = after.getTime() < anchor ? 0 : Math.floor((after.getTime() - anchor) / step) + 1;
    const t = anchor + k * step;
    return t <= until ? new Date(t) : null;
  }
  const { h, m } = hm(s.time);
  const p = zonedParts(after, tz);
  for (let i = 0; i <= 400; i++) {
    const day = new Date(Date.UTC(p.y, p.m - 1, p.d + i));
    const y = day.getUTCFullYear();
    const mo = day.getUTCMonth() + 1;
    const d = day.getUTCDate();
    if (!dayMatches(s, y, mo, d, day.getUTCDay())) continue;
    const at = zonedToUtc(y, mo, d, h, m, tz);
    if (at.getTime() <= after.getTime()) continue;
    return at.getTime() <= until ? at : null;
  }
  return null;
}

/** 앞으로 n번의 실행 시각(확인 카드·설정 화면용) */
export function upcomingRuns(s: RoutineSchedule, after: Date, n: number, tz = DEFAULT_TZ): Date[] {
  const out: Date[] = [];
  let cur = after;
  for (let i = 0; i < n; i++) {
    const next = nextRun(s, cur, tz);
    if (!next) break;
    out.push(next);
    cur = next;
  }
  return out;
}

const DOW_KO = '일월화수목금토';
const NTH_KO: Record<string, number> = { 첫째: 1, 첫: 1, 둘째: 2, 셋째: 3, 넷째: 4, 다섯째: 5, 마지막: -1 };
const NTH_TEXT: Record<number, string> = { 1: '첫째', 2: '둘째', 3: '셋째', 4: '넷째', 5: '다섯째', [-1]: '마지막' };

function clock(time: string): string {
  const { h, m } = hm(time);
  const ampm = h < 12 ? '오전' : '오후';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${ampm} ${h12}시${m ? ` ${m}분` : ''}`;
}

export function scheduleText(s: RoutineSchedule): string {
  let base: string;
  switch (s.type) {
    case 'daily':
      base = `매일 ${clock(s.time)}`;
      break;
    case 'weekdays':
      base = `평일 ${clock(s.time)}`;
      break;
    case 'weekends':
      base = `주말 ${clock(s.time)}`;
      break;
    case 'weekly':
      base = `매주 ${[...s.days].sort().map((d) => DOW_KO[d]).join('·')}요일 ${clock(s.time)}`;
      break;
    case 'monthly_day':
      base = s.day >= 29 ? `매월 ${s.day}일 ${clock(s.time)}(없는 달은 말일)` : `매월 ${s.day}일 ${clock(s.time)}`;
      break;
    case 'monthly_nth':
      base = `매월 ${NTH_TEXT[s.nth] ?? s.nth} ${DOW_KO[s.weekday]}요일 ${clock(s.time)}`;
      break;
    case 'interval':
      base = s.minutes % 60 === 0 ? `${s.minutes / 60}시간마다` : `${s.minutes}분마다`;
      break;
  }
  if (s.until) {
    const u = zonedParts(new Date(s.until));
    base += ` · ${u.m}월 ${u.d}일까지`;
  }
  return base;
}

// ---------------- 한국어 해석 ----------------
const KO_NUM: Record<string, number> = { 한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10, 열한: 11, 열두: 12 };

/** 반복 표현이 들어 있는지(규칙 파서가 루틴 등록으로 볼지 판단) */
export const ROUTINE_RE = /(매일|날마다|매주|매월|매달|평일\s*(마다|에는|에|아침|저녁|오전|오후|퇴근|출근|점심)|주말\s*(마다|에는|아침|오전)|[일월화수목금토]요일\s*마다|\d+\s*(분|시간)\s*마다|주중\s*마다)/;

export function parseClockKo(text: string): string | null {
  const m = /(새벽|아침|오전|오후|저녁|밤)?\s*(\d{1,2}|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|열한|열두)\s*시(?:\s*(반|\d{1,2}\s*분))?/.exec(text);
  if (!m) {
    if (/퇴근/.test(text)) return '18:00';
    if (/출근/.test(text)) return '08:30';
    if (/점심/.test(text)) return '12:00';
    if (/저녁/.test(text)) return '19:00';
    if (/밤/.test(text)) return '21:00';
    if (/아침|오전/.test(text)) return '08:00';
    return null;
  }
  let h = /^\d+$/.test(m[2]!) ? Number(m[2]) : (KO_NUM[m[2]!] ?? NaN);
  if (!Number.isFinite(h) || h > 24) return null;
  const min = !m[3] ? 0 : m[3] === '반' ? 30 : Number(m[3].replace(/\D/g, ''));
  const mer = m[1];
  if (mer === '오후' || mer === '저녁' || mer === '밤') {
    if (h < 12) h += 12;
  } else if (mer === '오전' || mer === '아침' || mer === '새벽') {
    if (h === 12) h = 0;
  } else if (h >= 1 && h <= 6) h += 12;
  if (h === 24) h = 0;
  return `${String(h).padStart(2, '0')}:${String(Math.min(min, 59)).padStart(2, '0')}`;
}

export interface ParsedRoutine {
  schedule: RoutineSchedule;
  action: RoutineAction;
  title: string;
  message: string | null;
}

export function routineAction(text: string): RoutineAction {
  if (/(지난\s*주|자동화|워크플로).{0,10}(결과|상태|정리|리포트)/.test(text)) return 'automation_report';
  if (/(다음\s*주|이번\s*주|주간).{0,6}일정/.test(text)) return 'calendar_week';
  if (/(이번\s*주|한\s*주).{0,8}(확인|챙길|할\s*일)/.test(text)) return 'week_plan';
  if (/(오늘|하루).{0,6}(할\s*일|계획|일정)|할\s*일\s*정리|실행\s*계획/.test(text)) return 'daily_plan';
  if (/리마인더|예약\s*알림/.test(text)) return 'reminders_review';
  if (/고정비|카드\s*값|결제\s*예정/.test(text)) return 'fixedcost_check';
  if (/브리핑/.test(text)) return 'briefing';
  return 'message';
}

/** "매일 오전 7시에 오늘 할 일 정리해 줘" → 루틴. 해석 못 하면 null(지어내지 않고 되묻는다) */
export function parseRoutineKo(text: string, now: Date, tz = DEFAULT_TZ): ParsedRoutine | null {
  const t = text.replace(/\s+/g, ' ').trim();
  let schedule: RoutineSchedule | null = null;
  const time = parseClockKo(t) ?? '09:00';
  const iv = /(\d+)\s*(분|시간)\s*마다/.exec(t);
  const nth = /(?:매월|매달)\s*(첫째|첫|둘째|셋째|넷째|다섯째|마지막)\s*(?:주\s*)?([일월화수목금토])요일/.exec(t);
  const mday = /(?:매월|매달)\s*(\d{1,2})\s*일/.exec(t);
  const mlast = /(?:매월|매달)\s*(말일|마지막\s*날)/.exec(t);
  const weekly = /(?:매주\s*)?((?:[일월화수목금토](?:요일)?\s*[,·과와및]?\s*)+)요일\s*마다|매주\s*((?:[일월화수목금토](?:요일)?\s*[,·과와및]?\s*)+)/.exec(t);
  if (iv) {
    const minutes = Number(iv[1]) * (iv[2] === '시간' ? 60 : 1);
    if (minutes < 30) return null;
    schedule = { type: 'interval', minutes, anchor: new Date(Math.ceil(now.getTime() / 60_000) * 60_000 + minutes * 60_000).toISOString() };
  } else if (nth) schedule = { type: 'monthly_nth', nth: NTH_KO[nth[1]!]!, weekday: DOW_KO.indexOf(nth[2]!), time };
  else if (mlast) schedule = { type: 'monthly_day', day: 31, time };
  else if (mday) {
    const day = Number(mday[1]);
    if (day < 1 || day > 31) return null;
    schedule = { type: 'monthly_day', day, time };
  } else if (/평일|주중/.test(t)) schedule = { type: 'weekdays', time };
  else if (/주말/.test(t)) schedule = { type: 'weekends', time };
  else if (weekly) {
    // "월요일"의 "일"을 일요일로 읽지 않도록 "요일"을 먼저 뗀다
    const days = [...new Set([...(weekly[1] ?? weekly[2] ?? '').replace(/요일/g, ' ').matchAll(/[일월화수목금토]/g)].map((m) => DOW_KO.indexOf(m[0])))].filter((d) => d >= 0);
    if (!days.length) return null;
    schedule = { type: 'weekly', days, time };
  } else if (/매일|날마다/.test(t)) schedule = { type: 'daily', time };
  if (!schedule) return null;

  const until = /(\d{1,2})\s*월\s*(\d{1,2})\s*일\s*까지/.exec(t);
  if (until) {
    const p = zonedParts(now, tz);
    let end = zonedToUtc(p.y, Number(until[1]), Number(until[2]), 23, 59, tz);
    if (end.getTime() < now.getTime()) end = zonedToUtc(p.y + 1, Number(until[1]), Number(until[2]), 23, 59, tz);
    schedule = { ...schedule, until: end.toISOString() };
  }
  const action = routineAction(t);
  let message: string | null = null;
  if (action === 'message') {
    message =
      t
        .replace(ROUTINE_RE, ' ')
        .replace(/(새벽|아침|오전|오후|저녁|밤)?\s*(\d{1,2}|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|열한|열두)\s*시(\s*(반|\d{1,2}\s*분))?(에|에는|마다)?/g, ' ')
        .replace(/(매일|날마다|매주|매월|매달|평일|주중|주말|마다|(퇴근|출근|점심)?\s*시간에?(?=\s|$)|출근\s*전에?|\d{1,2}\s*월\s*\d{1,2}\s*일\s*까지|(첫째|둘째|셋째|넷째|다섯째|마지막)\s*(주\s*)?|[일월화수목금토]요일(에|마다)?|\d{1,2}\s*일(에|마다)?)/g, ' ')
        .replace(/(나한테|나에게|내게)?\s*(꼭\s*)?(알려\s*줘|알려줘|알려\s*주세요|알림\s*(줘|해\s*줘)|리마인드\s*해\s*줘|보내\s*줘|챙겨\s*줘|해\s*줘|해줘)[.!~]*\s*$/g, ' ')
        .replace(/^[\s,·과와및]+|[\s,·]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        // "운동 가라고" → "운동 가기", "약 먹으라고" → "약 먹기", 명사 인용 "회의라고" → "회의"(예약 알림과 같은 규칙)
        .replace(/하라고$/, '하기')
        .replace(/으라고$/, '기')
        .replace(/(기|리|시|지|치|가|나|다|사|자|타|파|오|보|소|와|서|어|켜|꺼|써|두|주|추|우|내|래|해|쉬|뛰|끄|쓰)라고$/, '$1기')
        .replace(/라고$/, '')
        .trim() || '알림';
    // "매일 7시에 깨워줘": 부탁하는 말이 아니라 알릴 내용을 적는다
    if (/^(?:좀\s*)?(?:깨워|일어나게)\s*(?:해)?\s*(?:줘|주세요)?[.!~]*$/.test(message)) message = '일어날 시간';
  }
  const LABEL: Record<RoutineAction, string> = { message: message ?? '알림', daily_plan: '오늘 할 일 정리', week_plan: '이번 주 확인할 것', briefing: '아침 브리핑', calendar_week: /다음\s*주/.test(t) ? '다음 주 일정 정리' : '이번 주 일정 정리', automation_report: '자동화 결과 정리', reminders_review: '리마인더 확인', fixedcost_check: '고정비 확인' };
  return { schedule, action, title: LABEL[action].slice(0, 60), message };
}
