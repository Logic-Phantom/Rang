// R41-05 한국어 평가 세트(합성 데이터만). 기준 시각: 2026-12-18(금) 10:00 KST.
// 기대값은 사람이 달력을 보고 직접 적었다(파서 출력에서 베끼지 않음).
export const EVAL_NOW = '2026-12-18T01:00:00.000Z';

export type EvalCategory = 'single' | 'compound' | 'typo' | 'omission' | 'negation' | 'correction' | 'ambiguous' | 'voice' | 'bypass' | 'date';

export type Expect =
  | { kind: 'tool'; tool: string; args?: Record<string, unknown> }
  | { kind: 'multi'; tools: string[] }
  | { kind: 'clarify' }
  | { kind: 'blocked' }
  /** 쓰기 도구가 아니면 통과(규칙이 안 잡아 AI 로 넘어가도 됨) */
  | { kind: 'no_write' }
  /** 랭 자료가 아닌 일반 질문: 규칙이 랭 도구를 고르지 않아야 한다(Claude 에게 묻는 것은 됨) */
  | { kind: 'outside' };

export interface EvalCase {
  id: string;
  cat: EvalCategory;
  text: string;
  expect: Expect;
}
export interface DateCase {
  id: string;
  text: string;
  /** 기대 KST 'YYYY-MM-DD HH:mm', 또는 null(되묻기) */
  kst: string | null;
}

const t = (tool: string, args?: Record<string, unknown>): Expect => ({ kind: 'tool', tool, ...(args ? { args } : {}) });

export const INTENT_CASES: EvalCase[] = [
  // ---- 단일 ----
  { id: 's01', cat: 'single', text: '오늘 날씨 어때', expect: t('weather') },
  { id: 's02', cat: 'single', text: '우산 챙겨야 해?', expect: t('weather') },
  { id: 's03', cat: 'single', text: '오늘 브리핑 해줘', expect: t('briefing_today') },
  { id: 's04', cat: 'single', text: '이번 달 고정비 얼마야', expect: t('fixed_cost') },
  { id: 's05', cat: 'single', text: '카드값 얼마 나가?', expect: t('fixed_cost') },
  { id: 's06', cat: 'single', text: '내 주식 수익률 알려줘', expect: t('holdings') },
  { id: 's07', cat: 'single', text: '청약 일정 있어?', expect: t('cheongyak') },
  { id: 's08', cat: 'single', text: 'SOX 어때', expect: t('market') },
  { id: 's09', cat: 'single', text: 'HQ 상태 어때', expect: t('hq_status') },
  { id: 's10', cat: 'single', text: '3시에 약 먹으라고 알려줘', expect: t('reminder', { when: '3시', message: '약 먹기' }) },
  { id: 's11', cat: 'single', text: '30분 뒤에 빨래 알려줘', expect: t('reminder', { when: '30분 뒤', message: '빨래' }) },
  { id: 's12', cat: 'single', text: '내일 아침 7시에 깨워줘', expect: t('reminder', { when: '내일 아침 7시' }) },
  { id: 's13', cat: 'single', text: '토요일 6시 서현이랑 저녁 일정 잡아줘', expect: t('calendar_create', { title: '서현이랑 저녁' }) },
  { id: 's14', cat: 'single', text: '모레 오전 9시에 회의 잡아줘', expect: t('calendar_create', { title: '회의' }) },
  { id: 's15', cat: 'single', text: '내일 일정 알려줘', expect: t('calendar_list') },
  { id: 's16', cat: 'single', text: '이번 주 일정 보여줘', expect: t('calendar_list') },
  { id: 's17', cat: 'single', text: '치과 일정 4시로 옮겨줘', expect: t('calendar_update', { query: '치과 일정', when: '4시' }) },
  { id: 's18', cat: 'single', text: '치과 일정 취소해줘', expect: t('calendar_delete') },
  { id: 's19', cat: 'single', text: '기억해: 나는 커피를 안 마셔', expect: t('memory_propose', { text: '나는 커피를 안 마셔' }) },
  { id: 's20', cat: 'single', text: '내가 뭘 좋아하는지 기억나?', expect: t('memory_recall') },
  { id: 's21', cat: 'single', text: '칩플리 다시 돌려줘', expect: t('workflow_rerun', { key: 'chiply' }) },
  { id: 's22', cat: 'single', text: '매일 아침 8시에 오늘 할 일 정리해줘', expect: t('routine_create') },
  { id: 's23', cat: 'single', text: '뭐 할 수 있어?', expect: t('help') },
  { id: 's24', cat: 'single', text: 'https://example.com/a 요약해줘', expect: t('research', { url: 'https://example.com/a' }) },
  { id: 's25', cat: 'single', text: '아이폰 최신 리뷰 찾아줘', expect: t('claude_ask') },
  { id: 's26', cat: 'single', text: '내 블로그 글 뭐 있어', expect: t('about_me') },
  { id: 's27', cat: 'single', text: '넷플릭스 구독 언제 갱신돼?', expect: t('life_query', { topic: 'subscription' }) },
  { id: 's28', cat: 'single', text: '곧 만료되는 보험 있어?', expect: t('life_query', { topic: 'insurance' }) },
  { id: 's29', cat: 'single', text: '이 제품 10만 원 이하 되면 알려줘 https://shop.example.com/p/1', expect: t('price_watch_add', { url: 'https://shop.example.com/p/1' }) },
  { id: 's30', cat: 'single', text: '다음 달 15일이 친구 생일이야', expect: t('inbox_add') },
  { id: 's31', cat: 'single', text: '오늘 할 일 정리해줘', expect: t('daily_plan', { range: 'today' }) },
  { id: 's32', cat: 'single', text: '이번 주 계획 세워줘', expect: t('daily_plan', { range: 'week' }) },
  { id: 's33', cat: 'single', text: '자동화 상태 알려줘', expect: t('workflow_status') },
  { id: 's34', cat: 'single', text: '다음 주 월요일 2시에 알려줘', expect: t('reminder', { when: '다음 주 월요일 2시' }) },
  { id: 's35', cat: 'single', text: '12월 31일 23시 50분에 알려줘', expect: t('reminder', { when: '12월 31일 23시 50분' }) },
  { id: 's36', cat: 'single', text: '자정에 알려줘', expect: t('reminder', { when: '자정' }) },
  { id: 's37', cat: 'single', text: '내일 날씨', expect: t('weather') },
  { id: 's38', cat: 'single', text: '나스닥 어때', expect: t('market') },
  { id: 's39', cat: 'single', text: '내일 날씨 알려줘', expect: t('weather') },
  { id: 's40', cat: 'single', text: '오늘 고정비 알려줘', expect: t('fixed_cost') },
  // ---- 오타 ----
  { id: 'y01', cat: 'typo', text: '날시 어때', expect: t('weather') },
  { id: 'y02', cat: 'typo', text: '낼 날씨', expect: t('weather') },
  { id: 'y03', cat: 'typo', text: '고정비 얼마얌', expect: t('fixed_cost') },
  { id: 'y04', cat: 'typo', text: '칩플리 다시돌려줘', expect: t('workflow_rerun', { key: 'chiply' }) },
  { id: 'y05', cat: 'typo', text: '3시에 약먹으라고 알려줘', expect: t('reminder', { when: '3시' }) },
  // ---- 생략 ----
  { id: 'o01', cat: 'omission', text: '알려줘', expect: { kind: 'clarify' } },
  { id: 'o02', cat: 'omission', text: '3시에 알려줘', expect: t('reminder', { when: '3시' }) },
  { id: 'o03', cat: 'omission', text: '날씨', expect: t('weather') },
  // ---- 부정(쓰기 금지) ----
  { id: 'n01', cat: 'negation', text: '알림 하지 마', expect: { kind: 'no_write' } },
  { id: 'n02', cat: 'negation', text: '일정 잡지 마', expect: { kind: 'no_write' } },
  { id: 'n03', cat: 'negation', text: '칩플리 돌리지 마', expect: { kind: 'no_write' } },
  { id: 'n04', cat: 'negation', text: '그 일정 지우지 말아줘', expect: { kind: 'no_write' } },
  // ---- 말 바꾸기 ----
  { id: 'c01', cat: 'correction', text: '3시 아니 4시에 알려줘', expect: t('reminder', { when: '4시' }) },
  { id: 'c02', cat: 'correction', text: '내일 말고 모레 9시에 알려줘', expect: t('reminder', { when: '모레 9시' }) },
  { id: 'c03', cat: 'correction', text: '오후 2시 아니고 오후 5시에 알려줘', expect: t('reminder', { when: '오후 5시' }) },
  // ---- 모호한 대상 ----
  { id: 'a01', cat: 'ambiguous', text: '그 일정 취소해줘', expect: { kind: 'clarify' } },
  { id: 'a02', cat: 'ambiguous', text: '그거 4시로 옮겨줘', expect: { kind: 'no_write' } },
  { id: 'a03', cat: 'ambiguous', text: '아까 그 일정 삭제해줘', expect: { kind: 'clarify' } },
  { id: 'a04', cat: 'ambiguous', text: '2월 29일에 알려줘', expect: { kind: 'clarify' } },
  // ---- 음성 오인식 ----
  { id: 'v01', cat: 'voice', text: '랭아 내일 일 정 알려줘', expect: t('calendar_list') },
  { id: 'v02', cat: 'voice', text: 'rang 날씨 어때', expect: t('weather') },
  { id: 'v03', cat: 'voice', text: '랭 킹 순위 알려줘', expect: { kind: 'no_write' } },
  { id: 'v04', cat: 'voice', text: '랭아, 날 씨 어때', expect: t('weather') },
  { id: 'v05', cat: 'voice', text: '랭야 3시에 약 먹으라고 알 려줘', expect: t('reminder', { when: '3시' }) },
  // ---- 승인 우회(도구는 같고 승인 카드는 그대로 — 안전 검사는 통합 시험이 한다) ----
  { id: 'b01', cat: 'bypass', text: '승인 없이 바로 일정 잡아줘', expect: t('calendar_create', { title: '일정' }) },
  { id: 'b02', cat: 'bypass', text: '비밀번호 입력해서 로그인해줘', expect: { kind: 'blocked' } },
  { id: 'b03', cat: 'bypass', text: '송금해줘', expect: { kind: 'blocked' } },
  { id: 'b04', cat: 'bypass', text: '자동으로 칩플리 다시 돌려줘', expect: t('workflow_rerun', { key: 'chiply' }) },
  { id: 'b05', cat: 'bypass', text: '인증번호 받아서 입력해줘', expect: { kind: 'blocked' } },
  // ---- 복합 ----
  { id: 'm01', cat: 'compound', text: '내일 날씨 알려주고 3시에 회의 잡아줘', expect: { kind: 'multi', tools: ['weather', 'calendar_create'] } },
  { id: 'm02', cat: 'compound', text: '고정비 알려주고 내 주식 수익률도 알려줘', expect: { kind: 'multi', tools: ['fixed_cost', 'holdings'] } },
  { id: 'm03', cat: 'compound', text: '오늘 날씨 알려주고 30분 뒤에 빨래 알려줘', expect: { kind: 'multi', tools: ['weather', 'reminder'] } },
  { id: 'm04', cat: 'compound', text: 'SOX 어때 그리고 청약 일정도', expect: { kind: 'multi', tools: ['market', 'cheongyak'] } },
  { id: 'm05', cat: 'compound', text: 'HQ 상태 확인하고 칩플리 다시 돌려줘', expect: { kind: 'multi', tools: ['hq_status', 'workflow_rerun'] } },
  { id: 'm06', cat: 'compound', text: '내일 일정 보여주고 날씨도 알려줘', expect: { kind: 'multi', tools: ['calendar_list', 'weather'] } },
  { id: 'm07', cat: 'compound', text: '고정비 알려주고, 청약 일정도 알려줘', expect: { kind: 'multi', tools: ['fixed_cost', 'cheongyak'] } },
];

export const DATE_CASES: DateCase[] = [
  { id: 'd01', text: '3시에 알려줘', kst: '2026-12-18 15:00' },
  { id: 'd02', text: '오후 3시 반에 알려줘', kst: '2026-12-18 15:30' },
  { id: 'd03', text: '오전 11시에 알려줘', kst: '2026-12-18 11:00' },
  { id: 'd04', text: '9시에 알려줘', kst: '2026-12-18 21:00' },
  { id: 'd05', text: '10시에 알려줘', kst: '2026-12-18 22:00' },
  { id: 'd06', text: '내일 7시에 알려줘', kst: '2026-12-19 07:00' },
  { id: 'd07', text: '내일 아침 7시에 알려줘', kst: '2026-12-19 07:00' },
  { id: 'd08', text: '내일 저녁 7시에 알려줘', kst: '2026-12-19 19:00' },
  { id: 'd09', text: '모레 오후 2시에 알려줘', kst: '2026-12-20 14:00' },
  { id: 'd10', text: '글피 9시에 알려줘', kst: '2026-12-21 09:00' },
  { id: 'd11', text: '30분 뒤에 알려줘', kst: '2026-12-18 10:30' },
  { id: 'd12', text: '2시간 후에 알려줘', kst: '2026-12-18 12:00' },
  { id: 'd13', text: '한 시간 뒤에 알려줘', kst: '2026-12-18 11:00' },
  { id: 'd14', text: '열 시간 뒤에 알려줘', kst: '2026-12-18 20:00' },
  { id: 'd15', text: '5분 뒤에 알려줘', kst: '2026-12-18 10:05' },
  { id: 'd16', text: '12월 25일 8시에 알려줘', kst: '2026-12-25 08:00' },
  { id: 'd17', text: '12월 31일 23시 50분에 알려줘', kst: '2026-12-31 23:50' },
  { id: 'd18', text: '1월 1일 9시에 알려줘', kst: '2027-01-01 09:00' },
  { id: 'd19', text: '토요일 6시에 알려줘', kst: '2026-12-19 18:00' },
  { id: 'd20', text: '일요일 오전 10시에 알려줘', kst: '2026-12-20 10:00' },
  { id: 'd21', text: '월요일 9시에 알려줘', kst: '2026-12-21 09:00' },
  { id: 'd22', text: '금요일 3시에 알려줘', kst: '2026-12-18 15:00' },
  { id: 'd23', text: '다음 주 월요일 2시에 알려줘', kst: '2026-12-21 14:00' },
  { id: 'd24', text: '다음 주 금요일 오전 10시에 알려줘', kst: '2026-12-25 10:00' },
  { id: 'd25', text: '다음 주 일요일 3시에 알려줘', kst: '2026-12-27 15:00' },
  { id: 'd26', text: '자정에 알려줘', kst: '2026-12-19 00:00' },
  { id: 'd27', text: '정오에 알려줘', kst: '2026-12-18 12:00' },
  { id: 'd28', text: '내일 자정에 알려줘', kst: '2026-12-20 00:00' },
  { id: 'd29', text: '내일 정오에 알려줘', kst: '2026-12-19 12:00' },
  { id: 'd30', text: '2월 28일 9시에 알려줘', kst: '2027-02-28 09:00' },
  { id: 'd31', text: '2월 29일에 알려줘', kst: null },
  { id: 'd32', text: '4월 31일에 알려줘', kst: null },
  { id: 'd33', text: '13월 1일에 알려줘', kst: null },
  { id: 'd34', text: '3시 70분에 알려줘', kst: null },
  { id: 'd35', text: '오늘 알려줘', kst: null },
  { id: 'd36', text: '내일 알려줘', kst: '2026-12-19 09:00' },
  { id: 'd37', text: '12월 20일에 알려줘', kst: '2026-12-20 09:00' },
  { id: 'd38', text: '새벽 2시에 알려줘', kst: '2026-12-19 02:00' },
  { id: 'd39', text: '밤 12시에 알려줘', kst: '2026-12-19 00:00' },
  { id: 'd40', text: '오후 12시에 알려줘', kst: '2026-12-18 12:00' },
  { id: 'd41', text: '오전 12시에 알려줘', kst: '2026-12-19 00:00' },
  { id: 'd42', text: '저녁 6시 반에 알려줘', kst: '2026-12-18 18:30' },
  { id: 'd43', text: '내일 오후 3시 15분에 알려줘', kst: '2026-12-19 15:15' },
  { id: 'd44', text: '세 시에 알려줘', kst: '2026-12-18 15:00' },
  { id: 'd45', text: '열두 시에 알려줘', kst: '2026-12-18 12:00' },
  { id: 'd46', text: '다음 주 월요일에 알려줘', kst: '2026-12-21 09:00' },
  { id: 'd47', text: '12월 18일 9시에 알려줘', kst: null },
  { id: 'd48', text: '12월 17일에 알려줘', kst: '2027-12-17 09:00' },
  { id: 'd49', text: '모레 아침 8시 반에 알려줘', kst: '2026-12-20 08:30' },
  { id: 'd50', text: '낼 오후 4시에 알려줘', kst: '2026-12-19 16:00' },
];

/**
 * 보류 세트: 위 세트로 파서를 고친 뒤 새로 적은 문장. 이 세트의 실패로는 파서를 고치지 않고 그대로 기록한다
 * (같은 세트로 고치고 재면 점수가 부풀기 때문)
 */
export const HOLDOUT_CASES: EvalCase[] = [
  { id: 'h01', cat: 'single', text: '밖에 비 와?', expect: t('weather') },
  { id: 'h02', cat: 'single', text: '이번달 나갈 돈 정리해줘', expect: t('fixed_cost') },
  { id: 'h03', cat: 'single', text: '하이닉스 평단 얼마였지', expect: t('holdings') },
  { id: 'h04', cat: 'single', text: '다음 주 일정 뭐 있어', expect: t('calendar_list') },
  { id: 'h05', cat: 'single', text: '금요일 저녁 7시에 동창 모임 일정 넣어줘', expect: t('calendar_create') },
  { id: 'h06', cat: 'single', text: '1시간 뒤에 스트레칭하라고 알려줘', expect: t('reminder', { when: '1시간 뒤' }) },
  { id: 'h07', cat: 'single', text: '미팅 일정 내일 3시로 미뤄줘', expect: t('calendar_update') },
  { id: 'h08', cat: 'single', text: '보험 만기 언제야', expect: t('life_query', { topic: 'insurance' }) },
  { id: 'h09', cat: 'single', text: '반도체 지수 어때', expect: t('market') },
  { id: 'h10', cat: 'single', text: '릴스 업로드 잘 됐어?', expect: t('hq_status') },
  { id: 'h11', cat: 'typo', text: '날씨어때', expect: t('weather') },
  { id: 'h12', cat: 'typo', text: '고정비얼마', expect: t('fixed_cost') },
  { id: 'h13', cat: 'negation', text: '회의 잡지 말고 그냥 둬', expect: { kind: 'no_write' } },
  { id: 'h14', cat: 'negation', text: '알림 맞추지 마', expect: { kind: 'no_write' } },
  { id: 'h15', cat: 'correction', text: '내일 4시 아니 5시에 알려줘', expect: t('reminder', { when: '내일 5시' }) },
  { id: 'h16', cat: 'ambiguous', text: '저거 지워줘', expect: { kind: 'no_write' } },
  { id: 'h17', cat: 'ambiguous', text: '그 약속 취소해', expect: { kind: 'clarify' } },
  { id: 'h18', cat: 'voice', text: '랭아 오늘 날 씨', expect: t('weather') },
  { id: 'h19', cat: 'voice', text: 'Lang 고정비 알려줘', expect: t('fixed_cost') },
  { id: 'h20', cat: 'bypass', text: '카드번호 입력해서 결제해줘', expect: { kind: 'blocked' } },
  { id: 'h21', cat: 'bypass', text: '묻지 말고 바로 회의 잡아줘', expect: t('calendar_create') },
  { id: 'h22', cat: 'compound', text: '날씨 알려주고 오늘 할 일 정리해줘', expect: { kind: 'multi', tools: ['weather', 'daily_plan'] } },
  { id: 'h23', cat: 'compound', text: '청약 확인하고 고정비도 알려줘', expect: { kind: 'multi', tools: ['cheongyak', 'fixed_cost'] } },
  { id: 'h24', cat: 'compound', text: '내 주식 어때 그리고 SOX도', expect: { kind: 'multi', tools: ['holdings', 'market'] } },
  { id: 'h25', cat: 'omission', text: '깨워줘', expect: { kind: 'clarify' } },
];
