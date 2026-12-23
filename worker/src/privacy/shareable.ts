// 여러 원천을 한곳에 모아 보여 줄 때 쓰는 공통 필터(MCP D-63, 인박스 D-67).
// 식별 번호·비밀·연락처를 가리고 금액을 뺀다. 청약 줄의 혜택 이름은 건수 모양만 내보낸다.
import { CONTACT, logSafe } from './policy';

/** privacy/policy 의 금액 규칙보다 넓다: "5억", "3천만", "USD 20.00" 처럼 원 없이 쓴 금액도 뺀다 */
const AMOUNT = /(?:[₩$€¥]|\b(?:USD|KRW|EUR|JPY))\s*\d[\d,.]*|\d[\d,.]*\s*(?:(?:조|억|만|천|백)\s*(?:\d[\d,.]*\s*)?)*(?:원|달러|엔|유로|USD|KRW|EUR|JPY|\$)|\d[\d,.]*\s*(?:조|억|천만|백만)(?:\s*\d[\d,.]*\s*(?:천만|백만|만|천))*/gi;
export const hasAmount = (s: string) => s.search(AMOUNT) >= 0;
const CONTACTS = new RegExp(CONTACT, 'g');
export const clean = (s: string, max = 300) => logSafe(s, max).replace(CONTACTS, '[연락처 제외]').replace(AMOUNT, '[금액 제외]');

/** 청약 요약의 혜택 줄은 이 모양(건수만)일 때만 내보낸다. 혜택 이름·조건은 보내는 쪽이 바뀌어도 여기서 막는다 */
const BENEFIT_COUNT = /^정부 혜택 살펴볼 것 \d+건\(자격 확인 필요\)$/;
const BENEFIT_WORD = /혜택|지원금|보조금|수당|급여|바우처|복지|임신|임산부|산모|출산|난임|장애|질병|질환|환자|의료비|소득|수급|차상위|기초생활|한부모|다문화|보훈|유공자/;
export const benefitLineOk = (l: string) => BENEFIT_COUNT.test(l.trim()) || !BENEFIT_WORD.test(l);
