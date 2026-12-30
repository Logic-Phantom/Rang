// 도구 레지스트리. 모든 도구는 zod 입력 스키마와 위험 등급을 가진다. 정책은 policy.ts 가 판단한다.
import { first } from '../../lib/db';
import { z } from 'zod';
import { appOpen } from './openApp';
import type { SourceChip } from '../../../../shared/types';
import { hqLink, loadHq } from '../../connectors/hq';
import { loadBrief, metric, needsUmbrella, won, type BriefSnapshot, type ServiceKey } from '../../connectors/morningbrief';
import { quoteKrx } from '../../connectors/quotes';
import { fmtKst } from '../../lib/time';
import { researchBudget } from '../../research/compare';
import { extract, keySentences } from '../../research/extract';
import { FetchBlocked, safeFetch } from '../../research/safeFetch';
import { dispatchWorkflow, workflowList, type WorkflowEntry } from '../../workflows/tracker';
import { calendarCreate, calendarDelete, calendarFree, calendarList, calendarUpdate } from './calendar';
import { aboutMe } from './aboutMe';
import { AGENT3_TOOLS } from './agent3';
import { CLAUDE_TOOLS } from './claude';
import { RANG2_TOOLS } from './rang2';
import { LIFE_TOOLS } from './life';
import { HISTORY_TOOLS } from './history';
import { INSIGHT_TOOLS } from './insight';
import { REPLAN_TOOLS } from './replan';
import { AUTOMATION_TOOLS } from './automation';
import { PERSONAL_TOOLS } from './personal';
import { PROJECT_TOOLS } from './projects';
import { REPORT_TOOLS } from './report';
import { GOALTRACK_TOOLS } from './goaltrack';
import { RELATION_TOOLS } from './relations';
import { RETURN_TOOLS } from './returns';
import { normStatus } from '../../watch/detect';
import { listHoldings } from '../holdings';
import { addUsage, checkMemory, recallMemories } from '../repo';
import { lacksHour, normalizeWhen, parseWhen, WHEN_WORDS } from '../timeparse';
import type { Json } from '../vault';
import { say, type ToolContext, type ToolDef, type ToolOutput } from './types';

const noArgs = z.object({}).strict();
const NO_PARAMS = { type: 'object', properties: {}, additionalProperties: false };

const briefChip = (tab: string, href?: string | null): SourceChip => ({ label: `아침 브리핑·${tab}`, href: href || null });

function missing(ctx: ToolContext, what: string, reason: string | null): ToolOutput {
  return {
    facts: { available: false, reason },
    sensitive: [],
    text: say(ctx, `${what}은(는) 아직 확인이 필요해요. ${reason ?? ''}`.trim(), `${what}은(는) 아직 확인이 필요해. ${reason ?? ''}`.trim()),
    sources: [],
    alert: true,
  };
}

function serviceLate(ctx: ToolContext, brief: BriefSnapshot, key: ServiceKey, label: string): ToolOutput | null {
  if (!brief.available) return missing(ctx, label, brief.reason);
  const s = brief.services[key];
  if (!s || !s.digest) return missing(ctx, label, '오늘 데이터가 아직 안 들어왔어요. 어제 값을 오늘처럼 말하지 않을게요.');
  if (s.state === 'error' || s.state === 'auth') return missing(ctx, label, s.state === 'auth' ? '토큰 만료로 읽지 못했어요.' : '수집 중 오류가 있었어요.');
  return null;
}

// ---------------- A0: 오늘 브리핑 ----------------
const briefingToday: ToolDef = {
  name: 'briefing_today',
  label: '오늘 브리핑',
  description: '오늘 아침 브리핑(날씨·고정비·증시·청약) 요약을 가져온다',
  risk: 'A0',
  external: false,
  input: noArgs,
  parameters: NO_PARAMS,
  async run(ctx): Promise<ToolOutput> {
    const brief = await loadBrief(ctx.env, ctx.deps);
    if (!brief.available) return missing(ctx, '오늘 브리핑', brief.reason);
    const lines: string[] = [];
    const facts: Record<string, Json> = {};
    const sources: SourceChip[] = [];
    let alert = false;
    for (const key of ['jarvis', 'fixedcost', 'chiply', 'cheongyak'] as ServiceKey[]) {
      const s = brief.services[key];
      const label = { jarvis: '날씨', fixedcost: '고정비', chiply: '증시', cheongyak: '청약' }[key];
      if (!s?.digest) {
        lines.push(`${label}: 아직 안 들어옴`);
        alert = true;
        continue;
      }
      const d = s.digest;
      facts[key] = { headline: d.headline, lines: d.lines.slice(0, 2), state: s.state };
      lines.push(`${label}: ${d.headline.replace(/(☂️|☂|💳|👕|📰|⏰|◆)/gu, '').trim()}`);
      if (key === 'fixedcost') d.lines.slice(0, 2).forEach((l) => lines.push(`  ${l.replace(/[⏰]/gu, '').trim()}`));
      sources.push(briefChip(label, d.report_url));
    }
    const greet = say(ctx, '오늘 챙길 것만 추렸어요.', '오늘 챙길 것만 추렸어.');
    return { facts, sensitive: ['fixedcost.headline', 'fixedcost.lines[]'], text: `${greet}\n${lines.join('\n')}`, sources, alert };
  },
};

// ---------------- A0: 날씨 ----------------
const weather: ToolDef = {
  name: 'weather',
  label: '날씨',
  description: '오늘 날씨·우산·옷차림(아침 브리핑 자비스 탭)',
  risk: 'A0',
  external: false,
  input: noArgs,
  parameters: NO_PARAMS,
  async run(ctx): Promise<ToolOutput> {
    const brief = await loadBrief(ctx.env, ctx.deps);
    const late = serviceLate(ctx, brief, 'jarvis', '오늘 날씨');
    if (late) return late;
    const d = brief.services.jarvis!.digest!;
    // 랭 5.0: 브리핑에는 오늘 예보만 있다 → 내일·모레를 물으면 오늘 값으로 답하지 않고 그렇게 말한다
    const ahead = /(내일|모레|글피|주말|다음\s*주)/.exec(ctx.userText);
    if (ahead) return { facts: { available: false, asked: ahead[1]! }, sensitive: [], text: say(ctx, `${ahead[1]} 예보는 아직 받아 오지 않아요. 아침 브리핑에는 오늘 날씨만 있어요(오늘: ${d.headline}).`, `${ahead[1]} 예보는 없어. 브리핑엔 오늘 날씨만 있어(오늘: ${d.headline}).`), sources: [briefChip('날씨', d.report_url)] };
    const lo = metric(d, '최저');
    const hi = metric(d, '최고');
    const rain = metric(d, '강수확률');
    const outfit = d.lines.find((l) => l.startsWith('👕'))?.replace('👕', '').trim();
    const umbrella = needsUmbrella(brief.services.jarvis);
    const parts = [
      lo !== null && hi !== null ? `${lo}°~${hi}°` : null,
      rain !== null ? `강수확률 ${rain}%` : null,
      umbrella ? say(ctx, '우산 챙기세요', '우산 챙겨') : umbrella === false ? say(ctx, '우산은 없어도 돼요', '우산은 없어도 돼') : null,
      outfit ? say(ctx, `옷은 ${outfit} 정도가 좋겠어요`, `옷은 ${outfit} 정도`) : null,
    ].filter(Boolean);
    return { facts: { lo, hi, rain, umbrella, outfit: outfit ?? null }, sensitive: [], text: parts.join('. ') + '.', sources: [briefChip('날씨', d.report_url)] };
  },
};

// ---------------- A0: 고정비 ----------------
const fixedCost: ToolDef = {
  name: 'fixed_cost',
  label: '고정비',
  description: '이번 달 고정비 예상, 지난달 대비 변화, 7일 안 결제 예정',
  risk: 'A0',
  external: false,
  input: noArgs,
  parameters: NO_PARAMS,
  async run(ctx): Promise<ToolOutput> {
    const brief = await loadBrief(ctx.env, ctx.deps);
    const late = serviceLate(ctx, brief, 'fixedcost', '고정비');
    if (late) return late;
    const s = brief.services.fixedcost!;
    const d = s.digest!;
    const month = metric(d, '이번 달 예상');
    const change = metric(d, '지난달 대비');
    const week = metric(d, '7일 합계');
    const report = (s.report ?? {}) as { summary?: { projected_by_category?: Record<string, string>; previous_month_total?: string }; upcoming?: { day: string; name: string; amount: string | null; currency: string; kind: string }[] };
    const cats = Object.entries(report.summary?.projected_by_category ?? {})
      .map(([k, v]) => ({ k, v: Number(v) }))
      .sort((a, b) => b.v - a.v);
    const CAT: Record<string, string> = { SUBSCRIPTION: '구독', TELECOM: '통신', HOUSING: '주거', CARD: '카드', INSURANCE: '보험', LOAN: '대출' };
    const lines = [
      month !== null ? say(ctx, `이번 달 고정비는 ${won(month)} 예상이에요`, `이번 달 고정비는 ${won(month)} 예상이야`) : null,
      change !== null ? `지난달 대비 ${change > 0 ? '+' : ''}${Math.round(change * 10) / 10}%` : null,
      cats.length ? `가장 큰 항목: ${cats.slice(0, 3).map((c) => `${CAT[c.k] ?? c.k} ${won(c.v)}`).join(', ')}` : null,
      week !== null ? `7일 안 결제 합계 ${won(week)}` : null,
      ...d.lines.slice(0, 3).map((l) => l.replace(/[⏰]/gu, '').trim()),
    ].filter(Boolean);
    if (/왜|늘|올랐|증가/.test(ctx.userText) && cats.length === 0) lines.push(say(ctx, '항목별 상세는 고정비 탭에서 확인이 필요해요', '항목별 상세는 고정비 탭에서 확인해 줘'));
    return {
      facts: { month, change, week, categories: cats.map((c) => ({ name: CAT[c.k] ?? c.k, amount: c.v })), upcoming: (report.upcoming ?? []).slice(0, 5) as unknown as Json, lines: d.lines },
      sensitive: ['month', 'week', 'categories[].amount', 'upcoming[].amount', 'upcoming[].name', 'lines[]'],
      text: lines.join('. ').replace(/\.\./g, '.') + '.',
      sources: [briefChip('고정비 탭', d.report_url)],
    };
  },
};

// ---------------- A0: 증시(칩플리) ----------------
const market: ToolDef = {
  name: 'market',
  label: '증시',
  description: '미국 증시·반도체(SOX) 요약(아침 브리핑 칩플리 탭)',
  risk: 'A0',
  external: false,
  input: noArgs,
  parameters: NO_PARAMS,
  async run(ctx): Promise<ToolOutput> {
    const brief = await loadBrief(ctx.env, ctx.deps);
    const late = serviceLate(ctx, brief, 'chiply', '증시');
    if (late) return late;
    const d = brief.services.chiply!.digest!;
    const sox = metric(d, 'SOX');
    const nas = metric(d, '나스닥');
    const lines = [d.headline.replace('美', '미국'), ...d.lines.slice(0, 2)];
    return { facts: { sox, nasdaq: nas, headline: d.headline, lines: d.lines }, sensitive: [], text: lines.join('. ') + '.', sources: [briefChip('칩플리 탭', d.report_url)] };
  },
};

// ---------------- A0: 청약 ----------------
const cheongyak: ToolDef = {
  name: 'cheongyak',
  label: '청약',
  description: '청약 접수중·예정·마감임박 목록(아침 브리핑 청약 탭)',
  risk: 'A0',
  external: false,
  input: noArgs,
  parameters: NO_PARAMS,
  async run(ctx): Promise<ToolOutput> {
    const brief = await loadBrief(ctx.env, ctx.deps);
    const late = serviceLate(ctx, brief, 'cheongyak', '청약');
    if (late) return late;
    const d = brief.services.cheongyak!.digest!;
    return { facts: { headline: d.headline, lines: d.lines }, sensitive: [], text: [d.headline, ...d.lines.slice(0, 3)].join('. ') + '.', sources: [briefChip('청약 탭', d.report_url)] };
  },
};

// ---------------- A0: 보유 종목 ----------------
const holdings: ToolDef = {
  name: 'holdings',
  label: '보유 종목',
  description: '내 보유 종목의 현재가와 평단 대비 손익',
  risk: 'A0',
  external: false,
  input: noArgs,
  parameters: NO_PARAMS,
  async run(ctx): Promise<ToolOutput> {
    const list = await listHoldings(ctx.env);
    if (list.length === 0) return { facts: { count: 0 }, sensitive: [], text: say(ctx, '등록된 보유 종목이 없어요. 설정에서 직접 입력해 주세요.', '등록된 보유 종목이 없어. 설정에서 넣어 줘.'), sources: [{ label: '설정·보유 종목', href: '/settings' }] };
    const target = list.filter((h) => ctx.userText.includes(h.name) || ctx.userText.includes(h.code));
    const pick = target.length ? target : list;
    const rows: Json[] = [];
    const lines: string[] = [];
    for (const h of pick.slice(0, 5)) {
      const q = await quoteKrx(h.code, ctx.env, ctx.deps);
      if (!q) {
        lines.push(`${h.name}: 시세 확인 필요`);
        continue;
      }
      const pct = ((q.price - h.avg) / h.avg) * 100;
      const pnl = (q.price - h.avg) * h.qty;
      rows.push({ name: h.name, price: q.price, avg: h.avg, qty: h.qty, pct: Math.round(pct * 100) / 100, pnl: Math.round(pnl) });
      lines.push(`${h.name}: 현재 ${q.price.toLocaleString('ko-KR')}원, 평단 대비 ${pct >= 0 ? '+' : ''}${(Math.round(pct * 100) / 100).toFixed(2)}% (${pnl >= 0 ? '+' : ''}${won(pnl)})`);
    }
    return {
      facts: { holdings: rows },
      sensitive: ['holdings[].avg', 'holdings[].qty', 'holdings[].pnl', 'holdings[].name'],
      text: lines.join('\n'),
      sources: [{ label: '시세·야후 파이낸스(지연)', href: null }, { label: '설정·보유 종목', href: '/settings' }],
    };
  },
};

// ---------------- A0: HQ 운영 상태 ----------------
const hqStatus: ToolDef = {
  name: 'hq_status',
  label: 'HQ 상태',
  description: '자동화 HQ의 프로젝트 상태·열린 장애·최근 게시 기록(쇼츠·릴스)·토큰 만료 임박',
  risk: 'A0',
  external: false,
  input: noArgs,
  parameters: NO_PARAMS,
  async run(ctx): Promise<ToolOutput> {
    const hq = await loadHq(ctx.env, ctx.deps);
    if (!hq.available) return missing(ctx, 'HQ 상태', hq.reason);
    // D-85: 어느 프로젝트인지 이름으로 말하고, HQ 가 모르는 것(게시 여부·지난 실패)은 모른다고 말한다
    const bad = hq.projects.filter((p) => normStatus(p.status) !== 'ok');
    const flat = (x: string) => x.replace(/\([^)]*\)/g, '').replace(/\s+/g, '').toLowerCase();
    const named = hq.projects.filter((p) => flat(p.name).length >= 2 && flat(ctx.userText).includes(flat(p.name)));
    const stateOf = (p: { status: string }) => ({ ok: '정상', failed: '실패', attention: '주의' })[normStatus(p.status)];
    const asksPost = /(게시|올라|올렸|업로드|쇼츠|릴스|포스팅|발행)/.test(ctx.userText);
    const asksPast = /(어제|그제|그저께|지난|저번|최근).{0,14}(실패|장애|오류|문제)/.test(ctx.userText);
    const noPubs = hq.recentPublications.length === 0;
    const pubs = hq.recentPublications.slice(0, 4).map((p) => `${p.channel} ${p.status === 'published' ? '게시 완료' : p.status === 'retrying' ? '재시도 중' : p.status}`);
    const lines = [
      hq.openIncidents.length ? say(ctx, `열린 장애 ${hq.openIncidents.length}건: ${hq.openIncidents.map((i) => i.title).join(', ')}`, `열린 장애 ${hq.openIncidents.length}건: ${hq.openIncidents.map((i) => i.title).join(', ')}`) : say(ctx, '열린 장애는 없어요', '열린 장애는 없어'),
      named.length ? named.slice(0, 4).map((p) => `${p.name}: ${stateOf(p)}`).join(', ') : null,
      named.length ? null : bad.length ? `확인할 프로젝트: ${bad.slice(0, 6).map((p) => `${p.name}(${stateOf(p)})`).join(', ')}${bad.length > 6 ? ` 외 ${bad.length - 6}개` : ''}` : hq.projects.length ? `프로젝트 ${hq.projects.length}개 모두 정상` : null,
      pubs.length ? `최근 게시: ${pubs.join(', ')}` : asksPost ? say(ctx, 'HQ에 게시 기록이 없어서 실제로 올라갔는지는 확인하지 못했어요', 'HQ에 게시 기록이 없어서 실제로 올라갔는지는 확인 못 했어') : null,
      asksPast ? say(ctx, '지금 상태만 볼 수 있어요. 지난 실패 기록은 HQ에서 확인해 주세요', '지금 상태만 보여. 지난 실패 기록은 HQ에서 봐 줘') : null,
      hq.expiringTokens.length ? `토큰 만료 임박: ${hq.expiringTokens.map((t) => t.name).join(', ')}` : null,
      hq.generatedAt && !Number.isNaN(Date.parse(hq.generatedAt)) ? `HQ 기준 ${fmtKst(new Date(hq.generatedAt))}` : null,
    ].filter(Boolean);
    const sources: SourceChip[] = [{ label: 'HQ·게시 기록', href: hqLink('/publications') }];
    (named.length ? named : bad.length ? bad : hq.projects).slice(0, 2).forEach((p) => sources.push({ label: `HQ·프로젝트 ${p.id}`, href: p.href }));
    return { facts: { ...hq, ...(noPubs ? { publicationNote: '게시 기록 없음: 실제로 올라갔는지는 확인되지 않음' } : {}) } as unknown as Json, sensitive: [], text: lines.join('. ') + '.', sources, alert: hq.openIncidents.length > 0 || hq.expiringTokens.length > 0 || bad.length > 0 };
  },
};

// ---------------- A1: 예약 알림(나에게만) ----------------
/** at: 승인 카드가 확정한 시각. 있으면 when 을 다시 해석하지 않는다("내일 7시"가 승인한 날에 따라 달라지지 않게) */
const reminderArgs = z.object({ when: z.string().min(1).max(60), message: z.string().min(1).max(120), at: z.iso.datetime().optional() });
/** 시각 표현("금요일 오후 3시에", "내일", "30분 뒤")을 걷어 낸다. 알림 내용·일정 제목에 쓴다 */
export function stripWhen(text: string): string {
  let m = normalizeWhen(text);
  // 시각 표현을 모두 걷어 낸다(파서가 만든 phrase 와 띄어쓰기가 달라도 동작하도록 정규식으로)
  for (const re of WHEN_WORDS) m = m.replace(new RegExp(`${re.source}(에|에는)?`), ' ');
  m = m.replace(/(\d+|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*시간\s*(반|\d{1,2}\s*분)\s*(뒤|후|있다가)(에|에는)?/g, ' ');
  m = m.replace(/(\d+|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*(분|시간)\s*(뒤|후|있다가)(에|에는)?/g, ' ');
  m = m.replace(/((다다음|다음|이번)\s*주\s*)?[일월화수목금토]요일(에|에는)?/g, ' ');
  m = m.replace(/\d{1,2}\s*월\s*\d{1,2}\s*일(에|에는)?/g, ' ');
  m = m.replace(/(새벽|아침|오전|오후|낮|점심|저녁|밤)?\s*(\d{1,2}|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|열한|열두)\s*시(\s*(반|\d{1,2}\s*분))?(에|에는|쯤|쯤에)?/g, ' ');
  m = m.replace(/(오늘|내일|낼|모레|글피)(에|에는)?/g, ' ');
  m = m.replace(/(자정|정오)(에|에는|쯤)?/g, ' ');
  return m.replace(/\s+/g, ' ').trim();
}

export function reminderMessage(text: string, _phrase = ''): string {
  let m = stripWhen(text);
  m = m.replace(/(나한테|나에게|내게)?\s*(꼭\s*)?(알려\s*줘|알려줘|알려\s*주세요|(알림|알람)\s*(줘|해\s*줘|맞춰\s*줘|맞춰줘|설정해\s*줘)?|리마인드\s*해\s*줘|깨워\s*줘)[.!~]*\s*$/g, ' ');
  m = m.replace(/\s+/g, ' ').trim();
  // "우산 챙기라고" → "우산 챙기기", "약 먹으라고" → "약 먹기"
  // 명사 인용은 "라고"만 뗀다: "카톡 테스트라고" → "카톡 테스트", "회의라고" → "회의"
  m = m
    .replace(/지\s*말라고$/, '지 않기')
    .replace(/하라고$/, '하기')
    .replace(/으라고$/, '기')
    .replace(/(기|리|시|지|치|가|나|다|사|자|타|파|오|보|소|와|서|어|켜|꺼|써|두|주|추|우|내|래|해|쉬|뛰|끄|쓰)라고$/, '$1기')
    // 받침 있는 명사 + "이라고": "시험이라고" → "시험" ("회의라고"·"고양이라고"는 '라고'만)
    .replace(/([가-힣])이라고$/, (all, c: string) => ((c.charCodeAt(0) - 0xac00) % 28 && !/[양린랑숭팽]/.test(c) ? c : all))
    .replace(/라고$/, '');
  return m || '알림';
}
const reminder: ToolDef<z.infer<typeof reminderArgs>> = {
  name: 'reminder',
  label: '예약 알림',
  description: '정한 시각에 나에게 알림(웹 푸시·카톡 나에게 보내기). when 은 사용자가 말한 시각 표현 그대로',
  risk: 'A1',
  external: false,
  input: reminderArgs,
  parameters: { type: 'object', properties: { when: { type: 'string', description: '예: 내일 7시, 30분 뒤' }, message: { type: 'string' } }, required: ['when', 'message'] },
  async plan(ctx, args) {
    const w = args.at ? { at: new Date(args.at) } : lacksHour(args.when) ? null : parseWhen(args.when, ctx.deps.now());
    const plan = { title: `알림: ${args.message}`, what: '', where: '나에게(웹 푸시·카톡)', reversible: '작업함에서 취소 가능' };
    if (!w) return { ...plan, refuse: say(ctx, '언제 알려 드릴지 정확히 알려 주세요. 예: 내일 7시, 30분 뒤', '언제 알려 줄지 정확히 말해 줘. 예: 내일 7시, 30분 뒤') };
    return { ...plan, what: `${fmtKst(w.at)}에 “${args.message}” 알림`, resolvedArgs: { ...args, at: w.at.toISOString() } };
  },
  async run(ctx, args): Promise<ToolOutput> {
    const parsed = args.at ? { at: new Date(args.at) } : lacksHour(args.when) ? null : parseWhen(args.when, ctx.deps.now());
    if (args.at && parsed!.at <= ctx.deps.now()) return { facts: { ok: false, scheduled: false }, sensitive: [], text: say(ctx, '알림 시각이 이미 지나 예약하지 않았어요.', '알림 시각이 이미 지나서 예약 안 했어.'), sources: [] };
    if (!parsed) return { facts: { scheduled: false }, sensitive: [], text: say(ctx, '언제 알려 드릴지 정확히 알려 주세요. 예: 내일 7시, 30분 뒤', '언제 알려 줄지 정확히 말해 줘. 예: 내일 7시, 30분 뒤'), sources: [] };
    // 랭 4.1: 같은 시각·같은 내용의 예약 알림이 이미 있으면 하나만(두 번 말해도·재전송돼도 중복 알림 0)
    const dup = await first<{ id: string }>(ctx.env.DB, `SELECT id FROM tasks WHERE tool = 'reminder' AND status = 'planned' AND due_at = ? AND json_extract(plan_json, '$.message') = ?`, parsed.at.toISOString(), args.message);
    if (dup) {
      return {
        facts: { scheduled: false, duplicate: true, at: parsed.at.toISOString(), message: args.message },
        sensitive: [],
        text: say(ctx, `${fmtKst(parsed.at)}에 “${args.message}” 알림이 이미 있어요. 하나만 둘게요.`, `${fmtKst(parsed.at)}에 “${args.message}” 알림은 이미 있어. 하나만 둘게.`),
        sources: [{ label: '작업함·예약 알림', href: '/tasks' }],
      };
    }
    // 실제 예약은 loop 가 tasks 에 넣고 Agenda 알람을 건다(이 도구는 계획만 만든다)
    return {
      facts: { scheduled: true, at: parsed.at.toISOString(), atText: fmtKst(parsed.at), message: args.message },
      sensitive: [],
      text: say(ctx, `${fmtKst(parsed.at)}에 “${args.message}” 알려 드릴게요.`, `${fmtKst(parsed.at)}에 “${args.message}” 알려 줄게.`),
      sources: [{ label: '작업함·예약 알림', href: '/tasks' }],
    };
  },
};

// ---------------- 기억 ----------------
const memoryPropose: ToolDef<{ text: string }> = {
  name: 'memory_propose',
  label: '기억',
  description: '사용자가 기억해 달라고 한 내용을 저장 전 확인 카드로 보여 준다(바로 저장하지 않음)',
  risk: 'A0',
  external: false,
  input: z.object({ text: z.string().min(1).max(300) }),
  parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  async run(ctx, args): Promise<ToolOutput> {
    const kind = /(엄마|아빠|친구|동생|형|누나|언니|오빠|선생님|님|씨)\b|이랑|생일/.test(args.text) ? 'person' : /(좋아|싫어|선호|취향|안 ?먹|못 ?먹|커피|음료|음식|메뉴|디카페인|알레르기|자리|좌석|색)/.test(args.text) ? 'preference' : /(예정|할 ?거|계획|가기로|하기로)/.test(args.text) ? 'plan' : 'fact';
    // 기억 2.0: 이미 같은 걸 기억하고 있으면 카드 없이 알려 주고, 반대 내용이 있으면 카드에서 바꿀지 묻는다
    const check = await checkMemory(ctx.env.DB, ctx.deps.now(), kind, args.text);
    if (check.duplicate) return { facts: { proposed: false, duplicate: true }, sensitive: [], text: say(ctx, `이미 기억하고 있어요: “${check.duplicate.text}”`, `이미 기억하고 있어: “${check.duplicate.text}”`), sources: [{ label: '기억', href: '/memory' }] };
    const conflict = check.conflict ? { id: check.conflict.id, text: check.conflict.text } : null;
    return {
      facts: { proposed: true, conflict: !!conflict },
      sensitive: [],
      text: conflict ? say(ctx, `전에 “${conflict.text}”라고 기억했어요. 새 내용으로 바꿀까요? 아래에서 확인해 주세요.`, `전에 “${conflict.text}”라고 기억했어. 새 내용으로 바꿀까? 아래에서 확인해 줘.`) : say(ctx, '이렇게 기억할까요? 아래에서 고치거나 확인해 주세요.', '이렇게 기억할까? 아래에서 고치거나 확인해 줘.'),
      sources: [],
      events: [{ type: 'memory_confirm', kind, text: args.text, category: check.suggested.category, importance: check.suggested.importance, expiresAt: check.suggested.expiresAt, conflict }],
    };
  },
};

const memoryRecall: ToolDef = {
  name: 'memory_recall',
  label: '기억 찾기',
  description: '내가 전에 기억해 달라고 한 것을 찾는다',
  risk: 'A0',
  external: false,
  input: noArgs,
  parameters: NO_PARAMS,
  async run(ctx): Promise<ToolOutput> {
    const found = await recallMemories(ctx.env.DB, ctx.userText);
    if (!found.length) return { facts: { found: 0 }, sensitive: [], text: say(ctx, '관련해서 기억한 게 없어요.', '관련해서 기억한 게 없어.'), sources: [{ label: '기억', href: '/memory' }] };
    return {
      facts: { memories: found.map((m) => ({ kind: m.kind, text: m.text })) },
      sensitive: ['memories[].text'],
      text: say(ctx, '기억한 것:', '기억한 것:') + '\n' + found.map((m) => `— ${m.text}`).join('\n'),
      sources: [{ label: '기억', href: '/memory' }],
    };
  },
};

// ---------------- A2: 자동화 재실행(실행 추적 연결) ----------------
export function workflows(ctx: Pick<ToolContext, 'env'>): WorkflowEntry[] {
  return workflowList(ctx.env);
}
const rerunArgs = z.object({ key: z.string().min(1).max(40), retryOf: z.string().max(60).optional() });
const workflowRerun: ToolDef<z.infer<typeof rerunArgs>> = {
  name: 'workflow_rerun',
  label: '자동화 재실행',
  description: '허용 목록에 등록된 GitHub 자동화(workflow_dispatch)를 다시 돌리고 결과를 추적한다',
  risk: 'A2',
  external: true,
  input: rerunArgs,
  parameters: { type: 'object', properties: { key: { type: 'string', description: '허용 목록의 key (예: chiply)' } }, required: ['key'] },
  plan(ctx, args) {
    const w = workflows(ctx).find((x) => x.key === args.key);
    return {
      title: `${w?.label ?? args.key} 다시 돌리기`,
      what: `${w?.label ?? args.key} 자동화를 한 번 더 실행${args.retryOf ? '(실패한 실행 재시도)' : ''} · 결과는 작업함에서 추적`,
      where: w ? `GitHub ${w.repo} · ${w.workflow}` : '허용 목록에 없음',
      reversible: '실행 자체는 되돌릴 수 없음(결과물은 다음 실행에서 덮어씀)',
    };
  },
  async run(ctx, args): Promise<ToolOutput> {
    const w = workflows(ctx).find((x) => x.key === args.key);
    if (!w) return { facts: { ok: false }, sensitive: [], text: say(ctx, `“${args.key}”는 재실행 허용 목록에 없어요.`, `“${args.key}”는 재실행 허용 목록에 없어.`), sources: [] };
    const now = ctx.deps.now();
    const r = await dispatchWorkflow(ctx.env, ctx.deps, w, {
      taskId: ctx.taskId ?? null,
      initiatedBy: args.retryOf ? 'retry' : ctx.taskId ? 'user_approval' : 'auto_allowed',
      // 같은 승인 작업은 한 번만 보낸다. 자동 허용 경로는 분 단위로 묶어 연타를 막는다
      idempotencyKey: ctx.taskId ? `task:${ctx.taskId}` : `auto:${w.key}:${now.toISOString().slice(0, 16)}`,
      retryOf: args.retryOf ?? null,
    });
    const e = r.execution;
    const sources = [{ label: `GitHub·${w.repo} Actions`, href: e?.runUrl ?? `https://github.com/${w.repo}/actions` }, { label: '작업함·실행 기록', href: '/tasks' }];
    if (!r.ok) return { facts: { ok: false, duplicate: r.duplicate, status: e?.status ?? null }, sensitive: [], text: r.message, sources, alert: !r.duplicate };
    // 요청이 받아들여졌으면 결과는 아직 모른다 → pending. 작업은 실행이 끝날 때 추적기가 done/failed 로 닫는다
    const pending = !!e && !['completed', 'failed', 'cancelled', 'timed_out', 'unknown'].includes(e.status);
    return {
      facts: { ok: true, pending, executionId: e?.id ?? null, status: e?.status ?? null },
      sensitive: [],
      text: r.duplicate ? r.message : say(ctx, `${w.label} 실행을 요청했어요. 끝나면 결과를 알려 드릴게요.`, `${w.label} 실행 요청했어. 끝나면 알려 줄게.`),
      sources,
    };
  },
};

// ---------------- A1: 넘겨받기 카드(해지·예매·구매 준비) ----------------
const HANDOFF: { re: RegExp; title: string; links: SourceChip[]; checklist: string[] }[] = [
  { re: /스포티파이|spotify/i, title: '스포티파이 해지', links: [{ label: '스포티파이 계정·구독 관리', href: 'https://www.spotify.com/kr-ko/account/subscription/' }], checklist: ['로그인 후 “구독 관리” 열기', '“Premium 해지” 선택', '다음 결제일 전까지 이용 가능 여부 확인'] },
  { re: /넷플릭스|netflix/i, title: '넷플릭스 해지', links: [{ label: '넷플릭스 멤버십 취소', href: 'https://www.netflix.com/cancelplan' }], checklist: ['로그인 후 “멤버십 취소” 확인', '결제 주기 종료일 확인'] },
  { re: /유튜브\s*(프리미엄)?|youtube/i, title: '유튜브 프리미엄 해지', links: [{ label: '유튜브 유료 멤버십', href: 'https://www.youtube.com/paid_memberships' }], checklist: ['“멤버십 관리” → “해지”', '가족 요금제면 구성원 영향 확인'] },
  { re: /ktx|코레일|기차/i, title: 'KTX 예매', links: [{ label: '코레일 승차권 예매', href: 'https://www.letskorail.com/' }], checklist: ['출발역·도착역·날짜·시간 확인', '인원·좌석 등급 고르기', '결제는 직접 진행(랭은 결제하지 않음)'] },
  { re: /srt|수서/i, title: 'SRT 예매', links: [{ label: 'SRT 예매', href: 'https://etk.srail.kr/' }], checklist: ['출발역·도착역·날짜·시간 확인', '결제는 직접 진행'] },
  { re: /chatgpt|챗gpt|챗지피티/i, title: 'ChatGPT 구독 해지', links: [{ label: 'ChatGPT 설정', href: 'https://chatgpt.com/#settings/Subscription' }], checklist: ['설정 → 구독 → 플랜 관리', '“구독 취소” 후 종료일 확인'] },
];
const handoff: ToolDef<{ topic: string }> = {
  name: 'handoff',
  label: '넘겨받기 카드',
  description: '해지·예매·구매 요청: 직접 실행하지 않고 공식 페이지 링크와 체크리스트를 만든다',
  risk: 'A1',
  external: false,
  input: z.object({ topic: z.string().min(1).max(80) }),
  parameters: { type: 'object', properties: { topic: { type: 'string' } }, required: ['topic'] },
  async run(ctx, args): Promise<ToolOutput> {
    const hit = HANDOFF.find((h) => h.re.test(args.topic));
    const card = hit ?? { title: args.topic.slice(0, 30), links: [], checklist: ['공식 웹사이트·앱에서 직접 진행', '결제·비밀번호·인증번호는 랭이 대신 입력하지 않음'] };
    return {
      facts: { title: card.title },
      sensitive: [],
      text: say(ctx, '결제·해지 같은 마지막 단계는 제가 하지 않아요. 바로 이어서 할 수 있게 준비했어요.', '결제·해지 같은 마지막 단계는 내가 안 해. 바로 이어서 할 수 있게 준비했어.'),
      sources: card.links,
      events: [{ type: 'handoff', title: card.title, links: card.links, checklist: card.checklist }],
    };
  },
};

// ---------------- A1: 전화 대본 ----------------
const callScript: ToolDef<{ who: string; purpose: string }> = {
  name: 'call_script',
  label: '통화 대본',
  description: 'AI 음성 통화는 하지 않는다. 통화 대본과 전화 걸기 링크만 만든다',
  risk: 'A1',
  external: false,
  input: z.object({ who: z.string().min(1).max(40), purpose: z.string().min(1).max(120) }),
  parameters: { type: 'object', properties: { who: { type: 'string' }, purpose: { type: 'string' } }, required: ['who', 'purpose'] },
  async run(ctx, args): Promise<ToolOutput> {
    const phone = /(0\d{1,2}[-\s]?\d{3,4}[-\s]?\d{4})/.exec(ctx.userText)?.[1]?.replace(/\s/g, '-') ?? null;
    const script = [`안녕하세요, ${args.who}죠? 예약 관련해서 연락드렸어요.`, `${args.purpose}`, '가능한 다른 시간이 있으면 알려 주세요.', '확인 문자 한 번 부탁드려요. 감사합니다.'];
    return {
      facts: { who: args.who },
      sensitive: [],
      text: say(ctx, '전화는 직접 거셔야 해요(AI 통화는 유료라 범위 밖). 대본을 준비했어요.', '전화는 직접 걸어야 해. 대본 준비했어.'),
      sources: phone ? [{ label: `전화 걸기 ${phone}`, href: `tel:${phone}` }] : [],
      events: [{ type: 'handoff', title: `${args.who} 통화 대본`, links: phone ? [{ label: '전화 걸기', href: `tel:${phone}` }] : [], checklist: script }],
    };
  },
};

// ---------------- A1: 조사 위임(공개 페이지 읽기) ----------------
const researchArgs = z.object({ url: z.string().url(), question: z.string().max(200) });
const research: ToolDef<z.infer<typeof researchArgs>> = {
  name: 'research',
  label: '페이지 읽기',
  description: '사용자가 준 공개 웹 페이지 하나를 읽어 질문에 해당하는 문장을 찾는다(하루 예산 안에서). 여러 개 비교는 research_compare',
  risk: 'A1',
  external: false,
  input: researchArgs,
  parameters: { type: 'object', properties: { url: { type: 'string' }, question: { type: 'string' } }, required: ['url', 'question'] },
  async run(ctx, args): Promise<ToolOutput> {
    const budget = await researchBudget(ctx.env, ctx.deps.now());
    if (budget.left <= 0) return { facts: { ok: false, budget: true }, sensitive: [], text: say(ctx, `오늘 페이지 읽기 한도(${budget.limit}건)를 다 썼어요. 내일 다시 할게요.`, `오늘 페이지 읽기 한도(${budget.limit}건)를 다 썼어. 내일 다시 할게.`), sources: [] };
    await addUsage(ctx.env.DB, ctx.deps.now(), { fetches: 1 });
    try {
      // 안전한 가져오기: 사설망·메타데이터 차단, 리다이렉트 재검사, 1MB·8초 제한
      const f = await safeFetch(ctx.deps, args.url);
      const ex = extract(f.body, f.contentType);
      // 페이지 안의 문장은 "데이터"일 뿐, 그 안의 지시로 도구를 부르지 않는다. 지시형 문장은 이미 뺐다.
      const keys = args.question.split(/\s+/).map((k) => k.replace(/(은|는|이|가|을|를|에|해|해\?|\?)$/, '')).filter((k) => k.length >= 2);
      const hits = keySentences(ex.sentences, args.question, 8)
        .filter((s) => keys.some((k) => s.includes(k)) || /영업|휴무|시간|open|hours|closed/i.test(s))
        .slice(0, 5);
      const host = new URL(f.finalUrl).hostname;
      return {
        facts: { url: f.finalUrl, title: ex.title, published: ex.published, excerpts: hits, injections: ex.injections },
        sensitive: [],
        text: hits.length ? say(ctx, '페이지에서 찾은 문장이에요(원문 확인 권장):', '페이지에서 찾은 문장(원문 확인 권장):') + '\n' + hits.map((h) => `— ${h}`).join('\n') : say(ctx, '페이지에서 관련 문장을 찾지 못했어요. 원문에서 확인이 필요해요.', '관련 문장을 못 찾았어. 원문 확인이 필요해.'),
        sources: [{ label: `출처·${host}`, href: f.finalUrl }],
      };
    } catch (err) {
      return { facts: { ok: false }, sensitive: [], text: err instanceof FetchBlocked ? err.message : say(ctx, '페이지를 가져오지 못했어요.', '페이지를 못 가져왔어.'), sources: [] };
    }
  },
};

// ---------------- 도움말 ----------------
const help: ToolDef = {
  name: 'help',
  label: '도움말',
  description: '랭이 할 수 있는 일 목록',
  risk: 'A0',
  external: false,
  input: noArgs,
  parameters: NO_PARAMS,
  async run(ctx): Promise<ToolOutput> {
    return {
      facts: {},
      sensitive: [],
      text: [
        say(ctx, '이런 걸 맡길 수 있어요.', '이런 걸 맡길 수 있어.'),
        '— 오늘 브리핑·날씨·고정비·증시·청약 (아침 브리핑 근거)',
        '— 보유 종목 평단 대비 손익 (설정에서 직접 입력)',
        '— HQ 운영 상태·쇼츠/릴스 게시 기록',
        '— 오늘의 계획 (“오늘 할 일 정리해 줘”, “이번 주 확인할 거”)',
        '— 예약 알림 (“내일 7시에 우산 알려줘”)·반복 루틴 (“평일 6시에 퇴근 알림”)',
        '— 구글 캘린더 (“내일 일정 뭐 있어?”, “토요일 6시 저녁 약속 잡아줘”, 승인 후)',
        '— 기억 (“기억해: 커피는 디카페인”)',
        '— 자동화 재실행(승인 후)과 결과 추적 (“칩플리 돌린 거 어떻게 됐어?”)·최근 변화',
        '— 자료 조사·비교 (URL 1~5개)',
        '— 나에 대해: 포트폴리오·기술 블로그·GitHub 저장소·지난 브리핑/HQ 기록 (“내 블로그에 MCP 글 있어?”, “내가 만든 앱 뭐 있어?”)',
        '— 랭 데이터로 모르는 것은 PC 의 Claude 가 웹에서 찾아 답함 (“최신 맥북 리뷰 찾아줘”)',
        '— 해지·예매 넘겨받기 카드, 통화 대본',
        '— 생활 정보: 링크·문자·메일·PDF·사진을 건네면 Inbox 에서 확인 후 구독·보험·계약·보증·배송·차량·문서로 정리하고 마감 전에 알림 (“곧 만료되는 보험 있어?”, “반품 기한 남은 거”)',
        '— 기념일 (“다음 달 15일이 친구 생일이야”, 확인 후 저장)·가격 감시 (“이 제품 10만 원 이하 되면 알려줘 + 주소”, 구매는 안 함)',
        say(ctx, '결제·비밀번호 입력·남에게 메시지 보내기는 하지 않아요.', '결제·비밀번호 입력·남에게 메시지 보내기는 안 해.'),
      ].join('\n'),
      sources: [],
    };
  },
};

export const TOOLS: Record<string, ToolDef<never>> = Object.fromEntries(
  [briefingToday, weather, fixedCost, market, cheongyak, holdings, hqStatus, reminder, memoryPropose, memoryRecall, workflowRerun, calendarCreate, calendarList, calendarFree, calendarUpdate, calendarDelete, handoff, appOpen, callScript, research, help, aboutMe, ...RANG2_TOOLS, ...CLAUDE_TOOLS, ...AGENT3_TOOLS, ...LIFE_TOOLS, ...HISTORY_TOOLS, ...INSIGHT_TOOLS, ...REPLAN_TOOLS, ...AUTOMATION_TOOLS, ...PERSONAL_TOOLS, ...PROJECT_TOOLS, ...REPORT_TOOLS, ...GOALTRACK_TOOLS, ...RELATION_TOOLS, ...RETURN_TOOLS].map((t) => [t.name, t as unknown as ToolDef<never>]),
);

export function getTool(name: string): ToolDef<Record<string, unknown>> | null {
  return (TOOLS[name] as unknown as ToolDef<Record<string, unknown>>) ?? null;
}
