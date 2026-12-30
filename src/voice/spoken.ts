// 소리 내어 읽을 문장 만들기. 화면 글은 목록·괄호·출처가 많아 그대로 읽으면 듣기 어렵다.
// 순수 함수라 브라우저 없이 테스트한다(tests/unit/voice.test.ts).
// 위젯 앱의 Spoken.kt 와 규칙이 같고, 두 쪽 시험이 tests/fixtures/spoken.ko.json 을 함께 쓴다(D-87).
import { VOICE_WINDOW_MS } from '@shared/voice';
import type { TaskDto } from '@shared/types';
import { COPY } from '@/copy';

const MAX = 160;
/** 음성 대화는 듣기만 하므로 더 길게 읽는다(Claude 답 한 편이 거의 들어간다) */
export const TALK_MAX = 420;
/** 한 번에 읽는 길이. 크롬은 긴 글을 읽다가 중간에 멈추는 일이 있어 문장으로 나눈다 */
const PART_MAX = 120;

/** 읽을 글을 문장 단위로 나눈다 */
export function speechParts(text: string): string[] {
  const out: string[] = [];
  // 문장 부호 뒤가 띄어쓰기일 때만 끊는다("3.5배"는 그대로)
  for (const s of text.match(/[\s\S]+?(?:[.?!…]+(?=\s|$)|$)/g) ?? []) {
    const last = out.at(-1);
    if (last !== undefined && last.length + s.length <= PART_MAX) out[out.length - 1] = last + s;
    else out.push(s);
  }
  return out.map((s) => s.trim()).filter(Boolean);
}

const clock = (h: string, m: string) => `${Number(h) < 12 ? '오전' : '오후'} ${Number(h) % 12 || 12}시${m === '00' ? '' : ` ${Number(m)}분`}`;
const MD = '(0?[1-9]|1[0-2])/(0?[1-9]|[12]\\d|3[01])';
/** 화면용 날짜·시각을 말로: "12/28(월) 14:00~15:30" → "12월 28일 월요일 오후 2시부터 오후 3시 30분까지" */
export function sayDates(s: string): string {
  return s
    .replace(/(\d{1,2})\/(\d{1,2})\s*\(([일월화수목금토])\)/g, '$1월 $2일 $3요일')
    .replace(/\b([01]?\d|2[0-3]):([0-5]\d)\s*[~–-]\s*([01]?\d|2[0-3]):([0-5]\d)\b/g, (_, a: string, b: string, c: string, d: string) => `${clock(a, b)}부터 ${clock(c, d)}까지`)
    .replace(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g, (_, a: string, b: string) => clock(a, b))
    .replace(/(\d시(?: \d+분)?)\s*[~–]\s*((?:오[전후] )?\d+시(?: \d+분)?)/g, '$1부터 $2까지')
    // 요일 없는 날짜. 분수("3/5단계")와 헷갈리지 않게 기간·마감이거나, 뒤에 시각이 오거나, 날이 0으로 시작할 때만
    .replace(new RegExp(`\\b${MD}\\s*[~–]\\s*${MD}\\b`, 'g'), (_, a: string, b: string, c: string, d: string) => `${+a}월 ${+b}일부터 ${+c}월 ${+d}일까지`)
    .replace(new RegExp(`(^|\\s)~\\s*${MD}\\b`, 'g'), (_, s: string, a: string, b: string) => `${s}${+a}월 ${+b}일까지`)
    .replace(new RegExp(`\\b${MD}\\b(?=\\s*오[전후] )`, 'g'), (_, a: string, b: string) => `${+a}월 ${+b}일`)
    .replace(/\b(0?[1-9]|1[0-2])\/0([1-9])\b/g, (_, a: string, b: string) => `${+a}월 ${b}일`);
}

/** 기온을 말로: "-3°~4°" → "영하 3도에서 4도" */
const sayDegrees = (s: string) =>
  s
    .replace(/(^|[^\d])-(\d+(?:\.\d+)?)\s*°C?/g, '$1영하 $2도')
    .replace(/(\d)\s*°C?/g, '$1도')
    .replace(/도\s*[~–]\s*(?=영하|\d)/g, '도에서 ');
/** 그림 문자. 목소리가 이름("해", "우산")으로 읽는다 */
const PICTURES = /[\u2300-\u23ff\u25a0-\u27bf\u{1f000}-\u{1faff}]|\ufe0f/gu;

/** 답변을 듣기 좋게 줄인다: 머리말([…])·글머리(—, 1.)·주소·출처 번호를 걷고 앞 몇 줄만 */
export function spokenText(full: string, max = MAX): string {
  const lines = sayDegrees(sayDates(full))
    .split('\n')
    .map((l) =>
      l
        .replace(/https?:\/\/\S+/g, '')
        .replace(/\[\d+\]/g, '')
        .replace(PICTURES, '')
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
    if (next.length > max && out) break;
    out = next.replace(/\s+/g, ' ');
    used++;
  }
  if (out.length > max) {
    const cut = out.slice(0, max);
    const end = Math.max(...['. ', '? ', '! '].map((x) => cut.lastIndexOf(x)));
    // 문장 끝에서 자르고 나머지가 있다고 알린다. 문장 끝이 너무 앞이면 낱말에서 자른다
    if (end > max / 3) return `${cut.slice(0, end + 1)} ${COPY.voice.more}`;
    out = `${cut.replace(/\s\S*$/, '')}…`;
  }
  return used < lines.length ? `${out} ${COPY.voice.more}` : out;
}

/** 승인 카드를 읽어 준다. 음성으로 승인할 수 있는 카드면 말하는 방법도 알려 준다 */
export function spokenApproval(task: Pick<TaskDto, 'title' | 'what' | 'risk'>, voiceOk: boolean): string {
  const what = sayDates(task.what).replace(/[“”"]/g, '').replace(/\s*·\s*/g, ', ');
  if (!voiceOk) return COPY.voice.approvalScreen(task.title, what);
  return task.risk === 'A2' ? COPY.voice.approvalAskTarget(task.title, what) : COPY.voice.approvalAsk(task.title, what);
}

/** 음성 승인을 받을 수 있는 카드인가: A1·A2(A2 는 대상 이름도 말해야), 만든 지 2분 이내. A3 이상은 화면에서만 */
export const VOICE_APPROVAL_MS = VOICE_WINDOW_MS;
export function voiceApprovable(task: Pick<TaskDto, 'risk' | 'status' | 'createdAt'>, now: number): boolean {
  return task.status === 'awaiting_approval' && ['A1', 'A2'].includes(task.risk) && now - new Date(task.createdAt).getTime() <= VOICE_APPROVAL_MS;
}
