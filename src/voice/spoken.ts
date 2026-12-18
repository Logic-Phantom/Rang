// 소리 내어 읽을 문장 만들기. 화면 글은 목록·괄호·출처가 많아 그대로 읽으면 듣기 어렵다.
// 순수 함수라 브라우저 없이 테스트한다(tests/unit/voice.test.ts).
import { VOICE_WINDOW_MS } from '@shared/voice';
import type { TaskDto } from '@shared/types';
import { COPY } from '@/copy';

const MAX = 160;

/** 답변을 듣기 좋게 줄인다: 머리말([…])·글머리(—, 1.)·주소·출처 번호를 걷고 앞 몇 줄만 */
export function spokenText(full: string): string {
  const lines = full
    .split('\n')
    .map((l) =>
      l
        .replace(/https?:\/\/\S+/g, '')
        .replace(/\[\d+\]/g, '')
        .replace(/^\s*(?:—|-|·|\d+\.)\s*/, '')
        .replace(/[“”"]/g, '')
        .replace(/\s+·\s+/g, ', ')
        .trim(),
    )
    .filter((l) => l && !/^\[[^\]]+\]$/.test(l) && !/^없음$/.test(l));
  let out = '';
  let used = 0;
  for (const l of lines) {
    const next = out ? `${out} ${/[.?!요다]$/.test(out) ? '' : '. '}${l}` : l;
    if (next.length > MAX && out) break;
    out = next.replace(/\s+/g, ' ');
    used++;
  }
  if (out.length > MAX) out = `${out.slice(0, MAX).replace(/\s\S*$/, '')}…`;
  return used < lines.length ? `${out} ${COPY.voice.more}` : out;
}

/** 승인 카드를 읽어 준다. 음성으로 승인할 수 있는 카드면 말하는 방법도 알려 준다 */
export function spokenApproval(task: Pick<TaskDto, 'title' | 'what' | 'risk'>, voiceOk: boolean): string {
  const what = task.what.replace(/[“”"]/g, '').replace(/\s*·\s*/g, ', ');
  if (!voiceOk) return COPY.voice.approvalScreen(task.title, what);
  return task.risk === 'A2' ? COPY.voice.approvalAskTarget(task.title, what) : COPY.voice.approvalAsk(task.title, what);
}

/** 음성 승인을 받을 수 있는 카드인가: A1·A2(A2 는 대상 이름도 말해야), 만든 지 2분 이내. A3 이상은 화면에서만 */
export const VOICE_APPROVAL_MS = VOICE_WINDOW_MS;
export function voiceApprovable(task: Pick<TaskDto, 'risk' | 'status' | 'createdAt'>, now: number): boolean {
  return task.status === 'awaiting_approval' && ['A1', 'A2'].includes(task.risk) && now - new Date(task.createdAt).getTime() <= VOICE_APPROVAL_MS;
}
