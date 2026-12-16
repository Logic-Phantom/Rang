// 기억 2.0: 분류·중요도·수명 제안, 중복·충돌 판단, 관련도 점수 검색. 모두 일반 코드(AI 호출 없음).
// - 제안은 제안일 뿐이다. 저장은 여전히 사용자가 확인 카드(또는 기억 화면)에서 누를 때만 한다.
// - 검색은 D1 FTS5 대신 정규화 + 글자 바이그램 점수로 한다: 한국어는 조사가 붙어(커피는·커피를) 단어 단위 색인이 잘 맞지 않고,
//   개인 기억은 수백 개 수준이라 Worker 안에서 점수를 매겨도 충분히 빠르다(docs/DECISIONS.md D-19).
import type { MemoryCategory, MemoryImportance, MemoryKind } from '../../../shared/types';
import { parseWhen } from '../agent/timeparse';

const PARTICLE = /(으로서|으로|에게서|에서|한테|에게|이랑|랑|하고|부터|까지|처럼|보다|이나|나|은|는|이|가|을|를|에|의|도|로|와|과|만|요)$/;
const ENDING = /(입니다|합니다|한다|했다|하다|이다|이야|예요|에요|해요|해|야|임|함|다|요)$/;

/** 비교용 정규화: 소문자·구두점 제거·띄어쓰기 정리·단어 끝 조사 제거·문장 끝 어미 제거 */
export function normalizeMemory(text: string): string {
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .filter((w) => !['사용자', '사용자는', '나는', '내가', '저는', '제가', '난', '나'].includes(w))
    .map((w) => (w.length > 2 ? w.replace(PARTICLE, '') : w));
  if (words.length) words[words.length - 1] = words[words.length - 1]!.replace(ENDING, '') || words[words.length - 1]!;
  return words.filter(Boolean).join(' ');
}

function bigrams(s: string): Map<string, number> {
  const t = s.replace(/\s+/g, '');
  const m = new Map<string, number>();
  for (let i = 0; i < t.length - 1; i++) {
    const g = t.slice(i, i + 2);
    m.set(g, (m.get(g) ?? 0) + 1);
  }
  if (t.length === 1) m.set(t, 1);
  return m;
}

/** Dice 계수(0~1) */
export function similarity(a: string, b: string): number {
  const A = bigrams(normalizeMemory(a));
  const B = bigrams(normalizeMemory(b));
  let inter = 0;
  let total = 0;
  for (const [g, n] of A) {
    inter += Math.min(n, B.get(g) ?? 0);
    total += n;
  }
  for (const n of B.values()) total += n;
  return total === 0 ? 0 : (2 * inter) / total;
}

export const DUPLICATE_THRESHOLD = 0.82;

/** "커피는 디카페인" → "커피". 주제어가 분명하지 않으면 null */
export function memorySubject(text: string): string | null {
  const t = text.trim().replace(/^(사용자는|나는|내가|저는|제가)\s*/, '');
  // "오이 좋아해"의 "이"를 조사로 잘못 떼지 않도록 두 규칙을 모두 보고 두 글자 이상인 것을 고른다
  const cands = [/^(\S{2,12})\s+(?:좋아|싫어|선호|안\s*먹|못\s*먹)/.exec(t)?.[1], /^(.{1,20}?)(?:은|는|이|가)\s/.exec(t)?.[1]];
  for (const c of cands) {
    const s = c ? normalizeMemory(c) : '';
    if (s.length >= 2) return s;
  }
  return null;
}

const POS = /(좋아|선호|즐겨|원해|좋다)/;
const NEG = /(싫어|안\s*먹|못\s*먹|피해|별로|안\s*좋아|원하지\s*않)/;

/** 같은 대상에 다른 값이면 충돌. 중복(거의 같은 문장)은 충돌이 아니다. */
export function isConflict(oldText: string, newText: string): boolean {
  const a = memorySubject(oldText);
  const b = memorySubject(newText);
  if (!a || !b || a !== b) return false;
  if (similarity(oldText, newText) >= DUPLICATE_THRESHOLD) return false;
  return true;
}
/** 같은 대상에 반대 선호(좋아 ↔ 싫어) */
export const polarityFlip = (a: string, b: string) => (POS.test(a) && NEG.test(b)) || (NEG.test(a) && POS.test(b));

// ---------------- 제안 ----------------
export function suggestCategory(kind: MemoryKind, text: string): MemoryCategory {
  if (/(당분간|이번\s*주(만)?|오늘만|임시|잠깐|일단|이번\s*달만)/.test(text)) return 'temporary';
  if (/(프로젝트|저장소|레포|개발|배포|랭에|랭을|앱|서비스|코드)/.test(text)) return 'project';
  if (/(매일|매주|매월|매달|항상|늘|보통|습관|루틴|아침마다|저녁마다|자기\s*전)/.test(text)) return 'habit';
  if (kind === 'plan' || /(예정|할\s*거|가기로|하기로|약속|\d{1,2}\s*월\s*\d{1,2}\s*일|다음\s*주|내일|모레)/.test(text)) return 'schedule';
  if (kind === 'preference' || /(좋아|싫어|선호|취향|원해|디자인|말투|답변)/.test(text)) return 'preference';
  return 'profile';
}

export function suggestImportance(category: MemoryCategory, text: string): MemoryImportance {
  if (/(알레르기|복용|지병|절대|금지|위험)/.test(text)) return 'critical';
  if (/(꼭|반드시|중요|잊지)/.test(text)) return 'high';
  if (category === 'temporary') return 'low';
  return 'normal';
}

/** 수명: 임시 14일, 일정은 문장 속 날짜 다음 날, 나머지는 만료 없음 */
export function suggestExpiry(category: MemoryCategory, text: string, now: Date): string | null {
  if (category === 'temporary') return new Date(now.getTime() + 14 * 86400_000).toISOString();
  if (category === 'schedule') {
    const w = parseWhen(text, now);
    if (w) return new Date(w.at.getTime() + 86400_000).toISOString();
  }
  return null;
}

/** 프로젝트 기억은 만료 대신 90일 넘게 안 고치면 "정리 제안" */
export const PROJECT_STALE_MS = 90 * 86400_000;
/** 만료 후 이 기간 동안은 화면에 "만료됨"으로 남겼다가 지운다(고정한 것은 지우지 않음) */
export const EXPIRY_GRACE_MS = 7 * 86400_000;

// ---------------- 검색 점수 ----------------
const STOP = new Set(['기억', '뭐라고', '내가', '했지', '했어', '알려줘', '알려', '뭐였지', '뭐야', '전에', '예전에', '말했', '말한', '관련']);
export function queryTerms(q: string): string[] {
  return normalizeMemory(q)
    .split(' ')
    .filter((w) => w.length >= 2 && !STOP.has(w))
    .slice(0, 6);
}

export interface Scored<T> {
  item: T;
  score: number;
}
/** 관련도: 단어 포함(3) + 바이그램 유사도(0~4) + 중요도·고정·최근 사용 가산 */
export function scoreMemory(m: { text: string; importance: MemoryImportance; pinned: boolean; updatedAt: string; lastUsedAt: string | null }, terms: string[], now: Date): number {
  const norm = normalizeMemory(m.text);
  let s = 0;
  for (const t of terms) if (norm.includes(t)) s += 3;
  if (terms.length) s += similarity(terms.join(' '), m.text) * 4;
  if (s === 0 && terms.length) return 0;
  s += { critical: 2, high: 1, normal: 0, low: -0.5 }[m.importance];
  if (m.pinned) s += 1;
  const ageDays = (now.getTime() - new Date(m.lastUsedAt ?? m.updatedAt).getTime()) / 86400_000;
  s += Math.max(0, 1 - ageDays / 60);
  return Math.round(s * 100) / 100;
}
