// Gemini 무료 등급: 개인 데이터가 없는 일반 질문만. 무료 등급 입력은 Google 제품 개선에 쓰일 수 있어
// 민감·개인 데이터(자리표시자 포함)를 절대 넣지 않는다. 모델 별칭·대체 순서는 JARVIS와 같다.
import { egress } from '../../privacy/policy';
import type { AppDeps, Env } from '../../env';

const URL_T = 'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent';

/** 일반 질문 판정: 내 데이터·사람·번호·기억을 가리키는 말이 없어야 한다. 애매하면 false(보내지 않음). */
export function isGeneralQuestion(text: string): boolean {
  if (/\{\{v:/.test(text)) return false;
  if (/\d{4,}/.test(text)) return false;
  if (/(^|\s)(내|나의|나한테|내가|우리|저의|제가|제)\s/.test(text)) return false;
  if (/(고정비|카드|계좌|주식|평단|보유|수익|손익|기억|일정|알림|약속|엄마|아빠|친구|여친|남친|회사|월급|연봉|주소|집|병원|건강|진료|비밀번호|HQ|브리핑|청약)/i.test(text)) return false;
  // 랭이 가진 데이터·도구로 답하는 주제(자동화·루틴·작업·변화·시장·내 사이트와 저장소)는 일반 지식이 아니다
  if (/(자동화|워크플로|workflow|루틴|작업함|승인\s*(대기|카드)|변화\s*(감지|기록)|반도체\s*지수|SOX|포트폴리오|블로그|깃허브|github|저장소|레포|repo)/i.test(text)) return false;
  return text.length >= 4;
}

export async function geminiAnswer(env: Env, deps: AppDeps, question: string, style: string): Promise<{ text: string; model: string } | null> {
  if (!env.GEMINI_API_KEY || !isGeneralQuestion(question)) return null;
  // 랭 4.1 개인정보 정책: Gemini 에는 일반 상식만(개인 대화·생활·금액·식별 번호가 섞이면 보내지 않음)
  if (!egress('gemini', question).allowed) return null;
  const models = [env.GEMINI_MODEL ?? 'gemini-flash-lite-latest', env.GEMINI_FALLBACK_MODEL ?? 'gemini-flash-latest'];
  const body = {
    systemInstruction: { parts: [{ text: `너는 한국어 비서 "랭"이다. ${style} 3문장 이내로 답한다. 모르면 모른다고 한다. 확실하지 않은 숫자는 쓰지 않는다.` }] },
    contents: [{ role: 'user', parts: [{ text: question }] }],
    generationConfig: { temperature: 0.3, maxOutputTokens: 400 },
  };
  for (const model of models) {
    try {
      const res = await deps.fetch(URL_T.replace('{model}', model), { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY }, body: JSON.stringify(body) });
      if (!res.ok) continue;
      const j = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
      const text = j.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
      if (text.trim()) return { text: text.trim(), model };
    } catch {
      /* 대체 모델 */
    }
  }
  return null;
}
