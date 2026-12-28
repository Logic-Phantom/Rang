// 카카오 "나에게 보내기" 본문 만들기. 카카오 텍스트 템플릿은 200자까지라 핵심만 짧은 줄로 보낸다.
//   머리줄(무슨 알림) / 빈 줄 / 항목(🔴 급함 · 🟡 주의 · ✅ 정상 · 📅 일정) / 빈 줄 / 👉 할 일
// 원문(notifications.body)은 그대로 두고 카톡 문구만 바꾼다. 내용을 지어내지 않는다: 아는 문구만 쉬운 말로 옮기고, 모르는 문구는 원문을 쓴다.

export const KAKAO_TEXT_LIMIT = 200;
const MAX_ITEMS = 5;

/** 알림 한 건(제목·설명 원문). 여러 원본이 묶인 사건은 causes 에 원본을 넣는다 */
export interface KakaoItem {
  title: string;
  detail?: string | null;
  causes?: { title: string; detail?: string | null }[];
}

interface Topic {
  icon: string;
  title: string;
}
interface Line {
  icon: string;
  name: string;
  /** 무슨 일인지 한 줄 */
  why?: string;
  /** 무엇을 하면 되는지 */
  todo?: string;
  topic?: Topic;
  /** 여러 건을 합친 줄이면 그 건수 */
  n?: number;
}
interface Message {
  icon: string;
  title: string;
  status?: string;
  lines: Line[];
  /** 문장 그대로 보낼 때(리마인더·답변 등) */
  text?: string[];
  todo?: string;
  /** 자리가 모자라면 항목 수보다 할 일 줄을 먼저 지킨다 */
  todoFirst?: boolean;
}

const T = {
  broken: { icon: '🚨', title: '자동화 문제' },
  check: { icon: '⚠️', title: '자동화 확인' },
  ok: { icon: '✅', title: '자동화 정상' },
  link: { icon: '🔌', title: '연결 확인' },
  market: { icon: '📊', title: '시장 변동' },
  fixed: { icon: '💳', title: '고정비' },
  home: { icon: '🏠', title: '청약' },
  price: { icon: '💰', title: '가격 알림' },
  life: { icon: '📌', title: '챙길 일' },
  approval: { icon: '📝', title: '승인 대기' },
  taskWait: { icon: '📝', title: '작업 확인 필요' },
  taskFail: { icon: '📝', title: '작업 실패' },
  taskDone: { icon: '📝', title: '작업 완료' },
  claude: { icon: '💬', title: 'Claude 답변' },
  claudeFail: { icon: '💬', title: 'Claude 작업 실패' },
} satisfies Record<string, Topic>;

/** 마크다운·군더더기 공백 걷기 */
function clean(s: string): string {
  return s
    .replace(/\*\*|__|`/g, '')
    .replace(/^#+\s*/gm, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function clip(s: string, max: number): string {
  const t = s.trim();
  // 이모지가 반으로 잘리면 깨진 글자가 되므로 남은 앞쪽 절반을 뗀다
  return t.length <= max ? t : `${t.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…`;
}

/** 문장 단위로 나누기(한국어 "~요." "~다." 와 마침표·물음표) */
function sentences(s: string): string[] {
  return clean(s)
    .split(/(?<=[.!?…])\s+|\n+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

// ---------------- 알림 문구 → 무슨 일 · 할 일 ----------------
type Reason = [pattern: RegExp, why: (m: RegExpExecArray) => string, todo: string, icon: '🔴' | '🟡'];
const RERUN = 'HQ에서 실패 원인 확인 후 다시 실행';
const STUCK = 'HQ에서 멈췄는지 확인';
const POSTED = '실제로 올라갔는지 확인';
/** HQ 가 보내는 사유(AutoMateHQ classifier·anomaly detector 의 문구)를 쉬운 말로. 위에서부터 처음 맞는 것 */
const REASONS: Reason[] = [
  [/실행 시간이 평소의 ([\d.]+)배(?:\(([^,)]+))?/, (m) => `실행 시간이 평소의 ${m[1]}배${m[2] ? `(${m[2]})` : ''}`, 'HQ에서 어느 단계가 느린지 확인', '🟡'],
  [/실행 시간이 계속 늘고/, () => '실행 시간이 계속 길어지고 있어요', 'HQ에서 어느 단계가 느린지 확인', '🟡'],
  [/예정 실행 시간이 지났|새 실행 기록이 없/, () => '예정된 시간에 실행되지 않았어요', 'HQ에서 실행 기록 확인, 없으면 다시 실행', '🟡'],
  [/(\d+)번 연속 커밋이 없/, (m) => `예정된 커밋이 ${m[1]}번 연속 없었어요`, 'HQ에서 실행 기록 확인', '🟡'],
  [/실행 기록 수집 실패/, () => 'HQ가 실행 기록을 읽지 못했어요', 'HQ에서 GitHub 연결 확인', '🟡'],
  [/(\S+) 게시 실패/, (m) => `${m[1]} 게시가 실패했어요`, 'HQ에서 원인 확인 후 다시 게시', '🔴'],
  [/실행 실패/, () => '마지막 실행이 실패했어요', RERUN, '🔴'],
  [/(\d+)시간 넘게 실행 중/, (m) => `${m[1]}시간 넘게 실행 중이에요`, STUCK, '🟡'],
  [/시작 보고 후 (\d+)분째 완료 보고가 없/, (m) => `시작하고 ${m[1]}분째 끝나지 않았어요`, STUCK, '🟡'],
  [/실패율 (\d+)%\(평소 (\d+)%\)/, (m) => `최근 7일 실패율 ${m[1]}%(평소 ${m[2]}%)`, 'HQ에서 반복되는 오류 확인', '🟡'],
  [/반복해서 늦게 시작/, () => '예약 실행이 자꾸 늦게 시작돼요', 'HQ에서 예약 시각 확인', '🟡'],
  [/게시 (\d+)건이 (\d+)시간 넘게 미확정/, (m) => `게시 ${m[1]}건이 ${m[2]}시간 넘게 확인되지 않았어요`, POSTED, '🟡'],
  [/게시 URL이 보고되지/, () => '최근 게시물의 주소가 오지 않았어요', POSTED, '🟡'],
  [/(\d+)시간째 게시 보고가 없/, (m) => `실행은 됐는데 ${m[1]}시간째 게시 소식이 없어요`, POSTED, '🟡'],
  [/게시까지 (\d+)분\(평소 (\d+)분\)/, (m) => `게시까지 ${m[1]}분 걸렸어요(평소 ${m[2]}분)`, 'HQ에서 어느 단계가 느린지 확인', '🟡'],
  [/Heartbeat가 (\d+)시간째/, (m) => `${m[1]}시간째 신호가 없어요`, 'HQ에서 마지막 신호 시각 확인', '🟡'],
];

/** HQ 가 프로젝트 이름을 주지 않은 장애 */
const UNNAMED = 'HQ 자동화';

const automation = (icon: '🔴' | '🟡', name: string, why: string, todo: string): Line => ({ icon, name, why, todo, topic: icon === '🔴' ? T.broken : T.check });

/** "새 장애: 프로젝트 — 사유" / "새 장애: [이상 징후] 사유" */
function explainIncident(body: string): Line {
  const s = body.replace(/\[이상 징후\]\s*/g, '').trim();
  if (/^카카오 재연결 필요/.test(s)) return { icon: '🔴', name: 'HQ 카카오톡', why: '연결이 끊겨 HQ 보고를 못 보내요', todo: 'HQ 설정에서 카카오 다시 연결', topic: T.link };
  const cut = s.indexOf(' — ');
  const reason = (cut > 0 ? s.slice(cut + 3) : s).trim();
  // 프로젝트 이름이 없으면 사유 안의 워크플로 이름이라도 쓴다
  const named = cut > 0 ? s.slice(0, cut) : (/^(.{1,40}?) (?:최근 5회 )?실행 시간이 /.exec(reason)?.[1] ?? /실행 실패\(([^)]+)\)/.exec(reason)?.[1]);
  for (const [re, why, todo, icon] of REASONS) {
    const m = re.exec(reason);
    if (m) return automation(icon, named ?? UNNAMED, why(m), todo);
  }
  return automation(/실패|오류|error|fail/i.test(reason) ? '🔴' : '🟡', named ?? UNNAMED, reason, 'HQ에서 원인 확인');
}

/** "2026-12-30…" → "12/30" */
const shortDate = (s: string | null | undefined): string | null => {
  const m = /\d{4}-(\d{2})-(\d{2})/.exec(s ?? '');
  return m ? `${Number(m[1])}/${Number(m[2])}` : null;
};

type Rule = [pattern: RegExp, line: (m: RegExpExecArray, detail: string | null) => Line];
/** 랭이 만드는 알림 제목 → 한 줄. 문구를 바꾸면 여기도 함께 바꾼다(watch/detect.ts · workflows/tracker.ts · life/price.ts · plan/dailyPlan.ts) */
const RULES: Rule[] = [
  [/^(?:새 장애|HQ 장애):\s*(.+)$/, (m) => explainIncident(m[1]!)],
  [/^(.+) 자동화 실패 전환$/, (m) => automation('🔴', m[1]!, '자동화가 실패로 바뀌었어요', RERUN)],
  [/^(.+) 자동화 실행 실패(?: \([\d:]+\))?$/, (m) => automation('🔴', m[1]!, '실행이 실패했어요', RERUN)],
  [/^(.+) 자동화 결과 확인 필요(?:\s*\(([^)\d]+)\))?(?: \([\d:]+\))?$/, (m) => automation('🟡', m[1]!, `실행 결과를 알 수 없어요${m[2] ? `(${m[2]})` : ''}`, 'HQ에서 실행 결과 확인')],
  [/^(.+) 자동화가 (\d+)분 넘게 실행 중$/, (m) => automation('🟡', m[1]!, `${m[2]}분 넘게 실행 중이에요`, STUCK)],
  [/^(.+) 자동화 실행 중$/, (m) => ({ icon: '⏳', name: m[1]!, why: '실행 중이에요' })],
  [/^(.+) 자동화 실행 완료$/, (m) => ({ icon: '✅', name: m[1]!, why: '실행을 마쳤어요', topic: T.ok })],
  [/^(.+) 정상 복구$/, (m) => ({ icon: '✅', name: m[1]!, why: '다시 정상이에요', topic: T.ok })],
  [/^(.+) 확인 필요 상태$/, (m) => automation('🟡', m[1]!, 'HQ가 확인이 필요하다고 표시했어요', 'HQ에서 원인 확인')],
  [/^(.+) 오늘 실행 누락$/, (m) => automation('🟡', m[1]!, '오늘 데이터가 아직 안 왔어요', 'HQ에서 오늘 실행됐는지 확인')],
  [/^(?!새 )(.+) 장애$/, (m) => automation('🟡', m[1]!, '문제가 감지됐어요', 'HQ에서 원인 확인')],
  // 연결
  [/^(.+) 인증 만료$/, (m) => ({ icon: '🟡', name: m[1]!, why: '읽기 권한이 만료됐어요', todo: '모닝브리핑의 읽기 토큰 새로 발급', topic: T.link })],
  [/^(.+) 연동 오류$/, (m) => ({ icon: '🟡', name: m[1]!.replace(/^AutoMateHQ$/, 'HQ'), why: '지금 상태를 읽지 못해요', todo: '랭 설정의 시스템 상태 확인', topic: T.link })],
  [/^토큰 만료 임박:\s*(.+)$/, (m, d) => ({ icon: '🟡', name: m[1]!, why: `토큰이 곧 만료돼요${shortDate(d) ? `(${shortDate(d)}까지)` : ''}`, todo: '만료 전에 새 토큰으로 교체', topic: T.link })],
  [/^카카오 연결 만료 임박$/, (_m, d) => ({ icon: '🟡', name: '랭 카카오톡', why: `연결이 곧 끊겨요${shortDate(d) ? `(${shortDate(d)}까지)` : ''}`, todo: '랭 설정에서 카카오 다시 연결', topic: T.link })],
  [/^카카오 발송 실패$/, () => ({ icon: '🟡', name: '랭 카카오톡', why: '못 보낸 알림이 있어요', todo: '랭 설정에서 카카오 연결 확인', topic: T.link })],
  [/^Google 캘린더 다시 연결 필요$/, () => ({ icon: '🔴', name: 'Google 캘린더', why: '연결이 끊겨 일정을 못 읽어요', todo: '랭 설정에서 캘린더 다시 연결', topic: T.link })],
  // 돈·시장·청약
  [/^고정비 전월 대비 ([+-]?)([\d.]+)%$/, (m) => ({ icon: m[1] === '-' ? '✅' : '🟡', name: `고정비가 지난달보다 ${m[2]}% ${m[1] === '-' ? '줄었어요' : '늘었어요'}`, topic: T.fixed })],
  [/^결제 임박:\s*(.+) \((\d+\/\d+)\)$/, (m) => ({ icon: '🟡', name: `${m[2]} ${m[1]} 결제 예정`, topic: T.fixed })],
  [/^새 지출 예정:\s*(.+) \((\d+\/\d+)\)$/, (m) => ({ icon: '🟡', name: `${m[2]} ${m[1]} 새 지출 예정`, topic: T.fixed })],
  [/^(?:SOX|나스닥|S&P500|보유 종목 변동) ([+-])[\d.]+%$/, (m) => ({ icon: m[1] === '-' ? '📉' : '📈', name: m[0], topic: T.market })],
  [/^청약 마감 임박:\s*(.+)$/, (m) => ({ icon: '🟡', name: m[1]!, why: '청약 마감이 가까워요', topic: T.home })],
  [/^청약:\s*(.+)$/, (m) => ({ icon: '🟡', name: m[1]!, why: '청약 마감이 가까워요', topic: T.home })],
  [/^청약 접수 시작:\s*(.+)$/, (m) => ({ icon: '🟡', name: m[1]!, why: '내일부터 접수해요', topic: T.home })],
  [/^청약 일정 변경:\s*(.+)$/, (m) => ({ icon: '🟡', name: m[1]!, why: '청약 일정이 바뀌었어요', topic: T.home })],
  [/^청약 신규:\s*(.+)$/, (m) => ({ icon: '🏠', name: m[1]!, why: '새 청약 공고예요', topic: T.home })],
  [/^(?:목표 가격 도달|가격 내림|가격 오름|배송비 변경|재고 다시 있음|재고 품절|가격 감시):\s*.+$/, (m) => ({ icon: '💰', name: m[0], topic: T.price })],
  // 상세를 가린 생활 정보(life/kakaoDetail.ts 가 만든다)
  [/^(생활 마감|기념일|가격 알림) (\d+)건 — 랭에서 확인$/, (m) => ({ icon: m[1] === '가격 알림' ? '💰' : '🟡', name: m[0], n: Number(m[2]), topic: m[1] === '가격 알림' ? T.price : T.life })],
  // 할 일
  [/^승인 대기:\s*(.+?)(?: \(A\d\))?$/, (m) => ({ icon: '🟡', name: m[1]!, why: '승인을 기다리고 있어요', todo: '랭 작업함에서 승인 또는 거절', topic: T.approval })],
  [/^작업 “(.+?)”.*확인이 필요해요\.?$/, (m) => ({ icon: '🟡', name: `“${m[1]}”`, why: '확인을 기다리고 있어요', todo: '랭 작업함에서 답해 주세요', topic: T.taskWait })],
  [/^작업 “(.+?)”.*실패했어요\.?$/, (m) => ({ icon: '🔴', name: `“${m[1]}”`, why: '끝내지 못했어요', todo: '랭 작업함에서 이유 확인', topic: T.taskFail })],
  [/^작업 “(.+?)”.*끝냈어요\.?$/, (m) => ({ icon: '✅', name: `“${m[1]}”`, why: '작업을 끝냈어요', topic: T.taskDone })],
  [/^Claude 가 찾았어요:\s*(.+)$/, (m) => ({ icon: '💬', name: m[1]!, topic: T.claude })],
  [/^Claude 작업(?:을)? (?:실패|못 했어요):\s*(.+?)(?:\. 작업함에서 .*)?$/, (m) => ({ icon: '🔴', name: m[1]!, todo: '랭 작업함에서 이유 확인', topic: T.claudeFail })],
  [/^일정 겹침:\s*(.+?) · (.+)$/, (m) => ({ icon: '🟡', name: `일정 겹침: ${m[1]} ↔ ${m[2]}` })],
  [/^우산 챙기기.*$/, (m) => ({ icon: '☔', name: m[0] })],
  [/^기억:\s*(.+)$/, (m) => ({ icon: '📌', name: m[1]! })],
  [/^(?:\d+\/\d+\([일월화수목금토]\) )?(?:\d\d:\d\d~\d\d:\d\d|종일) .+$/, (m) => ({ icon: '📅', name: m[0] })],
  [/^(?:\d+\/\d+\([일월화수목금토]\) )?\d\d:\d\d .+$/, (m) => ({ icon: '⏰', name: m[0] })],
  [/^(?:오늘|내일|\d+일 뒤) .+$/, (m) => ({ icon: '🟡', name: m[0], topic: T.life })],
];

function explain(raw: string, detail: string | null = null): Line | null {
  const title = clean(raw);
  for (const [re, line] of RULES) {
    const m = re.exec(title);
    if (m) return line(m, detail);
  }
  return null;
}

function explainItem(i: KakaoItem): Line {
  const own = explain(i.title, i.detail ?? null) ?? { icon: '🟡', name: clean(i.title), why: i.detail && !i.detail.includes('\n') ? clean(i.detail) : undefined };
  // 묶인 사건("칩플리 장애")은 제목만으로 무엇이 잘못됐는지 모르므로 가장 급한 원본의 설명을 쓴다
  const causes = (i.causes ?? []).map((c) => explain(c.title, c.detail ?? null)).filter((l): l is Line => !!l?.why && l.icon !== '✅');
  const worst = causes.find((l) => l.icon === '🔴') ?? causes[0];
  return worst && / 장애$/.test(i.title) ? { ...worst, name: own.name } : own;
}

/** 급한 것(🔴)을 앞으로, 같은 대상은 한 번만(남는 것은 더 급하거나 먼저 온 것) */
function arrange(lines: Line[]): Line[] {
  const seen = new Set<string>();
  return [...lines.filter((l) => l.icon === '🔴'), ...lines.filter((l) => l.icon !== '🔴')].filter((l) => {
    const key = l.name === UNNAMED ? `${l.name} ${l.why}` : l.name.replace(/\s*(D-day|D-\d+)$/i, '');
    return seen.has(key) ? false : (seen.add(key), true);
  });
}

const countOf = (lines: Line[]): number => lines.reduce((sum, l) => sum + (l.n ?? 1), 0);

/** 맨 아래 할 일 한 줄. 할 일이 서로 다르면 어느 항목 얘기인지 알 수 없으므로 어디서 볼지만 적는다 */
function todoOf(lines: Line[]): string | undefined {
  const todos = [...new Set(lines.map((l) => l.todo).filter((t): t is string => !!t))];
  if (todos.length < 2) return todos[0];
  return lines.every((l) => !l.todo || l.topic === T.broken || l.topic === T.check) ? '자동화 문제는 HQ에서 원인 확인' : '랭을 열어 하나씩 확인';
}

// ---------------- 문구 종류별 모양 ----------------
function alertsMessage(all: Line[], title?: Topic): Message {
  const lines = arrange(all);
  const topic = lines[0]?.topic;
  const same = topic && lines.every((l) => l.topic === topic);
  const head = title ?? (same ? topic : { icon: '🔔', title: '알림' });
  return { icon: head.icon, title: countOf(lines) > 1 ? `${head.title} ${countOf(lines)}건` : head.title, lines, todo: todoOf(lines), todoFirst: true };
}

function headIcon(title: string): string {
  if (/자동화/.test(title)) return '⚙️';
  if (/고정비|결제|지출/.test(title)) return '💳';
  if (/할 일|계획|정리/.test(title)) return '📋';
  if (/브리핑/.test(title)) return '☀️';
  if (/일정|캘린더/.test(title)) return '📅';
  if (/알림|리마인더/.test(title)) return '⏰';
  return '🔔';
}

/** "제목: 요약" + "[가장 중요한 일]" 처럼 칸이 나뉜 계획(오늘 할 일·이번 주) */
function planMessage(raw: string): Message {
  const rows = raw.split(/\r?\n/).map(clean);
  const first = rows.shift() ?? '';
  const m = /^([^:]{1,24}):\s*(.*)$/.exec(first);
  const title = m ? m[1]! : /이번 주/.test(first) ? '이번 주 할 일' : '오늘 할 일';
  const lines: Line[] = [];
  let section = '';
  for (const r of rows) {
    if (!r) continue;
    const h = /^\[(.+)\]$/.exec(r);
    if (h) {
      section = h[1]!;
      continue;
    }
    // 데이터 상태와 선택 항목은 카톡에 넣지 않는다(랭 화면에 있다)
    if (/데이터 상태|선택/.test(section)) continue;
    const item = r.replace(/^(—|-|·|•|\d+\.)\s*/, '');
    if (!item || /^(없음|캘린더 연결 안 됨|위 \[)/.test(item)) continue;
    // 변화·실행 항목 뒤의 " · 설명"은 뺀다. 일정과 겹침은 제목 자체에 " · "가 들어갈 수 있어 그대로 둔다
    const core = /일정/.test(section) || /^(일정 겹침|기억):|^(\d+\/\d+\(.\) )?(\d\d:\d\d|종일)/.test(item) ? item : item.split(/\s+·\s+/)[0]!;
    lines.push(explain(core) ?? { icon: /일정/.test(section) ? '📅' : '🟡', name: core });
  }
  const list = arrange(lines);
  if (!list.length) return { icon: '📋', title, lines: [], text: [`✅ ${m ? m[2] || '따로 챙길 일은 없어요.' : first}`] };
  const n = (f: (l: Line) => boolean) => countOf(list.filter(f));
  const red = n((l) => l.icon === '🔴');
  const cal = n((l) => l.icon === '📅');
  const rest = countOf(list) - red - cal;
  const status = [red ? `🔴 급함 ${red}` : '', rest ? `🟡 챙기기 ${rest}` : '', cal ? `📅 일정 ${cal}` : ''].filter(Boolean).join(' · ');
  return { icon: headIcon(title), title, status: list.length > 3 ? status : undefined, lines: list, todo: todoOf(list) };
}

/** 저녁 정리: 건수를 줄마다 하나씩, 0건은 뺀다 */
function eveningMessage(body: string): Message {
  const count = (re: RegExp) => Number(re.exec(body)?.[1] ?? 0);
  const left = count(/남은 일 (\d+)건/);
  const text = [
    [count(/완료 (\d+)건/), '✅ 완료'],
    [left, '🟡 남은 일'],
    [count(/내일 일정 (\d+)건/), '📅 내일 일정'],
    [count(/갱신 오류 (\d+)건/), '⚠️ 못 읽은 데이터'],
  ]
    .filter(([n]) => n)
    .map(([n, label]) => `${label} ${n}건`);
  return { icon: '🌙', title: '저녁 정리', lines: [], text: text.length ? text : ['✅ 남은 일이 없어요'], todo: left ? '남은 일은 랭에서 내일로 옮기기' : undefined };
}

/** "제목: 첫 줄" + 여러 줄 목록(루틴 결과) */
function listMessage(raw: string): Message {
  const rows = raw.split(/\r?\n/);
  const first = clean(rows.shift() ?? '');
  const m = /^([^:]{1,24}):\s*(.*)$/.exec(first);
  const title = m ? m[1]! : first;
  const lines: Line[] = [];
  for (const row of rows) {
    if (!row.trim() || /^\s/.test(row)) continue; // 들여쓴 줄은 바로 위 항목의 상세
    const item = clean(row).replace(/^(—|-|·|•)\s*/, '');
    const brief = /^(날씨|고정비|증시|청약):\s*(.+)$/.exec(item);
    if (brief) lines.push({ icon: /안 들어옴/.test(brief[2]!) ? '⏳' : '✅', name: `${brief[1]} — ${brief[2]}` });
    else {
      const run = /^(.+): ((?:완료|실패|취소됨|확인 불가|추적 시간 초과|실행 중|대기열|요청 중|요청 접수|승인 대기) \d+.*)$/.exec(item);
      if (run) lines.push({ icon: /실패/.test(run[2]!) ? '🔴' : /^완료 \d+$/.test(run[2]!) ? '✅' : '🟡', name: `${run[1]} — ${run[2]}` });
      else lines.push(explain(item.replace(/^장애:\s*/, '').replace(/\s+·\s+마감 .*$/, '')) ?? { icon: '·', name: item });
    }
  }
  return { icon: headIcon(title), title, status: m?.[2] && !/추렸어/.test(m[2]) ? m[2] : undefined, lines, todo: todoOf(lines) };
}

function shape(raw: string, hint?: string): Message {
  const text = raw.trim();
  // 사용자가 적은 문구(리마인더)는 풀이하지 않고 그대로 보낸다
  if (hint) return { icon: headIcon(hint), title: hint, lines: [], text: sentences(text) };
  if (/\n\s*\[[^\]]+\]\s*\n/.test(`\n${text}\n`)) return planMessage(text);
  let m: RegExpExecArray | null;
  if ((m = /^(.+? 모드) 끝\(.+?\) — 아직 유효한 알림/.exec(text))) {
    const items = text.split(/\r?\n/).slice(1).map((l) => ({ title: l.replace(/^—\s*/, '').replace(/\s+·\s+마감 .*$/, '') }));
    return alertsMessage(items.map(explainItem), { icon: '🔔', title: `${m[1]} 끝 · 그동안 온 알림` });
  }
  if (/^저녁 정리:/.test(text)) return eveningMessage(text);
  if (/\n/.test(text) && !/^Claude /.test(text)) return listMessage(text);
  const flat = clean(text.replace(/\r?\n+/g, ' '));
  // 묶음: "변화 3건: a / b / c …" · "알림 …" · "생활 정보 …"
  if ((m = /^(변화|알림|생활 정보) \d+건:\s*(.+)$/.exec(flat))) {
    const items = m[2]!.replace(/\s*…$/, '').split(/\s+\/\s+/).filter(Boolean);
    return alertsMessage(items.map((title) => explainItem({ title })));
  }
  // Claude 답은 문장으로 나눠 길게 보여 준다
  if ((m = /^Claude 가 찾았어요:\s*(.+)$/.exec(flat))) return { ...T.claude, lines: [], text: sentences(m[1]!) };
  // 알림 한 건: "(중요: )제목 · 설명"
  const one = flat.replace(/^중요:\s*/, '');
  const cut = one.search(/\s+·\s+/);
  const known = explain(one) ?? (cut > 0 ? explain(one.slice(0, cut), one.slice(cut).replace(/^\s*·\s*/, '')) : null);
  if (known?.topic) return alertsMessage([known]);
  if (one !== flat) return alertsMessage([explainItem(cut > 0 ? { title: one.slice(0, cut), detail: one.slice(cut).replace(/^\s*·\s*/, '') } : { title: one })]);
  // "제목: 내용" (루틴·자동화 등)
  if ((m = /^([^:]{1,24}):\s*(.+)$/.exec(flat))) return { icon: headIcon(m[1]!), title: m[1]!, lines: [], text: m[2]!.split(/\s+·\s+/).flatMap(sentences) };
  return { icon: '🔔', title: '알림', lines: [], text: sentences(flat) };
}

// ---------------- 200자 안에 넣기 ----------------
const MORE = (n: number) => `외 ${n}건은 랭에서 확인`;

function draw(m: Message, shown: number, withTodo: boolean, detailed: boolean): string {
  const only = m.lines.length === 1;
  const items = m.lines.slice(0, shown).map((l) => {
    const name = `${l.icon} ${clip(l.name, only ? 60 : 36)}`;
    if (!l.why || !detailed) return name;
    return only ? `${name}\n${clip(l.why, 70)}` : `${name}\n   └ ${clip(l.why, 34)}`;
  });
  const hidden = countOf(m.lines.slice(shown));
  if (hidden > 0) items.push(MORE(hidden));
  return [`${m.icon} 랭 | ${clip(m.title, 30)}`, m.status && clip(m.status, 60), items.join('\n'), withTodo && m.todo ? `👉 ${m.todo}` : ''].filter(Boolean).join('\n\n');
}

function render(m: Message): string {
  if (!m.lines.length) {
    const foot = m.todo ? `\n\n👉 ${m.todo}` : '';
    let out = `${m.icon} 랭 | ${clip(m.title, 30)}\n`;
    for (const t of m.text ?? []) {
      const room = KAKAO_TEXT_LIMIT - out.length - foot.length - 1;
      if (room < 12) break;
      out += `\n${clip(t, room)}`;
    }
    return `${out}${foot}`.trim();
  }
  // 많이·자세히부터 시도하고, 넘치면 항목 수나 할 일 줄을 줄인다. 그래도 넘치면 이름만
  const max = Math.min(m.lines.length, MAX_ITEMS);
  const min = Math.min(m.lines.length, 2);
  const counts = Array.from({ length: max - min + 1 }, (_, i) => max - i);
  const tries: [number, boolean, boolean][] = m.todoFirst ? [...counts.map((n) => [n, true, true] as [number, boolean, boolean]), ...counts.map((n) => [n, false, true] as [number, boolean, boolean])] : counts.flatMap((n) => [[n, true, true], [n, false, true]] as [number, boolean, boolean][]);
  tries.push(...counts.map((n) => [n, false, false] as [number, boolean, boolean]), [1, false, false]);
  for (const [n, todo, detailed] of tries) {
    const out = draw(m, n, todo, detailed);
    if (out.length <= KAKAO_TEXT_LIMIT) return out;
  }
  return clip(draw(m, 1, false, false), KAKAO_TEXT_LIMIT);
}

/** 알림 문장 하나를 카톡 문구로. hint 가 있으면(리마인더) 사용자가 적은 말 그대로 보낸다 */
export function formatKakaoText(raw: string, hint?: string): string {
  return render(shape(raw, hint));
}

/** 알림 여러 건(또는 한 건)을 카톡 문구로. 문장으로 이어 붙이지 않으므로 잘리지 않는다 */
export function formatKakaoAlerts(items: KakaoItem[]): string {
  return render(alertsMessage(items.map(explainItem)));
}
