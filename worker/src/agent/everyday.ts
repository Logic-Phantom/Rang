// 자료나 AI 없이 바로 답하는 말(D-91): 지금 시각·날짜·며칠 남았나, 부르기만 한 말, 랭이 할 수 없는 기기 조작.
// AI 에게 넘기면 늦거나, 시각을 지어내거나, 꺼 놓고 껐다고 말한다.
import { fmtKst, fromKst, kstParts } from '../lib/time';
import { knownApp } from '../../../shared/openApp';
import { parseWhen } from './timeparse';

export interface Reply {
  kind: 'reply';
  /** repeat 은 앞의 답을 그대로 다시 말한다(loop.ts) */
  intent: 'clock' | 'called' | 'stop' | 'who' | 'cannot' | 'repeat';
  polite: string;
  casual: string;
}

const END = '\\s*(?:이었지|였지|이었어|였어|이더라|이야|야|이지|지|이니|니|이냐|냐|이에요|예요|에요|인가요|인지|인데)?(?:요)?\\s*(?:좀\\s*)?(?:알려\\s*(?:줘|주세요)|말해\\s*(?:줘|주세요))?[\\s.!~?]*$';
const TIME_NOW = new RegExp(`^(?:지금|현재|한국)?\\s*(?:은|시간|시각)?\\s*(?:이|은)?\\s*몇\\s*시(?:\\s*몇\\s*분)?(?:\\s*됐어|\\s*됐지)?${END}|^(?:지금|현재)\\s*(?:시간|시각)(?:은|이)?${END}`);
const DAY = '(그저께|그제|어제|오늘|내일|모레|글피|지금|(?:\\d{1,2}\\s*월\\s*)\\d{1,2}\\s*일)';
const WHAT_DAY = new RegExp(`^${DAY}(?:은|는|이)?\\s*(?:며칠|몇\\s*월\\s*(?:며칠|몇\\s*일)|몇\\s*일|날짜|무슨\\s*요일|요일)(?:은|이)?${END}`);
const ADD: Record<string, number> = { 그저께: -2, 그제: -2, 어제: -1, 오늘: 0, 지금: 0, 내일: 1, 모레: 2, 글피: 3 };
const LEFT = /^(?:(?:다음|올해|내년|이번)\s*)?(.{1,14}?)\s*(?:까지|은|는|이|가)?\s*(?:며칠|몇\s*일|얼마나?|디데이|d-?day)\s*(?:이나\s*)?(?:남았|남아|남은)/i;
/** 날짜가 해마다 같은 날만. 설날·추석은 해마다 달라 여기서 답하지 않는다 */
const FIXED: [RegExp, string, number, number][] = [
  [/^(?:크리스마스|성탄절)$/, '크리스마스', 12, 25],
  [/^(?:크리스마스\s*이브|이브)$/, '크리스마스이브', 12, 24],
  [/^(?:새해|신정|새\s*해|내년)$/, '새해', 1, 1],
  [/^삼일절$/, '삼일절', 3, 1],
  [/^어린이날$/, '어린이날', 5, 5],
  [/^어버이날$/, '어버이날', 5, 8],
  [/^현충일$/, '현충일', 6, 6],
  [/^광복절$/, '광복절', 8, 15],
  [/^개천절$/, '개천절', 10, 3],
  [/^한글날$/, '한글날', 10, 9],
  [/^(?:할로윈|핼러윈)$/, '핼러윈', 10, 31],
  [/^발렌타인\s*데이|밸런타인데이$/, '밸런타인데이', 2, 14],
];

const reply = (intent: Reply['intent'], polite: string, casual: string): Reply => ({ kind: 'reply', intent, polite, casual });
const both = (intent: Reply['intent'], s: string) => reply(intent, `${s}이에요.`, `${s}이야.`);

function clock(t: string, now: Date): Reply | null {
  const k = kstParts(now);
  if (TIME_NOW.test(t)) {
    const at = `지금은 ${fmtKst(now).replace(/^.*\)\s*/, '')}`;
    return at.endsWith('시') ? reply('clock', `${at}예요.`, `${at}야.`) : both('clock', at);
  }
  const d = WHAT_DAY.exec(t);
  if (d) {
    const add = ADD[d[1]!];
    const at = add !== undefined ? fromKst(k.y, k.m, k.d + add) : parseWhen(d[1]!, fromKst(k.y, k.m, k.d))?.at;
    if (!at) return null;
    const p = kstParts(at);
    const name = add === undefined || d[1] === '지금' ? '' : `${d[1]}${/[가-힣]/.test(d[1]!) && (d[1]!.charCodeAt(d[1]!.length - 1) - 0xac00) % 28 > 0 ? '은' : '는'} `;
    return both('clock', `${name}${p.y}년 ${p.m}월 ${p.d}일 ${'일월화수목금토'[p.dow]}요일`);
  }
  const l = LEFT.exec(t);
  if (l) {
    const what = l[1]!.trim();
    const f = FIXED.find(([re]) => re.test(what));
    const md = /^(\d{1,2})\s*월\s*(\d{1,2})\s*일$/.exec(what);
    if (!f && !md) return null;
    const [m, day] = f ? [f[2], f[3]] : [Number(md![1]), Number(md![2])];
    const today = fromKst(k.y, k.m, k.d);
    let at = fromKst(k.y, m, day);
    if (kstParts(at).m !== m) return null; // 없는 날
    if (at < today) at = fromKst(k.y + 1, m, day);
    const p = kstParts(at);
    const left = Math.round((at.getTime() - today.getTime()) / 86_400_000);
    const name = f ? `${f[1]}(${p.y}년 ${p.m}월 ${p.d}일)` : `${p.y}년 ${p.m}월 ${p.d}일`;
    return left === 0 ? reply('clock', `${name}, 바로 오늘이에요.`, `${name}, 바로 오늘이야.`) : reply('clock', `${name}까지 ${left}일 남았어요.`, `${name}까지 ${left}일 남았어.`);
  }
  return null;
}

const DO = '\\s*(?:좀\\s*)?';
const ASK = '\\s*(?:줘|주세요|줄래|봐|라)?(?:요)?[\\s.!~?]*$';
const DEVICE = new RegExp(
  [
    `^(?:컴퓨터|노트북|피씨|PC|맥북?|핸드폰|휴대폰|폰)(?:을|를)?${DO}(?:꺼|끄|켜|재부팅|재시작|잠가|잠금|종료)(?:해)?${ASK}`,
    `^(?:(?:컴퓨터|노트북|폰|휴대폰|핸드폰)\\s*)?(?:소리|볼륨|음량|화면\\s*밝기|밝기)(?:을|를)?${DO}(?:더\\s*)?(?:키워|높여|올려|줄여|낮춰|내려|크게|작게)(?:해)?${ASK}`,
    `^화면(?:을|를)?${DO}(?:꺼|잠가|녹화|캡처|캡쳐)(?:해)?${ASK}`,
    `^(?:노래|음악|영상|동영상)(?:을|를)?${DO}(?:꺼|멈춰|정지|그만)(?:해)?${ASK}`,
    `^(?:스크린\\s*샷|화면\\s*캡[처쳐])(?:을|를)?${DO}(?:찍어|해|떠)${ASK}`,
    `^(?:.{1,12}\\s)?(?:창|탭|브라우저)(?:을|를)?${DO}(?:닫아|꺼|최소화|내려)(?:해)?${ASK}`,
  ].join('|'),
  'i',
);
const HOME = new RegExp(`^(?:.{1,6}\\s)?(?:불|전등|조명|에어컨|보일러|히터|선풍기|공기\\s*청정기|로봇\\s*청소기|청소기|티비|TV|텔레비전|커튼)(?:을|를)?${DO}(?:켜|꺼|끄|틀어|돌려|올려|내려|낮춰|높여)(?:해)?${ASK}`, 'i');
const CLOSE = new RegExp(`^(.{1,15}?)(?:\\s*앱)?(?:을|를)?${DO}(?:꺼|닫아|종료)(?:해)?${ASK}`);

/** 바로 답할 말이면 그 답. 아니면 null */
export function everydayReply(text: string, raw: string, now: Date): Reply | null {
  const t = text.trim();
  if (/^(?:랭(?:아|이|야)?|야|저기요?|헤이|헤이\s*랭|음+|어+|아+)[\s.!~?,]*$/.test(raw.trim())) return reply('called', '네, 말씀하세요.', '응, 말해.');
  if (t.length > 40) return null;
  const c = clock(t, now);
  if (c) return c;
  if (/^(?:그만(?:\s*해)?(?:요)?|취소(?:요)?|됐어\s*그만|조용히?(?:\s*해)?(?:\s*줘)?|말하지\s*마|시끄러워)[\s.!~]*$/.test(t)) return reply('stop', '네, 알겠어요.', '응, 알겠어.');
  if (/^(?:(?:방금|아까)\s*(?:거|것|말)?\s*)?(?:다시|한\s*번\s*더)\s*(?:한\s*번\s*)?(?:말해|알려|얘기해|이야기해|읽어)\s*(?:줘|주세요|봐|줄래)?(?:요)?[\s.!~?]*$|^뭐라(?:고|구)(?:\s*했어|\s*한\s*거야)?(?:요)?[\s.!~?]*$|^(?:잘\s*)?못\s*들었어(?:요)?[\s.!~]*$/.test(t)) return reply('repeat', '다시 말씀드릴 답이 없어요.', '다시 말해 줄 답이 없어.');
  if (/^(?:너|넌|네|니|당신|랭)(?:는|은|가)?\s*(?:이름(?:이|은)?\s*)?(?:누구|뭐)(?:야|니|냐|예요|에요|세요|인가요)?[\s.!~?]*$/.test(t)) return reply('who', '저는 랭이에요. 일정·알림·날씨·고정비를 챙기고, 모르는 것은 Claude 에게 물어서 알려 드려요.', '난 랭이야. 일정·알림·날씨·고정비를 챙기고, 모르는 건 Claude 한테 물어서 알려 줘.');
  if (HOME.test(t)) return reply('cannot', '집 안 기기는 저와 연결돼 있지 않아서 켜거나 끌 수 없어요.', '집 안 기기는 나랑 연결돼 있지 않아서 켜거나 끌 수 없어.');
  const close = CLOSE.exec(t);
  if (DEVICE.test(t) || (close && knownApp(close[1]!) && !knownApp(close[1]!)!.common)) return reply('cannot', '소리·화면·전원을 바꾸거나 열린 앱과 창을 닫는 일은 제가 할 수 없어요. 앱이나 사이트를 여는 것은 할 수 있어요.', '소리·화면·전원을 바꾸거나 열린 앱이랑 창을 닫는 건 내가 못 해. 앱이나 사이트 여는 건 할 수 있어.');
  return null;
}
