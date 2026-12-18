// 생활 정보 추출·분류(랭 4.0 §2-5). 규칙으로만 뽑는다(글자 추출에 AI 를 쓰지 않는다. 이미지 읽기만 ingest.ts 의 Workers AI 비전, 기본 꺼짐).
// 입력 글은 이미 민감 번호가 지워진 상태여야 한다(scrubSensitive). 원문에 없는 값은 만들지 않는다(null).
import type { ExtractedField, FieldConfidence, FieldSource, InboxKind } from '../../../shared/life';
import { INBOX_KIND_LABEL } from '../../../shared/life';
import { nearestRole, findDates } from './dates';
import { findAmounts } from './money';
import { maskReference } from './sensitive';

export interface ExtractInput {
  text: string;
  source: FieldSource;
  url?: string | null;
  title?: string | null;
  now: Date;
}
export interface ExtractResult {
  kind: InboxKind;
  /** 분류 근거가 약하면 false(사용자 확인 필요) */
  kindConfident: boolean;
  title: string;
  summary: string;
  fields: ExtractedField[];
}

const KIND_RULES: { kind: InboxKind; re: RegExp; weight: number }[] = [
  { kind: 'anniversary', re: /(생일|생신|결혼\s*기념일|기념일|돌잔치|환갑|칠순|제사)/, weight: 4 },
  { kind: 'insurance', re: /(보험|보장|피보험|보험료|자동차\s*보험|실손|insurance)/i, weight: 4 },
  { kind: 'subscription', re: /(구독|정기\s*결제|멤버십|membership|subscription|자동\s*갱신\s*결제|매월\s*결제|월\s*요금|무료\s*체험|트라이얼|넷플릭스|유튜브\s*프리미엄|스포티파이)/i, weight: 3 },
  { kind: 'delivery', re: /(배송|운송장|택배|출고|도착\s*예정|송장|배달\s*예정|delivery|shipped|tracking)/i, weight: 3 },
  { kind: 'warranty', re: /(보증\s*기간|품질\s*보증|무상\s*A\/?S|워런티|warranty)/i, weight: 3 },
  { kind: 'vehicle', re: /(자동차|차량|정기\s*검사|엔진\s*오일|타이어|정비|자동차\s*검사|차\s*검사)/, weight: 3 },
  { kind: 'contract', re: /(계약|약정|임대차|해지\s*가능|갱신\s*예정|만기|contract)/i, weight: 2 },
  { kind: 'reservation', re: /(예약[이가]?\s*(확정|완료|번호|안내|되었|됐)|예약되었|예약하신|체크인|check-in|booking|reservation)/i, weight: 3 },
  { kind: 'travel', re: /(항공|비행기|탑승|여행|호텔|숙소|에어비앤비|airbnb|flight|itinerary|여권)/i, weight: 2 },
  { kind: 'receipt', re: /(영수증|결제\s*완료|승인\s*번호|합계|부가세|카드\s*승인|receipt|paid)/i, weight: 3 },
  { kind: 'purchase', re: /(주문\s*(완료|번호|내역)|주문하신|구매\s*(완료|내역)|반품|교환\s*(가능|기한)|환불|order\s*(confirmed|number))/i, weight: 3 },
  { kind: 'document', re: /(여권|운전\s*면허|면허\s*갱신|증명서|신분증|회원권|자격증|공문|고지서|통지서)/, weight: 2 },
  { kind: 'appointment', re: /(약속|진료|병원\s*예약|면접|미팅|모임|만나기로)/, weight: 2 },
  { kind: 'restaurant', re: /(맛집|식당|카페|레스토랑|메뉴|가\s*보고\s*싶|가\s*볼래|다음에\s*가)/, weight: 2 },
  { kind: 'shopping', re: /(나중에\s*살|살\s*거|사고\s*싶|위시|장바구니|최저가|가격\s*(내리|떨어)|이하\s*(되면|면)|상품|제품)/, weight: 2 },
  { kind: 'reminder', re: /(해야\s*(함|해|돼|된다)|까지\s*(제출|신청|납부|처리)|잊지\s*말|챙겨야|마감)/, weight: 2 },
];

const SHOP_DOMAINS = /(coupang|11st|gmarket|auction|ssg|lotteon|musinsa|kurly|amazon|aliexpress|smartstore\.naver|shopping\.naver|29cm|ohou|danawa|apple\.com\/kr\/shop|samsung\.com\/sec)/i;
const PLACE_DOMAINS = /(map\.naver|place\.naver|map\.kakao|place\.map\.kakao|google\.[a-z.]+\/maps|catchtable|diningcode|mangoplate|tabling)/i;
const TRAVEL_DOMAINS = /(agoda|booking\.com|expedia|airbnb|yanolja|goodchoice|interpark|skyscanner|myrealtrip|klook|hotels\.com|tripadvisor)/i;

export function classify(text: string, url?: string | null): { kind: InboxKind; confident: boolean } {
  if (url) {
    if (SHOP_DOMAINS.test(url)) return { kind: 'shopping', confident: true };
    if (PLACE_DOMAINS.test(url)) return { kind: 'restaurant', confident: true };
    if (TRAVEL_DOMAINS.test(url)) return { kind: 'travel', confident: true };
  }
  const score = new Map<InboxKind, number>();
  for (const r of KIND_RULES) {
    const hits = text.match(new RegExp(r.re.source, r.re.flags.includes('g') ? r.re.flags : r.re.flags + 'g'))?.length ?? 0;
    if (hits) score.set(r.kind, (score.get(r.kind) ?? 0) + r.weight * Math.min(hits, 3));
  }
  const ranked = [...score.entries()].sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return { kind: url ? 'reference' : 'unknown', confident: false };
  const [top, second] = ranked;
  return { kind: top![0], confident: top![1] >= 4 && (!second || top![1] - second[1] >= 2) };
}

/** 근거 인용: 찾은 글자 앞뒤 문맥(200자 이하) */
function around(text: string, phrase: string, pad = 40): string | null {
  const i = text.indexOf(phrase);
  if (i < 0) return null;
  return text.slice(Math.max(0, i - pad), Math.min(text.length, i + phrase.length + pad)).replace(/\s+/g, ' ').trim().slice(0, 200);
}

const field = (key: string, value: string | number | null, confidence: FieldConfidence, source: FieldSource, evidence: string | null): ExtractedField => ({ key, value, confidence, source, evidence });

function firstLine(text: string): string {
  return (text.split(/\n/).map((l) => l.trim()).find((l) => l.length >= 2) ?? '').slice(0, 80);
}

/** 업체명: "[업체]" 머리, "업체/판매처/상호/가맹점: X", 메일 발신 도메인 */
function findVendor(text: string, url?: string | null): { value: string; evidence: string; exact: boolean } | null {
  const labeled = /(판매처|판매자|상호|가맹점|업체명|업체|보험사|회사|서비스명|발행\s*기관|발행처)\s*[:：]\s*([^\n,·|]{2,30})/.exec(text);
  if (labeled) return { value: labeled[2]!.trim(), evidence: labeled[0].trim(), exact: true };
  const bracket = /^\s*(?:\[Web발신\]\s*)?\[([^\]\n]{2,20})\]/.exec(text);
  if (bracket && !/web\s*발신|광고/i.test(bracket[1]!)) return { value: bracket[1]!.trim(), evidence: bracket[0].trim(), exact: true };
  if (url) {
    try {
      const host = new URL(url).hostname.replace(/^www\./, '');
      return { value: host, evidence: host, exact: false };
    } catch {
      /* 무시 */
    }
  }
  return null;
}

/** 업체 대표 번호만(휴대전화 번호는 저장하지 않는다) */
function findPhone(text: string): string | null {
  const m = /(?<!\d)(1[568]\d{2}-\d{4}|0(?:2|[3-6]\d)-\d{3,4}-\d{4}|080-\d{3,4}-\d{4})(?!\d)/.exec(text);
  return m ? m[1]! : null;
}

function findReference(text: string): { masked: string; evidence: string } | null {
  const m = /(예약\s*번호|주문\s*번호|운송장\s*(번호)?|송장\s*번호|접수\s*번호|order\s*(no\.?|number|#))\s*[:：#]?\s*([A-Za-z0-9-]{4,})/i.exec(text);
  if (!m) return null;
  return { masked: maskReference(m[4]!)!, evidence: `${m[1]} ${maskReference(m[4]!)}` };
}

function findCycle(text: string): 'monthly' | 'yearly' | 'weekly' | null {
  if (/(매월|월\s*\d|월간|월\s*요금|monthly|\/\s*월|per\s*month|매달)/i.test(text)) return 'monthly';
  if (/(매년|연간|연\s*\d|1년\s*단위|yearly|annual|\/\s*년)/i.test(text)) return 'yearly';
  if (/(매주|주간|weekly)/i.test(text)) return 'weekly';
  return null;
}

const RELATION_WORDS: [RegExp, string][] = [
  [/(엄마|아빠|어머니|아버지|부모님|형|누나|언니|오빠|동생|할머니|할아버지|이모|삼촌|고모|외삼촌|조카|사촌|장모|장인|시어머니|시아버지)/, 'family'],
  [/(남편|아내|와이프|신랑|배우자)/, 'spouse'],
  [/(친구|베프|동창)/, 'friend'],
  [/(팀장|부장|과장|대리|선배|후배|동료|사수|상사)/, 'colleague'],
];

/** 사람·관계(사용자가 말한 단어 그대로. 이름을 추론하지 않는다) */
function findPerson(text: string): { name: string; relationship: string; evidence: string } | null {
  const m = /([가-힣A-Za-z]{1,12}?)\s*(?:의|이|가)?\s*(생일|생신|결혼\s*기념일|기념일)/.exec(text);
  if (!m) return null;
  let name = m[1]!.replace(/(다음\s*달|이번\s*달|일|날|은|는)$/, '').trim();
  if (!name || /^(내|제|우리|나의)$/.test(name)) name = m[2]!.includes('결혼') ? '배우자' : '';
  if (!name) return null;
  const rel = RELATION_WORDS.find(([re]) => re.test(name))?.[1] ?? 'custom';
  return { name, relationship: rel, evidence: m[0] };
}

export function extractLife(input: ExtractInput): ExtractResult {
  const text = input.text.replace(/\r/g, '');
  const src = input.source;
  const { kind, confident } = classify(`${input.title ?? ''}\n${text}`, input.url);
  const fields: ExtractedField[] = [];

  const vendor = findVendor(text, input.url);
  // 제목: 받은 제목 → "상품: …"처럼 이름표가 붙은 물건 이름 → "[업체] 긴 문장"이면 "업체 종류" → 첫 줄
  const line = firstLine(text);
  const short = vendor?.exact && line.length > 30 && kind !== 'unknown' && kind !== 'reference' ? `${vendor.value} ${INBOX_KIND_LABEL[kind]}` : null;
  // 한 줄로 이어 붙인 문자도 본다: "주문 완료 상품: 텀블러 / 결제 금액 …" → "텀블러"
  const item =
    /(?:^|[\s\]/|,])(?:상품|제품|품)명?\s*[:：][ \t]*(\S.{0,78})/m
      .exec(text)?.[1]
      ?.split(/\s+[/|·]\s+|,\s+|\s+(?=(?:결제|주문|구매|배송|반품|교환|보증|수량|금액|가격)[^\s]{0,3}\s*(?:금액|기한|기간|일|번호)?\s*[:：\d])/)[0]
      ?.trim() || null;
  const title = (input.title?.trim() || item || short || line || input.url || '새 정보').slice(0, 80);
  fields.push(field('title', title, input.title ? 'verified' : 'needs_confirmation', src, input.title ? null : around(text, (!item && short ? vendor!.evidence : title).slice(0, 20))));

  if (vendor) fields.push(field('vendor', vendor.value, vendor.exact ? 'verified' : 'needs_confirmation', src, vendor.evidence));

  // 날짜: 문맥으로 역할을 붙인다. 연도가 원문에 있으면 verified, 아니면 확인 필요
  const dates = findDates(text, input.now);
  const usedRoles = new Set<string>();
  // 날짜 위치(같은 표현이 두 번 나오면 차례로)
  let cursor = 0;
  const located = dates.slice(0, 6).map((d) => {
    const i = text.indexOf(d.phrase, cursor);
    const at = i >= 0 ? i : text.indexOf(d.phrase);
    cursor = at >= 0 ? at + d.phrase.length : cursor;
    return { d, at };
  });
  const sorted = [...located].sort((a, b) => a.at - b.at);
  for (const { d, at: i } of located) {
    const prevEnd = sorted.filter((x) => x.at < i).reduce((m, x) => Math.max(m, x.at + x.d.phrase.length), 0);
    const lineEnd = text.indexOf('\n', i) < 0 ? text.length : text.indexOf('\n', i);
    const before = text.slice(Math.max(prevEnd, i - 24), i);
    const nextStart = sorted.find((x) => x.at > i)?.at ?? text.length;
    const after = text.slice(i + d.phrase.length, Math.min(lineEnd, nextStart, i + d.phrase.length + 16));
    let role = nearestRole(before, after) ?? (kind === 'anniversary' || kind === 'appointment' || kind === 'reservation' ? 'date' : kind === 'delivery' ? 'deliveryDate' : kind === 'reminder' ? 'dueDate' : 'date');
    if (usedRoles.has(role)) role = role === 'date' ? 'dueDate' : `${role}`;
    if (usedRoles.has(role)) continue;
    usedRoles.add(role);
    fields.push(field(role, d.date, d.exact ? 'verified' : 'needs_confirmation', src, around(text, d.phrase)));
  }
  const time = /(오전|오후)?\s*(\d{1,2})\s*[:시]\s*(\d{2})?\s*분?/.exec(text);
  if (time && dates.length && (kind === 'reservation' || kind === 'appointment' || kind === 'travel')) {
    let h = Number(time[2]);
    if (time[1] === '오후' && h < 12) h += 12;
    if (h <= 23) fields.push(field('time', `${String(h).padStart(2, '0')}:${time[3] ?? '00'}`, time[1] || time[3] ? 'verified' : 'needs_confirmation', src, around(text, time[0])));
  }

  // 금액: 목표 가격("10만 원 이하")과 일반 금액을 나눈다
  const amounts = findAmounts(text);
  const target = /([\d,.\s]+(?:억|만|천)?\s*[\d,]*\s*원?)\s*(이하|아래|밑으로|까지\s*떨어지면)/.exec(text);
  const targetAmt = target ? findAmounts(target[1]!.includes('원') ? target[1]! : `${target[1]}원`)[0] : undefined;
  if (targetAmt) fields.push(field('targetPrice', targetAmt.minor, 'verified', src, target![0].trim()));
  const main = amounts.find((a) => !targetAmt || a.minor !== targetAmt.minor);
  if (main) {
    fields.push(field('amount', main.minor, amounts.length === 1 || /(합계|총|결제\s*금액|청구|월\s*요금|보험료|납입)/.test(around(text, main.phrase, 12) ?? '') ? 'verified' : 'needs_confirmation', src, around(text, main.phrase)));
    fields.push(field('currency', main.currency, 'verified', src, null));
  }
  const cycle = findCycle(text);
  if (cycle && (kind === 'subscription' || kind === 'insurance' || main)) fields.push(field('cycle', cycle, 'needs_confirmation', src, null));

  const urlInText = /https?:\/\/[^\s<>"')\]]+/.exec(text)?.[0] ?? input.url ?? null;
  if (urlInText) fields.push(field('url', urlInText.replace(/[.,;:!?)>\]]+$/, ''), 'verified', src, null));
  const phone = findPhone(text);
  if (phone) fields.push(field('phone', phone, 'verified', src, around(text, phone, 16)));
  const ref = findReference(text);
  if (ref) fields.push(field('reference', ref.masked, 'verified', src, ref.evidence));
  const place = /(장소|주소|위치|매장)\s*[:：]\s*([^\n]{2,60})/.exec(text);
  if (place) fields.push(field('place', place[2]!.trim(), 'verified', src, place[0].trim()));

  if (kind === 'anniversary') {
    const person = findPerson(text);
    if (person) {
      fields.push(field('personName', person.name, 'needs_confirmation', src, person.evidence));
      fields.push(field('relationship', person.relationship, 'uncertain', src, null));
    }
  }

  const summary = summarize(text);
  return { kind, kindConfident: confident, title, summary, fields };
}

/** 첫 의미 있는 문장 1~2개(200자) */
function summarize(text: string): string {
  const s = text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?。]|다\.|요\.)\s+/)
    .filter((x) => x.trim().length >= 6)
    .slice(0, 2)
    .join(' ');
  return s.slice(0, 200);
}

/** 확인 없이 다음 단계로 갈 수 있는가: 핵심 필드가 모두 verified */
export function allVerified(fields: ExtractedField[], keys: string[]): boolean {
  return keys.every((k) => fields.find((f) => f.key === k)?.confidence === 'verified');
}
