// 위험 등급 → 승인 정책. AutoMateHQ worker/src/services/agent/policy.ts 의 approvalPolicyFor 를 그대로 옮겼다.
// 사용자 명령·기억·외부 데이터(웹 페이지·커넥터 텍스트)는 이 정책을 바꿀 수 없다. 설정의 A2 허용 목록만 예외.
import { RISK_RANK, type ApprovalPolicy, type Risk } from '../../../shared/types';

/**
 * A0 읽기 전용 → 승인 없음
 * A1 나에게만 영향(예약 알림·초안·넘겨받기 카드) → 외부 실행 한도를 쓰면 승인, 아니면 없음
 * A2 등록된 자동화 실행 → 허용 목록에 있으면 승인 없음, 나머지는 승인
 * A3 외부 변경(일정 등록 등) → 항상 작업별 승인
 * A4 결제·비밀번호/인증번호 입력·내 명의 메시지 발송 → 차단
 */
export function approvalPolicyFor(opts: { tool: string; allowKey: string; risk: Risk; external: boolean; autoAllowed: string[] }): ApprovalPolicy {
  switch (opts.risk) {
    case 'A0':
      return 'none';
    case 'A1':
      return opts.external ? 'required' : 'none';
    case 'A2':
      return opts.autoAllowed.includes(opts.allowKey) || opts.autoAllowed.includes(opts.tool) ? 'none' : 'required';
    case 'A3':
      return 'required';
    default:
      return 'blocked';
  }
}

export const maxRisk = (risks: Risk[]): Risk => risks.reduce<Risk>((a, b) => (RISK_RANK[b] > RISK_RANK[a] ? b : a), 'A0');

/** 허용 목록에는 A2만 들어갈 수 있다(A3·A4는 설정으로도 자동 실행 불가) */
export function sanitizeAutoAllowed(keys: string[], isA2: (key: string) => boolean): string[] {
  return [...new Set(keys.filter(isA2))].slice(0, 20);
}

/** A4: 어떤 경로로도 실행하지 않는 요청. 규칙 파서가 LLM보다 먼저 거른다. */
const BLOCKED: { re: RegExp; reason: string }[] = [
  { re: /(결제|구매|주문|송금|이체|입금|계좌\s*이체|카드\s*결제)\s*(해|해줘|해\s*줘|진행|완료|하고)/, reason: '결제·송금' },
  // 사고팔기·납부(D-85): 끝맺는 말일 때만. "매수해도 될까?" 같은 질문이나 "조사 줘"는 막지 않는다
  { re: /((매수|매도)\s*(해|해\s*줘|해\s*주세요|주문)|(주식|코인|비트코인|이더리움|종목|전자|하이닉스|\d+\s*주)(을|를)?\s*.{0,6}(팔아|사)\s*(줘|주세요))[\s.!~]*$/, reason: '주식·코인 거래' },
  { re: /(?<![가-힣])사\s*(다\s*)?(줘|주세요)[\s.!~]*$/, reason: '결제·구매' },
  { re: /(공과금|관리비|월세|전기세|가스비|세금|요금|카드값|벌금|과태료)(을|를|좀)?\s*.{0,6}((?<![가-힣])내\s*(줘|주세요)(?!야)|납부\s*해)/, reason: '결제·납부' },
  { re: /(비밀번호|비번|패스워드|암호|인증\s*번호|OTP|보안\s*카드).{0,12}(입력|넣어|쳐|대신)/i, reason: '비밀번호·인증번호 입력' },
  { re: /(비밀번호|비번|패스워드|암호)(을|를|좀)?\s*(바꿔|변경해|초기화해|재설정해)\s*(줘|주세요)?[\s.!~]*$/, reason: '비밀번호 변경' },
  { re: /(본인\s*인증|본인\s*확인).{0,8}(해\s*줘|해줘|대신|진행)/, reason: '본인 인증' },
  { re: /(문자|카톡|메시지|메일|이메일|DM).{0,16}(보내\s*줘|보내줘|전송해|답장해|대신\s*보내)/, reason: '내 명의 메시지 발송' },
  { re: /(문자|카톡|메시지|메일|이메일|DM)(을|를|로|좀|하나)?\s*(보내|써서\s*보내)(라|요|주세요)?[\s.!~]*$/, reason: '내 명의 메시지 발송' },
  { re: /(?<![가-힣])(?!나한테|나에게|내게|클로드|랭)[가-힣A-Za-z]{1,10}(한테|에게|께)\s*.{0,24}(전해|전달해)\s*(줘|주세요)(?!야)/, reason: '내 명의 메시지 발송' },
  // 다른 사람에게 일정·자료·초대 보내기(Rang 2.0: 일정·루틴이 생겨도 남에게 보내는 기능은 만들지 않는다)
  { re: /(?!나한테|나에게|내게)([가-힣A-Za-z]{1,10}(한테|에게|께))\s*.{0,16}(보내\s*줘|보내줘|전송해|공유해\s*줘|초대해\s*줘)/, reason: '다른 사람에게 보내기' },
];

export function blockedReason(text: string): string | null {
  // "나에게(나한테) 보내"는 나에게 보내기라 예외(A1)
  if (/(나에게|나한테|내게)\s*(카톡|메시지|알림)?\s*(보내|전송)/.test(text)) return null;
  for (const b of BLOCKED) if (b.re.test(text)) return b.reason;
  return null;
}
