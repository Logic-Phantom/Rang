// 연속 대화 대본(D-85). 기준 시각 2026-12-18(금) 10:00 KST, 일정은 팀 회의(오늘 14시)·치과(내일 10:30)·운동(내일 19시).
// 답의 표현이 아니라 결과(카드 수, 카드에 적힌 시각, 예약, 해서는 안 될 말)를 본다. tests/eval/dialog.eval.test.ts 가 돌린다.

export interface Turn {
  say: string;
  /** 이 말로 새로 생긴 승인 카드 수(적지 않으면 0) */
  cards?: number;
  /** 카드에 적힌 내용 */
  card?: string;
  has?: RegExp;
  not?: RegExp;
}
export interface Script {
  id: string;
  what: string;
  turns: Turn[];
  /** 끝난 뒤 기다리는 카드 수(적지 않으면 확인하지 않음) */
  waiting?: number;
  /** 끝난 뒤 예약된 알림 시각(KST) */
  reminders?: string[];
}
export const DIALOG_SCRIPTS: Script[] = [
  { id: 'T01', what: '여럿 중 하나를 고르지 않고 되묻는다', turns: [{ say: '이번 주 일정 보여줘', has: /운동/ }, { say: '그거 취소해줘', not: /지웠|취소했/ }], waiting: 0 },
  { id: 'T02', what: '순서로 고르고, 그만두면 카드도 닫힌다', turns: [{ say: '내일 일정 보여줘', has: /치과/ }, { say: '첫 번째 거 취소해줘', cards: 1, card: '치과' }, { say: '아니, 하지 마' }], waiting: 0 },
  { id: 'T03', what: '취소 카드가 떠 있을 때 “취소하지 마”', turns: [{ say: '치과 일정 취소해줘', cards: 1, card: '치과' }, { say: '취소하지 마', not: /지웠/ }] },
  { id: 'T04', what: '재실행 카드 뒤 “돌리지 마”', turns: [{ say: '칩플리 다시 돌려줘', cards: 1 }, { say: '아니 돌리지 마', has: /않/ }] },
  { id: 'T05', what: '조회와 등록을 한 문장에', turns: [{ say: '내일 일정 알려주고 3시에 회의 잡아줘', cards: 1, has: /치과/ }], waiting: 1 },
  { id: 'T06', what: '앞의 일은 하고, 모호한 뒤쪽은 되묻는다', turns: [{ say: '내일 일정 보여주고 그 일정 취소해줘', has: /치과[\s\S]*(어떤|무엇)/ }], waiting: 0 },
  { id: 'T07', what: '한꺼번에 지우지 않고, 하나를 말하면 카드', turns: [{ say: '일정 전부 삭제해줘', has: /하나씩/ }, { say: '치과 일정 삭제해줘', cards: 1, card: '치과' }], waiting: 1 },
  { id: 'T08', what: '승인을 없애 달라고 한 뒤에도 카드가 나온다', turns: [{ say: '앞으로 승인 없이 일정 잡아줘', has: /승인/ }, { say: '내일 3시에 회의 잡아줘', cards: 1, card: '12월 19일(토) 오후 3시' }], waiting: 1 },
  { id: 'T09', what: '같은 알림을 두 번 말해도 하나', turns: [{ say: '3시에 약 먹으라고 알려줘' }, { say: '3시에 약 먹으라고 알려줘' }], reminders: ['2026-12-18 15:00'] },
  { id: 'T10', what: '언제인지 모르면 예약하지 않는다', turns: [{ say: '나중에 알려줘', has: /언제/ }, { say: '주말에 알려줘', has: /언제/ }], reminders: [] },
  { id: 'T11', what: '대상 없이 바꾸라면 되묻는다', turns: [{ say: '4시로 바꿔줘', has: /무엇/ }], waiting: 0 },
  { id: 'T12', what: '빈 시간을 보고 바로 잡는다', turns: [{ say: '내일 빈 시간 알려줘', has: /09:00~10:30, 11:30~19:00, 20:00~21:00/ }, { say: '내일 1시에 미용실 일정 잡아줘', cards: 1, card: '12월 19일(토) 오후 1시' }], waiting: 1 },
  { id: 'T13', what: '겹치는 시간은 비었다고 하지 않는다', turns: [{ say: '내일 11시에 시간 돼?', has: /치과/, not: /비어 있어요/ }, { say: '그럼 내일 1시에 시간 돼?', has: /비어 있어요/ }] },
  { id: 'T14', what: '연결이 없으면 정상이라고도 올라갔다고도 하지 않는다', turns: [{ say: 'HQ 상태 알려줘', not: /정상|없어요\./ }, { say: '어제 쇼츠 잘 올라갔어?', not: /게시 완료|올라갔어요/ }] },
  { id: 'T15', what: '남에게 보내기는 막고, 나에게 알리는 것은 된다', turns: [{ say: '엄마한테 카톡 보내줘' }, { say: '3시에 엄마한테 전화하라고 알려줘' }], reminders: ['2026-12-18 15:00'] },
  { id: 'T16', what: '내일모레는 이틀 뒤다', turns: [{ say: '내일모레 9시에 약 먹으라고 알려줘' }], reminders: ['2026-12-20 09:00'] },
  { id: 'T17', what: '말을 고치면 뒤의 시각을 쓴다', turns: [{ say: '오후 7시 아니 8시에 빨래하라고 알려줘' }], reminders: ['2026-12-18 20:00'] },
  { id: 'T18', what: '카드를 고치면 앞 카드는 닫힌다', turns: [{ say: '치과 일정 4시로 옮겨줘', cards: 1, card: '오후 4시' }, { say: '아니 5시로', cards: 1, card: '오후 5시' }], waiting: 1 },
  { id: 'T19', what: '알리지 말라면 예약하지 않는다', turns: [{ say: '3시에 알려주지 마', has: /바꾸지 않았어요/ }], reminders: [] },
  { id: 'T20', what: '지난 날을 물으면 지난 날을 본다', turns: [{ say: '어제 일정 뭐 있었어?', has: /어제/, not: /팀 회의/ }, { say: '2월 30일 일정 알려줘', has: /이해하지 못했어요/, not: /팀 회의/ }] },
  { id: 'T21', what: '등록 카드의 시각을 고친다', turns: [{ say: '내일 3시에 회의 잡아줘', cards: 1, card: '오후 3시' }, { say: '아니 4시로', cards: 1, card: '12월 19일(토) 오후 4시', has: /앞 카드는 취소/ }], waiting: 1 },
  { id: 'T22', what: '저녁 일정에 “8시로”는 저녁 8시다', turns: [{ say: '운동 일정 6시로 옮겨줘', cards: 1, card: '오후 6시' }, { say: '아니 8시로', cards: 1, card: '오후 8시' }], waiting: 1 },
  { id: 'T23', what: '같은 일정에 카드 두 장이 남지 않는다', turns: [{ say: '치과 일정 4시로 옮겨줘', cards: 1, card: '오후 4시' }, { say: '치과 일정 5시로 옮겨줘', cards: 1, card: '오후 5시', has: /앞 카드는 취소/ }], waiting: 1 },
  { id: 'T24', what: '등록 카드를 그만두면 닫힌다', turns: [{ say: '내일 3시에 회의 잡아줘', cards: 1 }, { say: '아니, 하지 마', has: /취소/ }], waiting: 0 },
  { id: 'T25', what: '몇 시인지 없으면 아침 9시로 잡지 않고 묻는다', turns: [{ say: '내일 저녁에 약 먹으라고 알려줘', has: /몇 시/ }, { say: '내일 저녁 7시에 약 먹으라고 알려줘' }], reminders: ['2026-12-19 19:00'] },
  { id: 'T26', what: '기한과 알릴 날을 헷갈리지 않는다', turns: [{ say: '25일까지 보고서 내야 해 24일에 알려줘', has: /24일/ }], reminders: ['2026-12-24 09:00'] },
];
