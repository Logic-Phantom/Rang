// 대화 답변 안의 링크 찾기(얼굴 QR 버튼용). React 없음 → 단위 시험 가능.
import type { SourceChip } from '@shared/types';

/** 답변 글자와 출처 칩에서 http/https 링크를 모은다(중복 제거, 순서 유지, 최대 6개). 끝에 붙은 문장부호는 뗀다 */
export function messageUrls(text: string, sources: SourceChip[] = []): string[] {
  const found = [
    ...(text.match(/https?:\/\/[^\s<>"'`\u3000]+/g) ?? []),
    ...sources.map((s) => s.href ?? '').filter((h) => /^https?:\/\//.test(h)),
  ];
  const out: string[] = [];
  for (let u of found) {
    u = u.replace(/[.,;:!?)\]}'"。、·]+$/u, '');
    try {
      const parsed = new URL(u);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
    } catch {
      continue;
    }
    if (!out.includes(u)) out.push(u);
    if (out.length >= 6) break;
  }
  return out;
}
