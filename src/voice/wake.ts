import { opensKnown } from '@shared/openApp';
import { approvalTarget } from '@shared/voice';
// 호출어 "랭" 판정. 순수 함수라 브라우저 없이 테스트한다(tests/unit/wake.test.ts).
// 기준(docs/DECISIONS.md D-06):
//  1) 문장 맨 앞에 올 때만 인정한다("오늘 랭 불러" ✕).
//  2) 바로 뒤가 글자로 이어지면 다른 낱말로 본다("랭킹", "랭크", "랭스" ✕).
//     단 부르는 말끝 "아/야"와 쉼표·공백·문장 끝은 허용한다("랭아", "랭, ", "랭 ").
//  3) 음성 인식이 영문으로 받아 적는 경우("Rang", "Lang")도 같은 규칙으로 본다.
//  4) "랭"은 흔한 낱말이 아니라 "렝·냉·랑·랜"으로 잘못 적히기 쉽다. "렝"은 그대로, 나머지는 부르는 말끝 "아/야"가 붙을 때만 받는다
//     ("냉 커피", "랜 선" ✕).
//  5) "야 랭", "헤이 랭"처럼 앞에 붙여 부르는 말과 "랭이야·랭님"도 받는다(D-95).
//  6) 그 밖에 비슷한 소리("냉 유튜브 열어줘")나 앞에 다른 말이 섞인 것은, 뒤가 아는 것을 여는 말일 때만 받는다(D-95).
const WAKE = /^\s*(?:(?:야|헤이|하이|저기|어이|안녕|오케이|hey|hi|ok|okay)[\s,]+)?(?:[랭렝](?:\s?[아야]|이야|님|씨)?|[냉랑랜](?:아|야)|rang|lang)(?=$|[\s,.!?~…·])[\s,.!?~…·]*/i;

export interface WakeMatch {
  matched: boolean;
  /** 호출어 뒤에 이어진 명령(없으면 빈 문자열) */
  command: string;
}

const LIKE = /(?:^|\s)(?:[랭렝](?:아|야|한|하)?[\s,.!?~…·]*|(?:[냉넹랑랜렌램앵행뱅맹링](?:아|야)?|r[ae]ng|l[ae]ng)[\s,.!?~…·]+)(?=\S)/gi;

export function matchWake(transcript: string): WakeMatch {
  const m = WAKE.exec(transcript);
  if (!m) {
    for (const l of transcript.matchAll(LIKE)) {
      const command = transcript.slice(l.index + l[0].length).trim();
      if (opensKnown(command)) return { matched: true, command };
    }
    return { matched: false, command: '' };
  }
  return { matched: true, command: transcript.slice(m[0].length).trim() };
}

/** "랭"만 불렀는데 비슷한 한 글자로 적힌 것. 말이 끝날 때까지 이것뿐이면 부른 것으로 본다(맥용 랭) */
export const maybeWake = (t: string) => /^\s*(?:[냉넹랑랜렌앵])[\s.,!?~…]*$/.test(t);
/** 그렇게 깬 뒤 이어진 말에서 앞 글자를 뗀다 */
export const dropMaybe = (t: string) => t.replace(/^\s*[냉넹랑랜렌앵](?:$|[\s.,!?~…]+)/, '').trim();

/** 인식 후보 여러 개 중 하나라도 호출이면 인정한다(앞 후보 우선) */
export function matchWakeAny(transcripts: string[]): WakeMatch {
  for (const t of transcripts) {
    const m = matchWake(t.trim());
    if (m.matched) return m;
  }
  return { matched: false, command: '' };
}

/** 받아쓰기 조각 합치기. 안드로이드 크롬은 뒤 조각에 앞 내용을 통째로 다시 담아 보내므로 그때는 이어 붙이지 않고 바꾼다 */
export function joinResults(parts: string[]): string {
  let out = '';
  for (const p of parts) {
    const prev = out.trim();
    out = prev && p.trim().startsWith(prev) ? p : out + p;
  }
  return out;
}

// ---------------- 음성 대화 ----------------
/** "랭, 대화하자" → 음성 대화 시작 */
export const isTalkStart = (t: string) => /^\s*(?:음성\s*)?(?:대화|얘기|이야기)\s*(?:좀\s*)?(?:하자|할래|시작|모드|모드\s*(?:켜|시작)(?:\s*줘)?|시작해(?:\s*줘)?)[\s.!~?]*$/.test(t);
/** "대화 끝", "이제 그만하자" → 음성 대화 끝. "일정 취소해 줘" 같은 부탁은 아니다 */
export const isTalkEnd = (t: string) =>
  /^\s*(?:랭(?:아|야)?[\s,]*)?(?:이제\s*|그럼\s*)?(?:(?:음성\s*)?(?:대화|얘기|이야기)\s*(?:모드\s*)?(?:는\s*|를\s*)?(?:여기까지|끝|끝내|끝내자|끝낼게|종료|종료해|그만|그만해|그만하자|그만할게|꺼)(?:\s*줘)?|그만하자|그만할게|끝내자|여기까지)(?:요)?[\s.!~]*$/.test(t);
const STOP = /(?:^|\s)(잠깐만?|잠깐만요|그만해?|멈춰|스톱|스탑|조용히?\s*해?)(?=$|[\s,.!?~])/g;
/** 답하는 중에 멈추라는 말이 들렸나. 랭이 지금 읽는 글에 있는 낱말은 스피커 소리일 수 있어 세지 않는다 */
export function heardStop(transcript: string, speaking: string): boolean {
  const spoken = speaking.replace(/\s/g, '');
  return [...transcript.matchAll(STOP)].some((m) => !spoken.includes(m[1]!.replace(/\s/g, '')));
}
/** 조용한 녹음을 받아 적을 때 서버 인식이 지어내는 말(자막에서 배운 문구) */
export const isNoiseText = (t: string) => !/[가-힣a-z0-9]/i.test(t) || /시청해\s*주셔서|구독과?\s*좋아요|한글\s*자막|자막\s*(?:제공|by)|MBC\s*뉴스|다음\s*(?:영상|시간)에서?\s*(?:만나|봬|뵙)/i.test(t);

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
