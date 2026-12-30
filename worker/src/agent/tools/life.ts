// 랭 4.0 대화 도구: 생활 정보 수집(Inbox 로만 — 확인 후 저장), 생활 장부·기념일·가격 감시 조회, 가격 감시 등록.
// 날짜·금액은 저장값과 출처로만 답한다. 금액은 sensitive 로 표시해 LLM 경로에서는 자리표시자로 바뀐다.
import { z } from 'zod';
import { DUE_LABEL, INBOX_KIND_LABEL, LIFE_KIND_LABEL, topicJosa, type LifeKind } from '../../../../shared/life';
import { loadBrief } from '../../connectors/morningbrief';
import { diffDays, todayKst } from '../../life/dates';
import { upcoming } from '../../life/due';
import { ingest } from '../../life/ingest';
import { findAmounts, formatMoney } from '../../life/money';
import { createPrice, LifeError, listDates, listLife, listPrice } from '../../life/store';
import { upcomingOf } from '../../watch/detect';
import type { Json } from '../vault';
import { say, type ToolDef, type ToolOutput } from './types';

const LIFE_CHIP = { label: '생활 정보', href: '/life' };

// ---------------- 수집: Inbox 에 넣기(A1, 저장 아님) ----------------
const inboxArgs = z.object({ text: z.string().min(1).max(4000) });
export const inboxAdd: ToolDef<z.infer<typeof inboxArgs>> = {
  name: 'inbox_add',
  label: '생활 정보 받기',
  description: '사용자가 저장·보관·기억해 달라고 건넨 생활 정보(링크·문자·예약·구독·보험·기념일·살 물건)를 Inbox 에 넣는다. 확정 저장이 아니라 사용자 확인 대기다',
  risk: 'A1',
  external: false,
  input: inboxArgs,
  parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  async run(ctx, args): Promise<ToolOutput> {
    const url = /https?:\/\/[^\s<>"')\]]+/.exec(args.text)?.[0]?.replace(/[.,;:!?)>\]]+$/, '');
    const cleaned = args.text
      // 앞쪽 명령("이 문자 내용 저장해 줘:")과 뒤쪽 명령("… 저장해 줘")을 걷어 낸다
      .replace(/^\s*(?:랭아?,?\s*)?(?:이\s*)?(?:문자|링크|메일|내용|거|영수증|예약|정보)?\s*(?:내용\s*)?(?:좀\s*)?(?:저장|보관|기억|등록|넣어|담아)\s*(?:해\s*줘|해줘|해\s*둬|해\s*주세요|줘)\s*[:：]\s*/, '')
      .replace(/(이\s*(링크|내용|문자|거)\s*)?(저장|보관|기억|등록|넣어|담아)\s*(해\s*줘|해줘|해\s*둬|해\s*주세요|줘)?\.?\s*$/, '').trim();
    const onlyUrl = url && cleaned.replace(url, '').replace(/[^\p{L}\p{N}]/gu, '').length < 4;
    try {
      const r = await ingest(ctx.env, ctx.deps, onlyUrl ? { type: 'url', url } : { type: 'text', text: cleaned || args.text, ...(url ? { url } : {}) });
      const it = r.item;
      if (r.duplicateOf) return { facts: { added: false, duplicate: true }, sensitive: [], text: say(ctx, `이미 받아 둔 정보예요(“${it.title}”). 생활 화면 Inbox 에서 볼 수 있어요.`, `이미 받아 둔 거야(“${it.title}”). 생활 화면 Inbox 에서 볼 수 있어.`), sources: [LIFE_CHIP] };
      const kind = INBOX_KIND_LABEL[it.kind];
      const need = it.fields.filter((f) => f.confidence !== 'verified').length;
      const dropped = it.sensitiveFound.join('·');
      const warn = it.sensitiveFound.length ? say(ctx, ` ${dropped}${topicJosa(dropped)} 저장하지 않았어요.`, ` ${dropped}${topicJosa(dropped)} 저장 안 했어.`) : '';
      const err = it.error ? ` ${it.error}` : '';
      const text =
        it.status === 'failed'
          ? say(ctx, `받지 못했어요.${err}`, `못 받았어.${err}`)
          : say(ctx, `“${it.title}”을(를) ${kind}(으)로 Inbox 에 넣었어요.${need ? ` 확인이 필요한 값 ${need}개가 있어요.` : ''} 생활 화면에서 확인해 주시면 저장할게요.${warn}${err}`, `“${it.title}” ${kind}(으)로 Inbox 에 넣었어.${need ? ` 확인할 값 ${need}개 있어.` : ''} 생활 화면에서 확인해 주면 저장할게.${warn}${err}`);
      return { facts: { added: true, id: it.id, kind: it.kind, status: it.status, needsConfirm: need }, sensitive: [], text, sources: [LIFE_CHIP], alert: it.status === 'failed' };
    } catch (e) {
      return { facts: { added: false }, sensitive: [], text: e instanceof LifeError ? e.message : say(ctx, '생활 정보를 받지 못했어요.', '생활 정보를 못 받았어.'), sources: [], alert: true };
    }
  },
};

// ---------------- 조회: 생활 장부(A0) ----------------
const TOPICS = ['subscription', 'insurance', 'contract', 'warranty', 'return', 'delivery', 'vehicle', 'document', 'upcoming', 'monthly_fixed'] as const;
const queryArgs = z.object({ topic: z.enum(TOPICS), days: z.number().int().min(1).max(400).optional() });

export const lifeQuery: ToolDef<z.infer<typeof queryArgs>> = {
  name: 'life_query',
  label: '생활 장부',
  description: '저장한 생활 장부 조회: 구독·보험·계약·보증·반품 기한·배송·차량 검사·문서 만료·다가오는 마감·다음 달 고정 결제 합계',
  risk: 'A0',
  external: false,
  input: queryArgs,
  parameters: { type: 'object', properties: { topic: { type: 'string', enum: [...TOPICS] }, days: { type: 'number' } }, required: ['topic'] },
  async run(ctx, args): Promise<ToolOutput> {
    const now = ctx.deps.now();
    const today = todayKst(now);
    const facts: Record<string, Json> = {};
    const sensitive: string[] = [];
    const lines: string[] = [];
    try {
      if (args.topic === 'upcoming') {
        const up = (await upcoming(ctx.env, now, args.days ?? 30)).filter((u) => u.type !== 'price');
        if (!up.length) return { facts: { count: 0 }, sensitive, text: say(ctx, `${args.days ?? 30}일 안에 다가오는 생활 마감은 없어요.`, `${args.days ?? 30}일 안에 다가오는 생활 마감은 없어.`), sources: [LIFE_CHIP] };
        up.slice(0, 10).forEach((u, i) => {
          lines.push(`— ${u.date ? `${u.date.slice(5).replace('-', '/')}(${u.daysLeft === 0 ? '오늘' : `D-${u.daysLeft}`})` : '날짜 확인 필요'} ${u.title} ${u.label}`);
          facts[`u${i}`] = { title: u.title, date: u.date, label: u.label };
        });
        return { facts, sensitive, text: [say(ctx, `다가오는 생활 마감 ${up.length}건이에요.`, `다가오는 생활 마감 ${up.length}건이야.`), ...lines].join('\n'), sources: [LIFE_CHIP] };
      }
      if (args.topic === 'monthly_fixed') {
        // 다음 달: 고정비(MorningBrief, 읽기 전용) + 고정비와 연결 안 된 생활 장부 결제. 같은 항목은 한 번만
        const recs = (await listLife(ctx.env)).filter((r) => (r.kind === 'subscription' || r.kind === 'insurance') && r.cycle !== 'once');
        const brief = await loadBrief(ctx.env, ctx.deps).catch(() => null);
        const fixed = brief?.available ? upcomingOf(brief) : [];
        let own = 0;
        let ownCount = 0;
        for (const r of recs) {
          if (r.fixedcostRef || r.amountMinor == null || r.currency !== 'KRW') continue;
          const monthly = r.cycle === 'yearly' ? 0 : r.cycle === 'weekly' ? r.amountMinor * 4 : r.amountMinor;
          if (!monthly) continue;
          own += monthly;
          ownCount++;
          lines.push(`— ${r.name}: {{amt${ownCount}}} (생활 장부, ${r.sourceLabel})`);
          facts[`amt${ownCount}`] = formatMoney(monthly, 'KRW');
          sensitive.push(`amt${ownCount}`);
        }
        facts.own_total = formatMoney(own, 'KRW');
        sensitive.push('own_total');
        const fixedNote = brief?.available
          ? say(ctx, `고정비(아침 브리핑)에는 이번 달 예정 ${fixed.length}건이 있고, 다음 달 금액은 고정비 리포트에서 확인해 주세요. 고정비와 같은 항목은 두 번 세지 않았어요.`, `고정비(아침 브리핑)에 이번 달 예정 ${fixed.length}건이 있어. 다음 달 금액은 고정비 리포트에서 확인해 줘. 같은 항목은 두 번 안 셌어.`)
          : say(ctx, '고정비(아침 브리핑)는 지금 읽지 못해 확인이 필요해요.', '고정비(아침 브리핑)는 지금 못 읽어서 확인 필요해.');
        const head = ownCount ? say(ctx, `고정비와 연결되지 않은 생활 장부 정기 결제는 월 {{own_total}}(${ownCount}건)이에요.`, `고정비랑 연결 안 된 생활 장부 정기 결제는 월 {{own_total}}(${ownCount}건)이야.`) : say(ctx, '생활 장부에만 있는 정기 결제는 없어요.', '생활 장부에만 있는 정기 결제는 없어.');
        // 규칙 경로 답에는 실제 값을 넣는다(자리표시자는 LLM 경로용)
        const fill = (s: string) => s.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => String(facts[k] ?? '확인 필요'));
        return { facts, sensitive, text: fill([head, ...lines, fixedNote].join('\n')), sources: [LIFE_CHIP, { label: '아침 브리핑·고정비', href: null }] };
      }
      const kindOf: Record<string, LifeKind> = { subscription: 'subscription', insurance: 'insurance', contract: 'contract', warranty: 'purchase', return: 'delivery', delivery: 'delivery', vehicle: 'vehicle', document: 'document' };
      let recs = await listLife(ctx.env, { kind: kindOf[args.topic] });
      if (args.topic === 'return') recs = [...recs, ...(await listLife(ctx.env, { kind: 'purchase' }))].filter((r) => r.dates.returnDeadline && diffDays(today, r.dates.returnDeadline) >= 0);
      if (args.topic === 'warranty') recs = recs.filter((r) => r.dates.warrantyEndDate && diffDays(today, r.dates.warrantyEndDate) >= 0);
      const label = args.topic === 'return' ? '반품 기한이 남은 상품' : args.topic === 'warranty' ? '보증 기간이 남은 제품' : LIFE_KIND_LABEL[kindOf[args.topic]!];
      if (!recs.length) return { facts: { count: 0 }, sensitive, text: say(ctx, `저장한 ${label} 정보가 없어요. 문서·메일·사진을 생활 화면 Inbox 에 넣어 주시면 정리해 드릴게요.`, `저장한 ${label} 정보가 없어. 생활 화면 Inbox 에 넣어 주면 정리할게.`), sources: [LIFE_CHIP] };
      recs.slice(0, 10).forEach((r, i) => {
        const key = args.topic === 'return' ? 'returnDeadline' : args.topic === 'warranty' ? 'warrantyEndDate' : null;
        const d = key ? r.dates[key]! : r.nextDueDate;
        const dl = key ? (DUE_LABEL[key === 'returnDeadline' ? 'return_deadline' : 'warranty_end'] ?? '') : r.nextDueLabel ? (DUE_LABEL[r.nextDueLabel] ?? '') : '';
        const amt = r.amountMinor != null ? ` · {{a${i}}}` : '';
        if (r.amountMinor != null) {
          facts[`a${i}`] = `${formatMoney(r.amountMinor, r.currency)}${r.cycle === 'monthly' ? '/월' : r.cycle === 'yearly' ? '/년' : ''}`;
          sensitive.push(`a${i}`);
        }
        facts[`r${i}`] = { name: r.name, vendor: r.vendor, date: d ?? null, label: dl, amountKey: r.amountMinor != null ? `a${i}` : null, source: r.sourceLabel };
        const fixed = r.fixedcostRef ? ' · 금액은 고정비 참조' : '';
        lines.push(`— ${r.name}${r.vendor ? `(${r.vendor})` : ''}${d ? ` · ${dl} ${d.slice(5).replace('-', '/')}(D-${diffDays(today, d)})` : ''}${amt}${fixed} · 출처 ${r.sourceLabel}`);
      });
      const fill = (s: string) => s.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => String(facts[k] ?? '확인 필요'));
      return { facts: { ...facts, count: recs.length }, sensitive, text: fill([say(ctx, `${label} ${recs.length}건이에요.`, `${label} ${recs.length}건이야.`), ...lines].join('\n')), sources: [LIFE_CHIP] };
    } catch {
      return { facts: { available: false }, sensitive, text: say(ctx, '생활 장부를 읽지 못했어요.', '생활 장부를 못 읽었어.'), sources: [], alert: true };
    }
  },
};

// ---------------- 조회: 기념일·약속(A0) ----------------
const datesArgs = z.object({ days: z.number().int().min(1).max(400).default(31), familyOnly: z.boolean().optional(), who: z.string().max(20).optional() });
/** 같은 사람을 부르는 말 */
const SAME_PERSON = [['엄마', '어머니', '어머님', '모친'], ['아빠', '아버지', '아버님', '부친'], ['아내', '와이프', '집사람'], ['남편', '신랑']];
export const peopleDates: ToolDef<z.infer<typeof datesArgs>> = {
  name: 'people_dates',
  label: '기념일',
  description: '저장한 사람들의 생일·기념일·약속 중 다가오는 것(사용자가 저장한 것만)',
  risk: 'A0',
  external: false,
  input: datesArgs,
  parameters: { type: 'object', properties: { days: { type: 'number' }, familyOnly: { type: 'boolean' }, who: { type: 'string', description: '한 사람 것만 볼 때 이름이나 호칭' } }, required: [] },
  async run(ctx, args): Promise<ToolOutput> {
    const now = ctx.deps.now();
    let ds = (await listDates(ctx.env, now)).filter((d) => (d.daysLeft != null && d.daysLeft <= args.days) || (d.calendarType === 'lunar' && !d.nextDate));
    if (args.familyOnly) {
      const { listPeople } = await import('../../life/store');
      const fam = new Set((await listPeople(ctx.env, now)).filter((p) => p.relationship === 'family' || p.relationship === 'spouse').map((p) => p.id));
      ds = ds.filter((d) => d.personId && fam.has(d.personId));
    }
    if (args.who) {
      const names = SAME_PERSON.find((g) => g.includes(args.who!)) ?? [args.who];
      ds = ds.filter((d) => names.some((n) => `${d.personName ?? ''} ${d.label}`.includes(n)));
      if (!ds.length) return { facts: { count: 0 }, sensitive: [], text: say(ctx, `${args.who} 생일·기념일은 저장된 것이 없어요. “3월 5일이 ${args.who} 생일이야”처럼 알려 주시면 확인 후 저장해요.`, `${args.who} 생일·기념일은 저장된 게 없어. “3월 5일이 ${args.who} 생일이야”처럼 알려 주면 확인하고 저장할게.`), sources: [LIFE_CHIP] };
    }
    if (!ds.length) return { facts: { count: 0 }, sensitive: [], text: say(ctx, `${args.days}일 안에 저장한 기념일·약속은 없어요.`, `${args.days}일 안에 저장한 기념일·약속은 없어.`), sources: [LIFE_CHIP] };
    const lines = ds.slice(0, 10).map((d) => `— ${d.nextDate ? `${d.nextDate.slice(5).replace('-', '/')}(${d.daysLeft === 0 ? '오늘' : `D-${d.daysLeft}`})` : `음력 ${d.month}/${d.day}(올해 양력 날짜 확인 필요)`} ${d.personName ? `${d.personName} ` : ''}${d.label}`);
    const prep = ds.some((d) => d.daysLeft != null && d.daysLeft <= 14 && (d.kind === 'birthday' || d.kind === 'anniversary')) ? say(ctx, '선물 후보 링크를 주시면 비교해 드리고, 준비할 일·일정도 만들 수 있어요.', '선물 후보 링크 주면 비교해 주고, 준비할 일·일정도 만들 수 있어.') : '';
    return { facts: { count: ds.length }, sensitive: [], text: [say(ctx, `다가오는 기념일·약속 ${ds.length}건이에요.`, `다가오는 기념일·약속 ${ds.length}건이야.`), ...lines, prep].filter(Boolean).join('\n'), sources: [LIFE_CHIP] };
  },
};

// ---------------- 가격 감시 ----------------
export const priceWatchList: ToolDef = {
  name: 'price_watch_list',
  label: '가격 감시',
  description: '사고 싶은 상품(가격 감시) 목록과 목표 가격 도달 여부. 마지막 확인 시각을 함께 말한다',
  risk: 'A0',
  external: false,
  input: z.object({}).strict(),
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  async run(ctx): Promise<ToolOutput> {
    const now = ctx.deps.now();
    const items = await listPrice(ctx.env, now);
    if (!items.length) return { facts: { count: 0 }, sensitive: [], text: say(ctx, '가격을 감시 중인 상품이 없어요. 상품 주소와 목표 가격을 알려 주시면 등록할게요.', '가격 감시 중인 상품이 없어. 상품 주소랑 목표 가격 알려 주면 등록할게.'), sources: [LIFE_CHIP] };
    const reached = items.filter((i) => i.targetReached && !i.stale);
    const lines = items.slice(0, 10).map((i) => {
      const price = i.lastPriceMinor == null ? '가격 확인 전' : i.stale ? `마지막 확인 ${formatMoney(i.lastPriceMinor, i.currency)}(오래된 가격, ${i.lastOkAt ? i.lastOkAt.slice(5, 10).replace('-', '/') : '-'})` : `${formatMoney(i.lastPriceMinor, i.currency)}(${i.lastOkAt!.slice(5, 10).replace('-', '/')} 확인)`;
      return `— ${i.name}: ${price}${i.targetMinor != null ? ` · 목표 ${formatMoney(i.targetMinor, i.currency)}${i.targetReached && !i.stale ? ' · 도달' : ''}` : ''}${i.lastResult && !['ok', 'not_modified', 'manual'].includes(i.lastResult) ? ' · 자동 확인 실패(직접 입력 가능)' : ''}`;
    });
    return { facts: { count: items.length, reached: reached.length }, sensitive: [], text: [say(ctx, `가격 감시 ${items.length}개, 목표 가격 도달 ${reached.length}개예요. 자동 구매는 하지 않아요.`, `가격 감시 ${items.length}개, 목표 도달 ${reached.length}개야. 자동 구매는 안 해.`), ...lines].join('\n'), sources: [LIFE_CHIP] };
  },
};

const priceAddArgs = z.object({ url: z.string().url().max(2000), target: z.string().max(40).optional(), name: z.string().max(80).optional() });
export const priceWatchAdd: ToolDef<z.infer<typeof priceAddArgs>> = {
  name: 'price_watch_add',
  label: '가격 감시 등록',
  description: '상품 URL 과 목표 가격("10만 원 이하")을 가격 감시에 등록한다(하루 한 번 이하 확인, 구매는 하지 않음)',
  risk: 'A1',
  external: false,
  input: priceAddArgs,
  parameters: { type: 'object', properties: { url: { type: 'string' }, target: { type: 'string' }, name: { type: 'string' } }, required: ['url'] },
  async run(ctx, args): Promise<ToolOutput> {
    const target = args.target ? (findAmounts(/원/.test(args.target) ? args.target : `${args.target}원`)[0]?.minor ?? null) : null;
    try {
      const host = new URL(args.url).hostname.replace(/^www\./, '');
      const pw = await createPrice(ctx.env, ctx.deps.now(), { url: args.url, name: args.name || host, targetMinor: target, sourceType: 'text' });
      return { facts: { added: true, id: pw.id, target: target != null ? formatMoney(target) : null }, sensitive: [], text: say(ctx, `가격 감시에 등록했어요${target != null ? `(목표 ${formatMoney(target)} 이하)` : ''}. 하루 한 번 이하로 확인하고, 사이트가 막으면 직접 입력으로 바꿀게요. 구매는 하지 않아요.`, `가격 감시에 등록했어${target != null ? `(목표 ${formatMoney(target)} 이하)` : ''}. 하루 한 번 이하로 확인하고 구매는 안 해.`), sources: [LIFE_CHIP] };
    } catch (e) {
      return { facts: { added: false }, sensitive: [], text: e instanceof LifeError ? e.message : say(ctx, '등록하지 못했어요.', '등록 못 했어.'), sources: [], alert: true };
    }
  },
};

// ---------------- 메일(A0): Gmail 은 기본 꺼짐 → 수동 가져오기 안내 ----------------
export const mailStatus: ToolDef = {
  name: 'mail_status',
  label: '메일',
  description: '메일 정리 요청에 답한다. Gmail 연결은 기본 꺼짐이라 메일 내용 붙여 넣기·.eml 가져오기를 안내한다',
  risk: 'A0',
  external: false,
  input: z.object({}).strict(),
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  async run(ctx): Promise<ToolOutput> {
    return {
      facts: { gmail: false, manual: true },
      sensitive: [],
      text: say(
        ctx,
        'Gmail 연결은 아직 꺼져 있어서 메일함을 직접 읽지 않아요. 메일 내용을 대화에 붙여 넣거나, 생활 화면 Inbox 에서 .eml 파일을 가져오면 예약·결제·배송·갱신 정보를 뽑아 확인 대기로 넣어 드릴게요.',
        'Gmail 연결은 아직 꺼져 있어서 메일함을 직접 안 읽어. 메일 내용을 붙여 넣거나 생활 화면 Inbox 에서 .eml 파일을 가져오면 정리해서 확인 대기로 넣을게.',
      ),
      sources: [LIFE_CHIP],
    };
  },
};

export const LIFE_TOOLS = [inboxAdd, lifeQuery, peopleDates, priceWatchList, priceWatchAdd, mailStatus];
