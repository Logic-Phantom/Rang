// 랭 4.0 순수 함수: 민감 번호 거르기 · 날짜 · 금액 · 분류/추출 · 가격 파싱 · .eml · 알림 시점. 모든 값은 가짜다.
import { describe, expect, it } from 'vitest';
import { parseEml, decodeWords } from '../../shared/eml';
import { topicJosa } from '../../shared/life';
import { addMonths, findDates, nextAnnual, nextCycleDate } from '../../worker/src/life/dates';
import { dueCandidates } from '../../worker/src/life/due';
import { classify, extractLife } from '../../worker/src/life/extract';
import { classifyMail } from '../../worker/src/life/ingest';
import { findAmounts } from '../../worker/src/life/money';
import { evaluatePrice, parsePrice, robotsAllows } from '../../worker/src/life/price';
import { luhn, maskReference, scrubSensitive } from '../../worker/src/life/sensitive';
import { nextDateOf } from '../../worker/src/life/store';
import { whenPhrase, payloadFromFields } from '../../worker/src/life/convert';

const NOW = new Date('2026-12-15T00:00:00Z'); // KST 12-15 09:00

describe('민감 번호', () => {
  it('주민번호·카드(Luhn)·계좌·비밀번호를 지우고 무엇을 지웠는지 알려 준다', () => {
    const r = scrubSensitive('주민번호 900101-1234567, 카드 4111 1111 1111 1111, 계좌 110-123-456789, 비밀번호: abcd1234');
    expect(r.text).not.toContain('1234567');
    expect(r.text).not.toContain('4111 1111');
    expect(r.text).not.toContain('456789');
    expect(r.text).not.toContain('abcd1234');
    expect(r.found.length).toBeGreaterThanOrEqual(3);
  });
  it('전화·날짜·금액은 남긴다', () => {
    const r = scrubSensitive('문의 02-1234-5678, 2026-12-20 결제 13,900원');
    expect(r.text).toContain('02-1234-5678');
    expect(r.text).toContain('2026-12-20');
    expect(r.text).toContain('13,900원');
  });
  it('Luhn 과 참조 마스킹', () => {
    expect(luhn('4111111111111111')).toBe(true);
    expect(luhn('4111111111111112')).toBe(false);
    expect(maskReference('ABCD123456')).toMatch(/3456$/);
    expect(maskReference('ABCD123456')).not.toContain('ABCD');
  });
});

describe('날짜', () => {
  it('2월 29일 생일은 평년에 2월 28일', () => {
    expect(nextAnnual(2, 29, '2027-01-10')).toBe('2027-02-28');
    expect(nextAnnual(2, 29, '2028-01-10')).toBe('2028-02-29');
  });
  it('지난 날짜는 내년으로', () => expect(nextAnnual(3, 2, '2026-12-15')).toBe('2027-03-02'));
  it('월말 더하기는 말일로 자른다', () => expect(addMonths('2026-01-31', 1)).toBe('2026-02-28'));
  it('정기 결제 다음 날짜', () => {
    expect(nextCycleDate('2026-10-05', 'monthly', '2026-12-15')).toBe('2027-01-05');
    expect(nextCycleDate('2026-10-05', 'once', '2026-12-15')).toBeNull();
  });
  it('한국어 날짜 표현', () => {
    const ds = findDates('다음 달 15일 친구 생일, 12월 20일 예약, 내일 배송', NOW).map((d) => d.date);
    expect(ds).toContain('2027-01-15');
    expect(ds).toContain('2026-12-20');
    expect(ds).toContain('2026-12-16');
  });
  it('음력 날짜는 사용자가 넣은 양력 날짜만 쓴다', () => {
    const base = { calendar_type: 'lunar' as const, month: 1, day: 1, year: null, repeat_yearly: 1 };
    expect(nextDateOf({ ...base, solar_override: null }, '2026-12-15')).toBeNull();
    expect(nextDateOf({ ...base, solar_override: '2027-02-06' }, '2026-12-15')).toBe('2027-02-06');
  });
});

describe('금액', () => {
  it('원·만 원·달러', () => {
    expect(findAmounts('월 13,900원 결제')[0]?.minor).toBe(13900);
    expect(findAmounts('10만 원 이하')[0]?.minor).toBe(100000);
    expect(findAmounts('$12.99/month')[0]).toMatchObject({ minor: 1299, currency: 'USD' });
  });
  it('“원래”“원인” 같은 말은 금액이 아니다', () => expect(findAmounts('원래 가격은 모르고 원인은')).toHaveLength(0));
});

describe('분류·추출', () => {
  it('예약 문자', () => {
    const r = extractLife({ text: '[성수 레스토랑] 12월 20일 19:00 2명 예약이 확정되었습니다.', source: 'text', now: NOW });
    expect(r.kind).toBe('reservation');
    expect(r.fields.find((f) => f.key === 'date')?.value ?? r.fields.find((f) => /date/i.test(f.key))?.value).toBe('2026-12-20');
    expect(r.fields.find((f) => f.key === 'time')?.value).toBe('19:00');
  });
  it('구독 갱신·금액·주기', () => {
    const r = extractLife({ text: '스트리밍플러스 구독이 2027년 1월 5일에 갱신되며 월 13,900원이 결제됩니다.', source: 'email', now: NOW });
    expect(r.kind).toBe('subscription');
    expect(r.fields.find((f) => f.key === 'amount')?.value).toBe(13900);
    expect(r.fields.some((f) => f.value === '2027-01-05')).toBe(true);
  });
  it('반품 기한', () => {
    const r = extractLife({ text: '주문하신 상품은 12월 22일까지 반품 가능합니다.', source: 'email', now: NOW });
    expect(r.fields.find((f) => f.key === 'returnDeadline')?.value).toBe('2026-12-22');
  });
  it('기념일과 사람', () => {
    const r = extractLife({ text: '다음 달 15일이 친구 생일이야', source: 'text', now: NOW });
    expect(r.kind).toBe('anniversary');
    expect(r.fields.find((f) => f.key === 'date')?.value).toBe('2027-01-15');
  });
  it('쇼핑 링크', () => expect(classify('무선 이어폰', 'https://www.coupang.com/vp/products/1').kind).toBe('shopping'));
  it('메일 분류', () => {
    expect(classifyMail('[배송 시작] 주문하신 상품이 출발했습니다', '운송장 번호')).toBe('delivery');
    expect(classifyMail('결제 영수증', '결제 금액 13,900원')).toMatch(/receipt|payment/);
  });
});

describe('가격 파싱', () => {
  const jsonld = `<script type="application/ld+json">{"@type":"Product","name":"이어폰","offers":{"@type":"Offer","price":"89000","priceCurrency":"KRW","availability":"https://schema.org/InStock"}}</script>`;
  it('JSON-LD Offer', () => expect(parsePrice(jsonld)).toMatchObject({ priceMinor: 89000, currency: 'KRW', inStock: true, method: 'jsonld' }));
  it('meta 태그', () => expect(parsePrice('<meta property="product:price:amount" content="12.50"><meta property="product:price:currency" content="USD">')).toMatchObject({ priceMinor: 1250, currency: 'USD', method: 'meta' }));
  it('가격이 없으면 추측하지 않는다', () => expect(parsePrice('<p>지금 39,000원!</p>')).toBeNull());
  it('robots.txt', () => {
    expect(robotsAllows('User-agent: *\nDisallow: /cart', '/item/1')).toBe(true);
    expect(robotsAllows('User-agent: *\nDisallow: /', '/item/1')).toBe(false);
  });
  it('목표 가격 도달과 5% 변동만 알린다', () => {
    const prev = { id: 'pw1', last_price_minor: 110000, last_ship_minor: 0, last_in_stock: 1, target_minor: 100000 };
    const hit = evaluatePrice(prev, { priceMinor: 99000, currency: 'KRW', shipMinor: 0, inStock: true, method: 'jsonld', name: null }, '이어폰', '2026-12-15');
    expect(hit.alerts.some((a) => a.fingerprint.startsWith('price:pw1:target:'))).toBe(true);
    const tiny = evaluatePrice({ ...prev, target_minor: null }, { priceMinor: 109000, currency: 'KRW', shipMinor: 0, inStock: true, method: 'jsonld', name: null }, '이어폰', '2026-12-15');
    expect(tiny.alerts).toHaveLength(0);
  });
});

describe('.eml', () => {
  it('인코딩된 제목·base64 본문·보낸 도메인', () => {
    const subj = `=?UTF-8?B?${btoa(String.fromCharCode(...new TextEncoder().encode('예약 확정 안내')))}?=`;
    const body = btoa(String.fromCharCode(...new TextEncoder().encode('12월 20일 19:00 예약이 확정되었습니다.')));
    const raw = `From: Shop <no-reply@shop.example.com>\r\nSubject: ${subj}\r\nDate: Mon, 14 Dec 2026 10:00:00 +0900\r\nMessage-ID: <abc@x>\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${body}\r\n`;
    const m = parseEml(raw);
    expect(m.subject).toBe('예약 확정 안내');
    expect(m.fromDomain).toBe('shop.example.com');
    expect(m.text).toContain('예약이 확정');
    expect(m.messageId).toBe('abc@x');
  });
  it('multipart 에서 text/plain 을 고르고 첨부는 건너뛴다', () => {
    const bytes = (s: string) => String.fromCharCode(...new TextEncoder().encode(s));
    const raw = 'Subject: t\r\nContent-Type: multipart/mixed; boundary="b1"\r\n\r\n--b1\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n' + bytes('본문') + '\r\n--b1\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment\r\n\r\nxxx\r\n--b1--\r\n';
    expect(parseEml(raw).text.trim()).toBe('본문');
  });
  it('ISO-2022-KR 은 읽지 못한다고 알린다', () => {
    const m = parseEml('Subject: t\r\nContent-Type: text/plain; charset=iso-2022-kr\r\n\r\nabc\r\n');
    expect(m.unsupportedCharset).toBe('iso-2022-kr');
    expect(m.text).toBe('');
  });
  it('Q 인코딩 단어', () => expect(decodeWords('=?utf-8?Q?a_b?=')).toBe('a b'));
});

describe('알림 시점', () => {
  it('기본 시점(결제 1일 전, 생일 7·1일 전)에만 후보가 된다', () => {
    const life = [{ id: 'l1', kind: 'subscription', name: '스트리밍', nextDueDate: '2026-12-16', nextDueLabel: 'payment', alertOffsets: null, amountMinor: 13900, currency: 'KRW' }];
    const dates = [
      { id: 'd1', kind: 'birthday', label: '생일', personName: '친구', nextDate: '2026-12-22', alertOffsets: null },
      { id: 'd2', kind: 'birthday', label: '생일', personName: '동생', nextDate: '2026-12-20', alertOffsets: null },
    ];
    const c = dueCandidates('2026-12-15', life, dates);
    expect(c.map((x) => x.fingerprint)).toEqual(['life:l1:payment:2026-12-16:1', 'date:d1:2026-12-22:7']);
  });
});

describe('조사', () => {
  it('받침에 따라 은/는', () => {
    expect(topicJosa('카드 번호')).toBe('는');
    expect(topicJosa('주민등록번호·계좌')).toBe('는');
    expect(topicJosa('여권 번호·면허증')).toBe('은');
    expect(topicJosa('OTP')).toBe('은(는)');
  });
});

describe('변환 도우미', () => {
  it('시각 문구는 timeparse 형식', () => expect(whenPhrase('2026-12-20', '19:30')).toBe('12월 20일 19시 30분'));
  it('필드 → 장부 payload(날짜 키 유지)', () => {
    const p = payloadFromFields(
      [
        { key: 'title', value: '스트리밍', confidence: 'verified', source: 'user', evidence: null },
        { key: 'renewalDate', value: '2027-01-05', confidence: 'verified', source: 'email', evidence: '갱신' },
        { key: 'amount', value: 13900, confidence: 'verified', source: 'email', evidence: null },
        { key: 'cycle', value: 'monthly', confidence: 'verified', source: 'email', evidence: null },
      ],
      'x',
    );
    expect(p).toMatchObject({ name: '스트리밍', amountMinor: 13900, cycle: 'monthly', dates: { renewalDate: '2027-01-05' } });
  });
});
