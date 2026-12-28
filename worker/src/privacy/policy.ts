// R41-03 개인정보: 데이터 분류 × 목적지 허용 정책을 한곳에서 검사한다.
// - 결정: allow(그대로) | mask(민감 번호를 가리고 보냄) | deny(보내지 않음)
// - Gemini 는 일반 상식만. 생활 자료·기억·금액·식별 번호는 외부 AI·PC 러너·웹 링크로 자동 전달하지 않는다.
// - 로그·오류·분석·URL·서비스 워커 캐시에는 마스킹 전 원문을 남기지 않는다(redact + 이 정책).
import { scrubSensitive } from '../life/sensitive';
import { redact } from '../security/redact';

export type DataClass = 'general' | 'conversation' | 'memory' | 'life' | 'financial' | 'identifier' | 'credential';
export type Destination = 'gemini' | 'workers_ai' | 'pc_runner' | 'pc_runner_approved' | 'claude_routine' | 'web_link' | 'url_query' | 'log' | 'analytics' | 'kakao' | 'sw_cache' | 'backup';
export type Decision = 'allow' | 'mask' | 'deny';

/** 정책표(여기만 고친다). 없는 칸은 deny */
export const POLICY: Record<Destination, Partial<Record<DataClass, Decision>>> = {
  // 일반 상식 질문만. 개인 맥락이 섞이면 보내지 않는다
  gemini: { general: 'allow' },
  // 대화 계획용(Cloudflare 안). 금액·생활 값은 vault 자리표시자로 가린 뒤에만, 식별 번호·비밀은 가리고
  workers_ai: { general: 'allow', conversation: 'allow', memory: 'mask', life: 'mask', financial: 'mask', identifier: 'mask' },
  // 사용자 PC 의 Claude(웹 조사). 사용자가 방금 한 질문은 "내가·우리" 같은 말이 있어도 보낸다(D-76).
  // 기억·생활·금액·식별 번호는 그대로 막는다
  pc_runner: { general: 'allow', conversation: 'allow' },
  // 사용자가 승인 카드로 직접 맡긴 요청: 자기 말(개인 맥락·생활 낱말)은 보내되, 식별 번호는 가리고 비밀은 금지.
  // 저장된 생활 기록·기억 원문은 이 경로로 붙이지 않는다(요청 문장만)
  pc_runner_approved: { general: 'allow', conversation: 'allow', life: 'allow', financial: 'allow', identifier: 'mask' },
  // Claude 클라우드(루틴): 내 PC 밖에서 돌고 대화 기록이 claude.ai 에 남는다. PC 러너의 자동 질문과 같다(D-76).
  // 승인 카드를 거쳤어도 기억·생활·금액·식별 번호는 보내지 않는다
  claude_routine: { general: 'allow', conversation: 'allow' },
  // 웹 링크(조사·가격 페이지 열기): 공개 주소만
  web_link: { general: 'allow' },
  // URL 쿼리 문자열: 공개 낱말만
  url_query: { general: 'allow' },
  log: { general: 'allow', conversation: 'mask', memory: 'mask', life: 'mask', financial: 'mask', identifier: 'mask', credential: 'mask' },
  analytics: { general: 'allow' },
  // 카카오 나에게 보내기: 요약만(생활 상세는 설정으로 켤 때만 — life/kakaoDetail 이 판단)
  kakao: { general: 'allow', conversation: 'mask', life: 'mask', financial: 'mask' },
  // 서비스 워커 캐시: API 응답은 어떤 것도 넣지 않는다(정적 껍데기만)
  sw_cache: {},
  // 암호화 백업: 비밀(인증 정보)만 빼고
  backup: { general: 'allow', conversation: 'allow', memory: 'allow', life: 'allow', financial: 'allow', identifier: 'mask' },
};

const LIFE_WORDS = /(구독|보험|계약|반품|보증|영수증|주문|배송|택배|결제|청구|카드값|월세|관리비|생일|기념일|병원|진료|처방|약\s*먹|주소|집\s*주소|연락처|전화번호|이메일)/;
/** "USD 20.00", "$20", "3만 5천원", "5억"까지 금액으로 본다. "45억 년", "3천만 명"처럼 돈이 아닌 큰 수는 뺀다 */
const MONEY = /(?:[₩$€¥]|\b(?:USD|KRW|EUR|JPY))\s*\d|\d[\d,.]*\s*(?:(?:조|억|만|천|백)\s*(?:\d[\d,.]*\s*)?)*(?:원|달러|엔(?![진트드터딩])|유로(?!파|\s*(?:\d|축구|컵|대회))|USD|KRW|EUR|JPY|\$)|\d[\d,.]*\s*(?:억|천만|백만)(?!\s*(?:년|명|개|광년|마리|살|번|배|km|㎞|킬로|톤|화소|대|회|건|분의))/i;
/** "내"는 낱말 첫머리일 때만("안내·시내", "내일·내용"은 개인 이야기가 아니다). 가족을 가리키는 말도 개인 이야기로 본다 */
const PERSONAL = /((?<![가-힣])내(?!일|년|용|부|과|비|외|려|리|륙|수|구|장|전)|나의|우리\s*(집|엄마|아빠|가족)|(?<![가-힣])제\s|저의|나한테|기억|저번에|지난번|아내|남편|와이프|엄마|아빠|부모님|여자친구|남자친구|여친|남친)/;

/** 전화번호·이메일. 식별 번호로 분류해 외부 AI·클라우드·URL 로 자동 전달하지 않는다 */
export const CONTACT = /(?<!\d)(?:\+?82[- ]?|0)\d{1,2}[- .]?\d{3,4}[- .]?\d{4}(?!\d)|[\w.+-]+@[\w-]+\.[\w.]+/;

/** 글의 데이터 분류(가장 민감한 것들). 규칙만, AI 없음 */
export function classifyText(text: string, declared: DataClass[] = []): DataClass[] {
  const out = new Set<DataClass>(declared);
  const s = scrubSensitive(text);
  if (s.found.some((f) => /인증번호|비밀번호|토큰/.test(f))) out.add('credential');
  if (s.found.some((f) => !/인증번호|비밀번호|토큰/.test(f))) out.add('identifier');
  if (CONTACT.test(text)) out.add('identifier');
  if (MONEY.test(text)) out.add('financial');
  if (LIFE_WORDS.test(text)) out.add('life');
  if (PERSONAL.test(text)) out.add('conversation');
  if (!out.size) out.add('general');
  return [...out];
}

export interface EgressResult {
  allowed: boolean;
  /** 보내도 되는 글(mask 면 가린 글) */
  text: string;
  decision: Decision;
  classes: DataClass[];
  /** 막은 이유(사용자에게 보일 수 있는 짧은 문장) */
  reason: string | null;
}

const DEST_LABEL: Record<Destination, string> = { gemini: '외부 AI(Gemini)', workers_ai: 'Workers AI', pc_runner: 'PC 러너', pc_runner_approved: 'PC 러너', claude_routine: 'Claude 클라우드', web_link: '웹 링크', url_query: 'URL', log: '로그', analytics: '분석', kakao: '카카오', sw_cache: '기기 캐시', backup: '백업' };
const CLASS_LABEL: Record<DataClass, string> = { general: '일반', conversation: '개인 대화', memory: '기억', life: '생활 정보', financial: '금액', identifier: '식별 번호', credential: '비밀번호·인증번호' };

/** 목적지로 보내기 전 검사. 분류 중 가장 엄격한 결정을 따른다 */
export function egress(dest: Destination, text: string, declared: DataClass[] = []): EgressResult {
  const classes = classifyText(text, declared);
  const rank: Record<Decision, number> = { allow: 0, mask: 1, deny: 2 };
  let decision: Decision = 'allow';
  let worst: DataClass | null = null;
  for (const c of classes) {
    const d = POLICY[dest][c] ?? 'deny';
    if (rank[d] > rank[decision]) {
      decision = d;
      worst = c;
    }
  }
  if (decision === 'deny') return { allowed: false, text: '', decision, classes, reason: `${CLASS_LABEL[worst!]}가 있어 ${DEST_LABEL[dest]}(으)로 보내지 않았어요.` };
  if (decision === 'mask') return { allowed: true, text: redact(scrubSensitive(text).text, 100_000), decision, classes, reason: null };
  return { allowed: true, text, decision, classes, reason: null };
}

/** 로그·오류 메시지용: 비밀 토큰 + 민감 번호를 모두 가린다 */
export function logSafe(input: string | null | undefined, max = 300): string {
  if (!input) return '';
  return redact(scrubSensitive(String(input)).text, max);
}
