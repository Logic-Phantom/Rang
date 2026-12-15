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
