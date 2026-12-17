// 민감 번호 필터(랭 4.0 §2-4). AI 에 보내기 전과 저장하기 전 두 번 거른다.
// 걸린 값은 지우고 "무엇이 있었는지"만 남긴다. 날짜·금액·업체 대표번호는 남긴다.
// 정규식만 쓴다(무료·빠름). 완벽하지 않으므로 의심스러우면 지우는 쪽으로 기운다.

export interface Scrubbed {
  text: string;
  /** 발견한 종류(한국어 라벨, 중복 없음) */
  found: string[];
}

/** 카드 번호 검사(Luhn) */
export function luhn(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (n < 0 || n > 9) return false;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return digits.length >= 13 && sum % 10 === 0;
}

const RULES: { label: string; re: RegExp; test?: (m: string) => boolean }[] = [
  // 주민등록번호·외국인등록번호: 6자리-7자리(뒤 첫 자리 1~8)
  { label: '주민등록번호', re: /(?<!\d)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\s?[-–]\s?[1-8]\d{6}(?!\d)/g },
  // 카드 번호: 13~19자리(공백·하이픈 허용) + Luhn
  { label: '카드 번호', re: /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g, test: (m) => luhn(m.replace(/\D/g, '')) },
  // 여권번호(한국: 영문 1~2자 + 숫자 7~8자리), 문맥 단어가 있을 때
  { label: '여권번호', re: /(여권\s*(번호|No\.?)?\s*[:：]?\s*)[A-Z]{1,2}\d{7,8}/gi },
  // 운전면허번호: 2-2-6-2
  { label: '운전면허번호', re: /(?<!\d)\d{2}[- ]\d{2}[- ]\d{6}[- ]\d{2}(?!\d)/g },
  // 비밀번호·인증번호·OTP 문맥의 값
  { label: '인증번호·비밀번호', re: /((비밀\s*번호|비번|패스워드|password|인증\s*번호|인증\s*코드|OTP|보안\s*코드|CVC|CVV)\s*(는|은|:|：|=)?\s*)[A-Za-z0-9!@#$%^&*]{3,}/gi },
  // 계좌번호 문맥: "계좌" 근처의 하이픈 숫자열
  { label: '계좌번호', re: /((계좌|입금\s*계좌|account)\s*(번호)?\s*[:：]?\s*(\S{1,6}\s*)?)\d{2,6}[- ]\d{2,6}[- ]\d{2,8}(?:[- ]\d{1,6})?/gi },
  // 하이픈 없는 긴 숫자(10~16자리)는 계좌·증권번호 가능성이 높다(전화번호·날짜 형식은 아래에서 제외)
  { label: '긴 번호(계좌·증권 등)', re: /(?<![\d-])\d{10,16}(?![\d-])/g, test: (m) => !/^(01[016789]|02|0[3-6]\d|070|080|15|16|18)\d{7,9}$/.test(m) && !/^(19|20)\d{6}$/.test(m.slice(0, 8)) },
  // 증권·보험 증권번호 문맥
  { label: '증권번호', re: /((증권|계약|보험)\s*번호\s*[:：]?\s*)[A-Z0-9-]{6,}/gi },
  // 차량번호 전체(12가3456, 123가4567, 서울12가3456)
  { label: '차량번호', re: /(?<![가-힣\d])(?:[가-힣]{2}\s?)?\d{2,3}\s?[가-힣]\s?\d{4}(?!\d)/g },
  // 토큰·키 모양
  { label: '토큰·키', re: /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g },
];

/** 민감 번호를 지운다. 문맥 단어(예: "인증번호:")는 남기고 값만 [저장 안 함]으로 바꾼다 */
export function scrubSensitive(input: string): Scrubbed {
  let text = input;
  const found = new Set<string>();
  for (const r of RULES) {
    text = text.replace(r.re, (m: string, ctx?: string) => {
      if (r.test && !r.test(m)) return m;
      found.add(r.label);
      const keep = typeof ctx === 'string' && m.startsWith(ctx) ? ctx : '';
      return `${keep}[${r.label} 저장 안 함]`;
    });
  }
  return { text, found: [...found] };
}

/** 예약·주문·운송장 번호는 끝 4자리만 남긴 참조값으로 */
export function maskReference(ref: string | null | undefined): string | null {
  if (!ref) return null;
  const t = ref.replace(/\s+/g, '');
  if (t.length <= 4) return `…${t}`;
  return `…${t.slice(-4)}`;
}

/** 저장 직전 마지막 검사: 민감 번호가 남아 있으면 지운 값을 돌려준다 */
export function safeForStorage(s: string | null | undefined, max = 500): string | null {
  if (s == null) return null;
  return scrubSensitive(String(s)).text.slice(0, max);
}
