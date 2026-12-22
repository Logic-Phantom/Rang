// R50-02 일정 재계획 엔진.
// - 고정 일정(캘린더)과 사용자가 말하거나 정한 완충만 뺀다(이동 시간을 추측하지 않음). 종일 일정은 시간을 막지 않는다.
// - 범위 안 후보를 기한 위반·변경 건수 적은 순으로 최대 3개. 없으면 이유 + 범위 연장(동의 필요)·분할·다른 날.
// - 제안은 근거 일정 버전과 함께 저장하고, 승인 직전 캐시 없이 다시 읽어 바뀌었으면 이 제안만 다시 계산한다.
import type { ReplanCandidate, ReplanPart, ReplanProposalDto, ReplanRequest } from '../../../shared/replan';
import type { AppDeps, Env } from '../env';
import { listEvents, type CalEvent } from '../connectors/gcal';
import { parseWhen } from '../agent/timeparse';
import { getSetting, putSetting } from '../lib/kv';
import { fmtKst, hmKst, fromKst, kstParts, newId } from '../lib/time';
import { freeSlots, type Busy, type Slot } from '../plan/slots';

const MIN = 60_000;
const PROPOSAL_TTL_MS = 30 * MIN;
const KEY = (id: string) => `replan.proposal.${id}`;
export const LAST_KEY = 'replan.last';

export interface BufferPrefs {
  beforeMin: number;
  afterMin: number;
}
export const BUFFER_KEY = 'schedule.buffers';
export async function getBuffers(env: Env): Promise<BufferPrefs> {
  return { beforeMin: 0, afterMin: 0, ...(await getSetting<Partial<BufferPrefs>>(env.DB, BUFFER_KEY, {})) };
}

// ---------------- 요청 해석 ----------------
const MER = '(오전|오후|아침|낮|저녁|밤|새벽)?';
const toH = (mer: string | undefined, h: number) => {
  if ((mer === '오후' || mer === '저녁' || mer === '밤' || mer === '낮') && h < 12) return h + 12;
  if ((mer === '오전' || mer === '새벽' || mer === '아침') && h === 12) return 0;
  return h;
};

/** "내일 13~18시에 3시간 잡아줘", "금요일 오후 1시부터 6시까지 블로그 작업 2시간 반 나눠서" → 요청. 모르면 null(지어내지 않음) */
/** explicit: 재계획 칸에서 직접 넣은 말이라 "잡아 줘" 같은 동사가 없어도 받는다 */
export function parseReplan(text: string, now: Date, buffers: BufferPrefs, explicit = false): ReplanRequest | { missing: string } | null {
  const dur = /(\d+(?:\.\d+)?)\s*시간(\s*반)?|(\d+)\s*분\s*(?:동안|짜리|간)?(?=\s*(?:잡|확보|비워|넣|블록|작업|$))/.exec(text);
  const range = new RegExp(`${MER}\\s*(\\d{1,2})\\s*(?:시)?\\s*(?:~|-|–|부터|에서)\\s*${MER}\\s*(\\d{1,2})\\s*시`).exec(text);
  // 범위("13~18시")가 있어야 재계획. 한 시각만 말한 "내일 3시에 1시간 회의 잡아줘"는 일정 등록이 맡는다
  if (!range) return null;
  if (!explicit && !/(잡아|확보|비워|넣어|블록|배치|자리)/.test(text)) return null;
  if (!dur) return { missing: '얼마나 필요한지(예: 3시간)' };
  const durationMin = dur[1] ? Math.round(Number(dur[1]) * 60 + (dur[2] ? 30 : 0)) : Number(dur[3]);
  if (!(durationMin >= 10 && durationMin <= 12 * 60)) return { missing: '필요한 시간(10분~12시간)' };
  const dayPhrase = /(오늘|내일|모레|글피|(?:이번\s*주|다음\s*주)?\s*[월화수목금토일]요일|\d{1,2}\s*월\s*\d{1,2}\s*일)/.exec(text)?.[1] ?? '오늘';
  // 오늘은 지금 날짜 그대로(이미 지난 시각이어도 날짜만 쓴다)
  const day = dayPhrase === '오늘' ? { at: now } : parseWhen(`${dayPhrase} 12시`, now);
  if (!day) return { missing: '어느 날인지' };
  const k = kstParts(day.at);
  let sh = toH(range[1], Number(range[2]));
  let eh = toH(range[3] ?? range[1], Number(range[4]));
  if (!range[1] && !range[3] && sh < 7 && eh <= 12) {
    // "1~6시"처럼 오전·오후를 말하지 않았고 이른 시각이면 오후로 본다(새벽 작업은 '새벽'이라고 말해야 함)
    sh += 12;
    eh += 12;
  }
  if (eh <= sh) eh += 24; // 자정 넘김(밤 10시~새벽 2시)
  const windowStart = fromKst(k.y, k.m, k.d, sh);
  const windowEnd = fromKst(k.y, k.m, k.d, eh);
  const bAfter = /(?:일정|회의|약속)?\s*(?:끝나고|후|뒤에?)\s*(\d+)\s*분\s*(?:준비|휴식|정리|이동|쉬)/.exec(text);
  const bBefore = /(?:일정|회의|약속)?\s*(?:전에?|앞에?)\s*(\d+)\s*분\s*(?:준비|이동)/.exec(text);
  // 제목은 요청 문장(첫 문장)에서 시각·길이·동사를 뺀 나머지
  const title = (text.split(/[.?!\n]/).find((x) => x.includes(range[0])) ?? text)
    .replace(range[0], ' ')
    .replace(dur[0], ' ')
    .replace(/(오늘|내일|모레|글피|(?:이번\s*주|다음\s*주)?\s*[월화수목금토일]요일|\d{1,2}\s*월\s*\d{1,2}\s*일)/g, ' ')
    .replace(/(?:일정|회의|약속)?\s*(?:끝나고|후|뒤에?|전에?|앞에?)\s*\d+\s*분\s*(?:준비|휴식|정리|이동|쉬는\s*거|쉬고)?/g, ' ')
    .replace(/(잡아\s*줘|잡아줘|잡아|확보해\s*줘|비워\s*줘|넣어\s*줘|해\s*줘|나눠서|나눠도|쪼개서|블록|배치)/g, ' ')
    .replace(/(^|\s)(에|에서|까지|으로|로|을|를|좀|만|동안|짜리|시간|돼|되|괜찮아|줘)(?=\s|$)/g, ' ')
    .replace(/(에|에서)(?=\s|$)/g, ' ')
    .replace(/[?.!,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    title: title.length >= 2 && title.length <= 40 ? title : '집중 작업',
    windowStart: windowStart.toISOString(),
    windowEnd: windowEnd.toISOString(),
    durationMin,
    splittable: /(나눠|쪼개|분할)/.test(text),
    bufferBeforeMin: bBefore ? Number(bBefore[1]) : buffers.beforeMin,
    bufferAfterMin: bAfter ? Number(bAfter[1]) : buffers.afterMin,
    deadline: null,
  };
}

// ---------------- 후보 계산(순수) ----------------
const iso = (d: Date) => d.toISOString();
const busyOf = (evs: CalEvent[], r: ReplanRequest): Busy[] => evs.map((e) => ({ start: e.start, end: e.end, allDay: e.allDay, beforeMin: r.bufferBeforeMin, afterMin: r.bufferAfterMin }));
const len = (s: Slot) => (s.end.getTime() - s.start.getTime()) / MIN;

export function computeCandidates(evs: CalEvent[], r: ReplanRequest): Pick<ReplanProposalDto, 'candidates' | 'shortfall'> {
  const ws = new Date(r.windowStart);
  const we = new Date(r.windowEnd);
  const dayAll = { dayStartH: 0, dayEndH: 24 };
  const busy = busyOf(evs, r);
  const inWin = freeSlots(busy, ws, we, dayAll);
  const fits = inWin.filter((s) => len(s) >= r.durationMin);
  const mk = (no: number, parts: ReplanPart[], outside: boolean, note: string): ReplanCandidate => {
    const violations = r.deadline && parts.some((p) => p.end > r.deadline!) ? ['기한을 넘겨요'] : [];
    return { no, parts, changes: parts.length, outsideWindow: outside, violations, note };
  };
  const candidates: ReplanCandidate[] = [];
  // 같은 빈 구간 안에서는 앞쪽부터(구간이 넉넉하면 끝쪽 배치도 다른 후보로)
  for (const s of fits) {
    const a = { start: iso(s.start), end: iso(new Date(s.start.getTime() + r.durationMin * MIN)) };
    candidates.push(mk(0, [a], false, `${fmtKst(s.start)}부터`));
    if (len(s) >= r.durationMin + 60) {
      const b = { start: iso(new Date(s.end.getTime() - r.durationMin * MIN)), end: iso(s.end) };
      candidates.push(mk(0, [b], false, `${fmtKst(new Date(b.start))}부터(뒤쪽)`));
    }
  }
  const ranked = candidates
    .sort((x, y) => x.violations.length - y.violations.length || x.changes - y.changes || x.parts[0]!.start.localeCompare(y.parts[0]!.start))
    .slice(0, 3)
    .map((c, i) => ({ ...c, no: i + 1 }));
  if (ranked.length) return { candidates: ranked, shortfall: null };

  const free = inWin.reduce((a, s) => a + len(s), 0);
  const blocking = evs.filter((e) => !e.allDay && new Date(e.end).getTime() + r.bufferAfterMin * MIN > ws.getTime() && new Date(e.start).getTime() - r.bufferBeforeMin * MIN < we.getTime());
  const reason = `${fmtKst(ws)}~${hmKst(we)} 안에서 비는 시간은 ${free >= 60 ? `${Math.floor(free / 60)}시간${free % 60 ? ` ${free % 60}분` : ''}` : `${free}분`}이고, 이어진 ${r.durationMin >= 60 ? `${r.durationMin / 60}시간` : `${r.durationMin}분`}은 없어요${blocking.length ? `(고정 일정: ${blocking.map((e) => e.title).join(', ')}${r.bufferAfterMin || r.bufferBeforeMin ? `, 완충 ${[r.bufferBeforeMin ? `앞 ${r.bufferBeforeMin}분` : '', r.bufferAfterMin ? `뒤 ${r.bufferAfterMin}분` : ''].filter(Boolean).join('·')}` : ''})` : ''}.`;
  // 범위 연장: 범위 안에서 시작해 끝만 넘는 가장 이른 구간(동의 필요 — 조건 내 후보로 내놓지 않음)
  const ext = freeSlots(busy, ws, new Date(we.getTime() + 6 * 60 * MIN), dayAll).find((s) => s.start < we && len(s) >= r.durationMin);
  const extend = ext ? mk(1, [{ start: iso(ext.start), end: iso(new Date(ext.start.getTime() + r.durationMin * MIN)) }], true, `범위를 ${hmKst(new Date(ext.start.getTime() + r.durationMin * MIN))}까지 늘리면 가능`) : null;
  // 분할: 30분 이상 조각을 앞에서부터 모아 필요한 시간만큼
  let split: ReplanCandidate | null = null;
  if (free >= r.durationMin) {
    const parts: ReplanPart[] = [];
    let need = r.durationMin;
    for (const s of inWin.filter((x) => len(x) >= 30)) {
      if (need <= 0) break;
      const take = Math.min(len(s), need);
      parts.push({ start: iso(s.start), end: iso(new Date(s.start.getTime() + take * MIN)) });
      need -= take;
    }
    if (need <= 0) split = mk(1, parts, false, `${parts.length}개로 나누면 범위 안에서 가능${r.splittable ? '' : '(나눠도 되는지 확인 필요)'}`);
  }
  // 다른 날: 다음 3일 같은 시간대
  return { candidates: [], shortfall: { reason, extend, split, otherDay: null } };
}

/** 다른 날 후보는 그날 일정을 읽어야 해서 따로(필요할 때만 읽는다) */
async function otherDayCandidate(env: Env, deps: AppDeps, r: ReplanRequest, fresh: boolean): Promise<ReplanCandidate | null> {
  for (let i = 1; i <= 3; i++) {
    const ws = new Date(new Date(r.windowStart).getTime() + i * 86400_000);
    const we = new Date(new Date(r.windowEnd).getTime() + i * 86400_000);
    const evs = await listEvents(env, deps, new Date(ws.getTime() - 86400_000), new Date(we.getTime() + 86400_000), { fresh });
    const c = computeCandidates(evs, { ...r, windowStart: ws.toISOString(), windowEnd: we.toISOString() });
    if (c.candidates[0]) return { ...c.candidates[0], no: 1, note: `${fmtKst(new Date(c.candidates[0].parts[0]!.start))} — 같은 시간대 다른 날` };
  }
  return null;
}

// ---------------- 제안 저장·다시 계산 ----------------
export async function propose(env: Env, deps: AppDeps, r: ReplanRequest, opts: { fresh?: boolean; id?: string } = {}): Promise<ReplanProposalDto> {
  const now = deps.now();
  const ws = new Date(r.windowStart);
  const we = new Date(r.windowEnd);
  const evs = await listEvents(env, deps, new Date(ws.getTime() - 86400_000), new Date(we.getTime() + 86400_000), { fresh: opts.fresh });
  const c = computeCandidates(evs, r);
  if (c.shortfall) c.shortfall.otherDay = await otherDayCandidate(env, deps, r, !!opts.fresh).catch(() => null);
  const near = evs.filter((e) => !e.allDay && new Date(e.end).getTime() + 360 * MIN > ws.getTime() && new Date(e.start).getTime() - 360 * MIN < we.getTime());
  const p: ReplanProposalDto = {
    id: opts.id ?? newId('rp'),
    request: r,
    ...c,
    evidence: near.map((e) => ({ eventId: e.id, etag: e.etag, title: e.title, start: e.start, end: e.end })),
    computedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + PROPOSAL_TTL_MS).toISOString(),
  };
  await putSetting(env.DB, KEY(p.id), p, now);
  await putSetting(env.DB, LAST_KEY, p.id, now);
  return p;
}

export async function getProposal(env: Env, id: string): Promise<ReplanProposalDto | null> {
  return getSetting<ReplanProposalDto | null>(env.DB, KEY(id), null);
}
export async function lastProposal(env: Env, now: Date): Promise<ReplanProposalDto | null> {
  const id = await getSetting<string | null>(env.DB, LAST_KEY, null);
  const p = id ? await getProposal(env, id) : null;
  return p && p.expiresAt > now.toISOString() ? p : null;
}

const evKey = (e: { eventId: string; etag: string | null; start: string; end: string }) => `${e.eventId}@${e.etag ?? ''}@${e.start}@${e.end}`;

/** 캐시 없이 다시 읽어 근거가 그대로인지. 바뀌었으면 이 제안만 다시 계산해 돌려준다 */
export async function recheck(env: Env, deps: AppDeps, p: ReplanProposalDto): Promise<{ changed: false } | { changed: true; next: ReplanProposalDto; diff: string[] }> {
  const ws = new Date(p.request.windowStart);
  const we = new Date(p.request.windowEnd);
  const evs = await listEvents(env, deps, new Date(ws.getTime() - 86400_000), new Date(we.getTime() + 86400_000), { fresh: true });
  const near = evs.filter((e) => !e.allDay && new Date(e.end).getTime() + 360 * MIN > ws.getTime() && new Date(e.start).getTime() - 360 * MIN < we.getTime());
  const before = new Map(p.evidence.map((e) => [e.eventId, e]));
  const after = new Map(near.map((e) => [e.id, { eventId: e.id, etag: e.etag, title: e.title, start: e.start, end: e.end }]));
  const diff: string[] = [];
  for (const [id, a] of after) {
    const b = before.get(id);
    if (!b) diff.push(`새 일정: ${a.title} ${fmtKst(new Date(a.start))}`);
    else if (evKey(a) !== evKey(b)) diff.push(`바뀐 일정: ${a.title} ${fmtKst(new Date(b.start))} → ${fmtKst(new Date(a.start))}`);
  }
  for (const [id, b] of before) if (!after.has(id)) diff.push(`없어진 일정: ${b.title}`);
  if (!diff.length) return { changed: false };
  return { changed: true, next: await propose(env, deps, p.request, { fresh: true, id: p.id }), diff };
}

export function pickCandidate(p: ReplanProposalDto, no: number, opt?: 'extend' | 'split' | 'otherDay'): ReplanCandidate | null {
  if (opt) return p.shortfall?.[opt] ?? null;
  return p.candidates.find((c) => c.no === no) ?? null;
}

export function describeProposal(p: ReplanProposalDto): string {
  const r = p.request;
  const head = `${r.title} ${r.durationMin >= 60 ? `${r.durationMin / 60}시간` : `${r.durationMin}분`} · ${fmtKst(new Date(r.windowStart))}~${hmKst(new Date(r.windowEnd))}${r.bufferAfterMin || r.bufferBeforeMin ? ` · 완충 ${[r.bufferBeforeMin ? `앞 ${r.bufferBeforeMin}분` : '', r.bufferAfterMin ? `뒤 ${r.bufferAfterMin}분` : ''].filter(Boolean).join('·')}` : ''}`;
  const part = (c: ReplanCandidate) => c.parts.map((x) => `${fmtKst(new Date(x.start))}~${hmKst(new Date(x.end))}`).join(' + ');
  if (p.candidates.length) return [head, ...p.candidates.map((c) => `${c.no}번: ${part(c)}${c.violations.length ? ` (${c.violations.join(', ')})` : ''}`), '“1번 후보로 잡아줘”처럼 고르면 승인 카드를 만들어요.'].join('\n');
  const s = p.shortfall!;
  return [
    head,
    s.reason,
    s.extend ? `범위 연장(동의 필요): ${part(s.extend)} — “범위 늘려서 잡아줘”` : null,
    s.split ? `나눠서: ${part(s.split)} — “나눠서 잡아줘”` : null,
    s.otherDay ? `다른 날: ${part(s.otherDay)} — “다른 날로 잡아줘”` : null,
    !s.extend && !s.split && !s.otherDay ? '가능한 대안을 찾지 못했어요. 범위나 시간을 바꿔 말해 주세요.' : null,
  ]
    .filter(Boolean)
    .join('\n');
}
