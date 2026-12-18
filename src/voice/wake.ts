import { approvalTarget } from '@shared/voice';
// 호출어 "랭" 판정. 순수 함수라 브라우저 없이 테스트한다(tests/unit/wake.test.ts).
// 기준(docs/DECISIONS.md D-06):
//  1) 문장 맨 앞에 올 때만 인정한다("오늘 랭 불러" ✕).
//  2) 바로 뒤가 글자로 이어지면 다른 낱말로 본다("랭킹", "랭크", "랭스" ✕).
//     단 부르는 말끝 "아/야"와 쉼표·공백·문장 끝은 허용한다("랭아", "랭, ", "랭 ").
//  3) 음성 인식이 영문으로 받아 적는 경우("Rang", "Lang")도 같은 규칙으로 본다.
const WAKE = /^\s*(?:랭(?:아|야)?|rang|lang)(?=$|[\s,.!?~…·])[\s,.!?~…·]*/i;

export interface WakeMatch {
  matched: boolean;
  /** 호출어 뒤에 이어진 명령(없으면 빈 문자열) */
  command: string;
}

export function matchWake(transcript: string): WakeMatch {
  const m = WAKE.exec(transcript);
  if (!m) return { matched: false, command: '' };
  return { matched: true, command: transcript.slice(m[0].length).trim() };
}

// ---------------- 음성 승인 ----------------
// 오인식으로 실행되면 안 되므로 "승인"이라는 낱말을 분명히 말할 때만 인정한다.
// "응", "네", "좋아" 처럼 짧고 흔한 대답은 받지 않는다(텔레비전·대화 소리로도 나온다).
const APPROVE = /^\s*(?:랭(?:아|야)?[\s,]*)?승인(?:해|해요|해\s*줘|할게|할게요|합니다|이요|이야)?[\s.!~]*$/;
const REJECT = /^\s*(?:랭(?:아|야)?[\s,]*)?(?:거절|취소)(?:해|해요|해\s*줘|할게|할게요|합니다|이요|이야)?[\s.!~]*$|^\s*(?:하지\s*마|안\s*해)(?:요)?[\s.!~]*$/;

export type VoiceDecision = 'approve' | 'reject' | null;

export function matchDecision(transcript: string): VoiceDecision {
  // 랭 4.1: "승인하지 마"·"승인 취소" 는 거절로 본다(승인으로 읽히면 안 된다)
  if (/승인\s*(하지|말|안|취소)/.test(transcript)) return 'reject';
  if (APPROVE.test(transcript)) return 'approve';
  if (REJECT.test(transcript)) return 'reject';
  // "<대상> 승인" (A2 는 이렇게 말해야 한다. 대상이 맞는지는 voiceApprovalCheck 가 본다)
  if (approvalTarget(transcript)) return 'approve';
  return null;
}
