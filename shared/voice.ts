// R41-03 음성 승인 규칙(화면·서버가 같은 판단을 쓴다)
// - A1: 카드를 만든 지 2분 안, "승인" 또는 "<대상> 승인"
// - A2: 2분 안 + 대상 이름을 분명히 함께 말할 때만("칩플리 승인"), 대기 카드가 하나일 때만
// - A3·A4: 음성으로 승인하지 않는다(음성은 카드만 만든다 → 화면에서 승인)
// - "승인하지 마"·"승인 취소" 같은 부정, TTS 가 읽은 말이 다시 들린 것(에코), 대기 카드 여러 개, 만료 카드, 다른 세션 카드 → 거부
export const VOICE_WINDOW_MS = 120_000;
export const ECHO_GUARD_MS = 3_000;

export type VoiceRefusal = 'risk' | 'expired' | 'negated' | 'multiple' | 'target' | 'session' | 'echo';

export const VOICE_REFUSAL_TEXT: Record<VoiceRefusal, string> = {
  risk: '이 작업은 음성으로 승인하지 않아요. 화면에서 승인해 주세요.',
  expired: '승인 카드가 2분이 지나 음성으로는 승인할 수 없어요. 화면에서 확인해 주세요.',
  negated: '"하지 마"로 들려서 승인하지 않았어요.',
  multiple: '승인 대기 카드가 여러 개라 음성으로는 고를 수 없어요. 화면에서 승인해 주세요.',
  target: '어떤 작업인지 함께 말해 주세요(예: "칩플리 승인"). 아니면 화면에서 승인해 주세요.',
  session: '다른 기기에서 만든 카드는 음성으로 승인할 수 없어요.',
  echo: '랭이 읽은 말이 다시 들린 것 같아 무시했어요.',
};

const NEGATION = /(하지\s*마|하지\s*말|말아|안\s*돼|안\s*해|하지\s*않|취소|거절|멈춰|그만|아니)/;
const APPROVE_TAIL = /승인(?:해|해요|해\s*줘|해\s*주세요|할게|할게요|합니다|이요|이야)?[\s.!~]*$/;
const WAKE_HEAD = /^\s*(?:랭(?:아|야)?[\s,]*)?/;

/** 낱말 정규화: 조사·공백·문장부호 제거 */
function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
const PARTICLE = /(을|를|은|는|이|가|도|의|에|로|으로|건|거|것)$/;
function words(s: string): string[] {
  return norm(s)
    .split(' ')
    .map((w) => w.replace(PARTICLE, ''))
    .filter((w) => w.length >= 2 && !/^(승인|작업|카드|그거|이거|저거|일정)$/.test(w));
}

/** "<대상> 승인" 의 대상 부분(없으면 ''). 승인 말이 아니면 null */
export function approvalTarget(transcript: string): string | null {
  const t = transcript.replace(WAKE_HEAD, '');
  if (!APPROVE_TAIL.test(t)) return null;
  const head = t.replace(APPROVE_TAIL, '').trim();
  return head.length > 40 ? null : head;
}

/** 대상 말이 카드 내용과 맞는가(낱말 하나 이상이 카드 제목·내용에 있다) */
export function targetMatches(target: string, card: { title: string; what: string }): boolean {
  const ws = words(target);
  if (!ws.length) return false;
  const hay = norm(`${card.title} ${card.what}`).replace(/\s/g, '');
  return ws.some((w) => hay.includes(w));
}

/** TTS 가 방금 읽은 말이 마이크로 다시 들어온 것인가 */
export function isEcho(transcript: string, lastSpoken: { text: string; endedAt: number } | null, now: number): boolean {
  if (!lastSpoken || now - lastSpoken.endedAt > ECHO_GUARD_MS) return false;
  const t = norm(transcript).replace(/\s/g, '');
  if (t.length < 2) return false;
  return norm(lastSpoken.text).replace(/\s/g, '').includes(t);
}

export interface VoiceCheckInput {
  transcript: string;
  card: { risk: string; createdAt: string; title: string; what: string };
  now: number;
  /** 지금 2분 안에 만들어진 승인 대기 카드 수(이 카드 포함) */
  pendingCards: number;
  /** 카드를 만든 로그인 세션과 같은가(모르면 true) */
  sameSession: boolean;
}

/** 음성 승인을 받아도 되는가. 되면 null, 아니면 거부 이유 */
export function voiceApprovalCheck(i: VoiceCheckInput): VoiceRefusal | null {
  if (NEGATION.test(i.transcript.replace(APPROVE_TAIL, ''))) return 'negated';
  if (/승인\s*(하지|말|안|취소)/.test(i.transcript)) return 'negated';
  if (i.card.risk !== 'A1' && i.card.risk !== 'A2') return 'risk';
  if (i.now - new Date(i.card.createdAt).getTime() > VOICE_WINDOW_MS) return 'expired';
  if (!i.sameSession) return 'session';
  if (i.pendingCards > 1) return 'multiple';
  const target = approvalTarget(i.transcript);
  if (target === null) return 'target';
  if (i.card.risk === 'A2' && !targetMatches(target, i.card)) return 'target';
  if (i.card.risk === 'A1' && target && !targetMatches(target, i.card)) return 'target';
  return null;
}
