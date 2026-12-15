// 화면 문구는 모두 여기 한 곳에 둔다. 화면 코드에 문장을 직접 쓰지 않는다.
// 톤: 짧고 정확한 존댓말. 감탄사·이모지·들뜬 말투 없음.
// 영문은 상태 표시와 모노 라벨에만 쓴다(이유: docs/DESIGN_CHECK.md). 영문 상태에는 스크린리더용 한국어 라벨을 함께 둔다.
import type { FaceState } from '@shared/types';

export const COPY = {
  brand: { word: 'RANG', name: '랭', tagline: '당신을 아는 비서.', version: 'v0.2 · 개인 전용', credit: '© 머리 스캔 CC BY 3.0' },

  state: {
    idle: 'IDLE',
    listening: 'LISTENING',
    thinking: 'THINKING',
    working: 'RUNNING',
    speaking: 'SPEAKING',
    alert: 'CHECK',
  } satisfies Record<FaceState, string>,
  stateSr: {
    idle: '대기 중',
    listening: '듣는 중',
    thinking: '생각 중',
    working: '작업 중',
    speaking: '말하는 중',
    alert: '확인이 필요합니다',
  } satisfies Record<FaceState, string>,
  standby: 'SYSTEM · STANDBY',

  nav: {
    label: '주 메뉴',
    console: '콘솔',
    tasks: '작업함',
    memory: '기억',
    settings: '설정',
    open: '메뉴 열기',
    close: '메뉴 닫기',
    home: '랭 콘솔로',
  },
  eco: { tag: 'ECO', tip: '절약 모드: AI 호출 한도에 가까워 규칙 기반 응답을 먼저 씁니다.' },
  demo: { tag: 'DEMO', tip: '데모 데이터로 보고 있습니다.' },

  login: {
    form: '로그인',
    password: 'PASSWORD',
    remember: '이 기기에서 90일 유지',
    submit: '들어가기 →',
    needPassword: '비밀번호를 입력하세요.',
    checking: '확인하고 있습니다.',
    demo: 'DEMO · 로컬 비밀번호 demo',
  },

  greeting(hourKst: number) {
    if (hourKst >= 5 && hourKst < 11) return '좋은 아침입니다.';
    if (hourKst >= 11 && hourKst < 17) return '좋은 오후입니다.';
    if (hourKst >= 17 && hourKst < 22) return '좋은 저녁입니다.';
    return '늦은 밤입니다.';
  },
  /** 인사 둘째 줄: 실제 데이터에서 가장 중요한 것 하나. 데이터가 없으면 꾸며 내지 않는다 */
  headline(d: { alerts: number; approvals: number; readoutsOk: number; readoutsTotal: number }) {
    if (d.alerts > 0) return `확인할 알림이 ${d.alerts}개 있어요.`;
    if (d.approvals > 0) return `승인을 기다리는 일이 ${d.approvals}개 있어요.`;
    if (d.readoutsTotal === 0 || d.readoutsOk === 0) return '오늘 데이터를 아직 받지 못했어요.';
    return `오늘 데이터 ${d.readoutsOk}개를 받았어요. 문제는 없습니다.`;
  },
  readoutState: { ok: '오늘', stale: '지난 값', missing: '없음' } as const,

  chat: {
    panel: '랭과 대화',
    log: '대화 기록',
    ask: '랭에게 묻기',
    askListening: '듣고 있어요',
    send: '보내기',
    mic: '누르고 있는 동안 말하기',
    sheetOpen: '대화 펼치기',
    sheetClose: '대화 접기',
    examplesTitle: 'TRY',
    examples: ['오늘 뭐 챙겨야 해?', '고정비 왜 늘었어?', '내일 7시에 우산 챙기라고 알려줘'],
    me: 'YOU',
    rang: 'RANG',
    pending: '응답 중',
    noWake: '이 브라우저는 호출어 듣기를 지원하지 않습니다. 마이크 버튼을 누르고 말하세요.',
    readouts: '오늘 판독값',
    sources: '근거',
    running: (tool: string) => `RUNNING · ${tool}`,
  },

  approval: {
    band: (risk: string) => `APPROVAL REQUIRED · ${risk}`,
    label: '승인 요청',
    what: '무엇을',
    where: '어디에',
    undo: '되돌리기',
    approve: '승인',
    edit: '수정',
    reject: '거절',
    approved: '승인했습니다.',
    rejected: '거절했습니다.',
  },
  memoryCard: { title: '이렇게 기억할까요?', save: '기억', skip: '아니요', saved: '기억했습니다.', skipped: '기억하지 않았습니다.', label: '기억 확인', input: '기억할 내용' },
  handoff: { title: (t: string) => `HANDOFF · ${t}`, body: '랭은 이 일을 직접 하지 않습니다. 아래 순서대로 직접 진행하세요.' },

  tasks: {
    title: '작업함',
    waiting: 'WAITING FOR YOU',
    running: 'IN PROGRESS',
    done: 'DONE',
    empty: '아직 맡긴 일이 없습니다.',
    emptySection: '없음',
    loading: '불러오고 있습니다.',
    cancel: '취소',
    due: (t: string) => `예정 ${t}`,
    timeline: '진행 기록',
  },

  memory: {
    title: '기억',
    lead: '내가 말했거나 확인한 것만 남습니다. 추측·감정 판단·계좌번호·비밀번호는 저장하지 않습니다.',
    all: '전체',
    kind: 'KIND',
    text: 'NEW MEMORY',
    placeholder: '예: 커피는 디카페인',
    add: '기억하기',
    needText: '기억할 내용을 입력하세요.',
    empty: '아직 기억한 것이 없습니다.',
    emptyKind: '이 종류로 기억한 것이 없습니다.',
    pin: '고정',
    unpin: '고정 해제',
    edit: '수정',
    save: '저장',
    remove: '삭제',
    confirm: '완전히 지울까요? 되돌릴 수 없습니다.',
    confirmYes: '지우기',
    confirmNo: '그대로 두기',
    said: '내가 말함',
    confirmed: '내가 확인함',
    pinned: 'PINNED',
  },

  settings: {
    title: '설정',
    saved: '저장했습니다.',
    sections: {
      voice: '말투',
      sound: '음성',
      face: '두상',
      push: '알림',
      holdings: '보유 종목',
      account: '계정',
      credits: '만든 사람들',
    },
    honorific: 'HONORIFIC',
    honorificHint: '비워 두면 호칭 없이 부릅니다.',
    formal: '존댓말',
    casual: '반말',
    wake: '호출어 “랭” 듣기',
    wakeHint: '앱이 열려 있을 때만 듣습니다. 마이크를 계속 쓰므로 배터리를 더 씁니다.',
    tts: '음성으로 물으면 소리 내어 답하기',
    thinkingStyle: '생각 중 표현',
    modes: { mixed: '혼합', ascii: '글자', dither: '디더' },
    glyphs: { latin: '라틴 기호', hangul: '한글 자모' },
    pushState: (s: string) => `웹 푸시 · ${s}`,
    pushIos: '아이폰은 사파리에서 “홈 화면에 추가”한 앱에서만 알림을 받을 수 있습니다.',
    pushOn: '켜기',
    pushOff: '끄기',
    kakaoState: (s: string) => `카카오톡 · ${s}`,
    kakaoOn: '연결됨',
    kakaoOff: '연결 안 됨',
    kakaoLead: '리마인더가 울리면 카카오톡 “나에게 보내기”로도 알립니다.',
    kakaoUntil: (d: string) => `${d}까지 연결이 유지됩니다. 그 전에 한 번이라도 보내면 자동으로 늘어납니다.`,
    kakaoError: (at: string, code: string) => `마지막 발송 실패 · ${at} · ${code}`,
    kakaoScope: '카카오톡 메시지 권한이 빠졌습니다. 다시 연결하고 동의 화면에서 “카카오톡 메시지 전송”에 체크하세요.',
    kakaoConnect: '연결',
    kakaoReconnect: '다시 연결',
    checking: '확인 중',
    holdingsLead: '암호화(AES-256-GCM)해 저장합니다. AI 공급자에게는 수량·평단 원값 대신 자리표시자만 보냅니다.',
    holdingFields: { code: 'CODE', name: 'NAME', qty: 'QTY', avg: 'AVG (원)' },
    holdingAdd: '추가',
    holdingNeed: '네 칸을 모두 채우세요.',
    holdingLine: (qty: string, avg: string) => `${qty}주 · 평단 ${avg}원`,
    remove: '삭제',
    logout: '로그아웃',
    logoutAll: '모든 기기 로그아웃',
    logoutAllConfirm: '모든 기기에서 로그아웃할까요?',
    credits: [
      { what: '머리 스캔', who: 'Lee Perry-Smith, “Infinite, 3D Head Scan”', license: 'CC BY 3.0', href: 'https://creativecommons.org/licenses/by/3.0/' },
      { what: '3D 렌더링', who: 'three.js', license: 'MIT', href: 'https://github.com/mrdoob/three.js' },
      { what: '글꼴', who: 'Pretendard (길형진)', license: 'SIL OFL 1.1', href: 'https://github.com/orioncactus/pretendard' },
      { what: '고정폭 글꼴', who: 'JetBrains Mono', license: 'SIL OFL 1.1', href: 'https://github.com/JetBrains/JetBrainsMono' },
    ],
  },

  offline: { title: '연결 끊김', retry: '다시 시도' },
  inApp: '카카오톡·인스타그램 안의 브라우저에서는 음성과 알림이 동작하지 않습니다. 오른쪽 위 메뉴에서 다른 브라우저로 열기를 누르세요.',
} as const;
