import type { Freshness } from './freshness';
// 랭 4.0 생활 정보 공용 타입·분류 체계(프론트·워커 같이 쓴다).
// 분류는 하나다: Inbox 분류 → (확인 후) 생활 장부 종류·사람 날짜·가격 감시·기억·참고 보관. 메일 분류는 Inbox 분류에 대응시킨다.

export const INBOX_KINDS = [
  'reservation',
  'restaurant',
  'travel',
  'shopping',
  'purchase',
  'delivery',
  'receipt',
  'subscription',
  'insurance',
  'contract',
  'warranty',
  'vehicle',
  'document',
  'appointment',
  'anniversary',
  'reminder',
  'reference',
  'unknown',
] as const;
export type InboxKind = (typeof INBOX_KINDS)[number];
export const INBOX_KIND_LABEL: Record<InboxKind, string> = {
  reservation: '예약',
  restaurant: '가 볼 곳',
  travel: '여행',
  shopping: '살 것',
  purchase: '구매',
  delivery: '배송',
  receipt: '영수증',
  subscription: '구독',
  insurance: '보험',
  contract: '계약',
  warranty: '보증',
  vehicle: '차량',
  document: '문서',
  appointment: '약속',
  anniversary: '기념일',
  reminder: '할 일',
  reference: '참고',
  unknown: '미분류',
};

export const INBOX_STATUSES = ['new', 'processing', 'classified', 'needs_confirmation', 'linked', 'archived', 'failed'] as const;
export type InboxStatus = (typeof INBOX_STATUSES)[number];
export const INBOX_SOURCE_TYPES = ['text', 'url', 'image', 'pdf', 'file', 'email', 'voice', 'share', 'chat'] as const;
export type InboxSourceType = (typeof INBOX_SOURCE_TYPES)[number];

export const LIFE_KINDS = ['subscription', 'insurance', 'contract', 'purchase', 'delivery', 'vehicle', 'document'] as const;
export type LifeKind = (typeof LIFE_KINDS)[number];
export const LIFE_KIND_LABEL: Record<LifeKind, string> = {
  subscription: '구독·정기 결제',
  insurance: '보험',
  contract: '계약',
  purchase: '구매·보증',
  delivery: '배송·반품',
  vehicle: '차량',
  document: '주요 문서',
};

/** Inbox 분류 → 생활 장부 종류(없으면 장부로 가지 않음) */
export const INBOX_TO_LIFE: Partial<Record<InboxKind, LifeKind>> = {
  subscription: 'subscription',
  insurance: 'insurance',
  contract: 'contract',
  purchase: 'purchase',
  receipt: 'purchase',
  warranty: 'purchase',
  delivery: 'delivery',
  vehicle: 'vehicle',
  document: 'document',
};

/** 메일 분류(프롬프트 4-2) → Inbox 분류. 별도 열거형을 두지 않고 여기서만 바꾼다 */
export const MAIL_CATEGORIES = ['reservation', 'payment', 'receipt', 'delivery', 'subscription', 'renewal', 'insurance', 'appointment', 'travel', 'event', 'government_notice', 'important_deadline', 'other'] as const;
export type MailCategory = (typeof MAIL_CATEGORIES)[number];
export const MAIL_TO_INBOX: Record<MailCategory, InboxKind> = {
  reservation: 'reservation',
  payment: 'purchase',
  receipt: 'receipt',
  delivery: 'delivery',
  subscription: 'subscription',
  renewal: 'contract',
  insurance: 'insurance',
  appointment: 'appointment',
  travel: 'travel',
  event: 'appointment',
  government_notice: 'document',
  important_deadline: 'reminder',
  other: 'reference',
};

/** 필드 신뢰도: 원문에서 그대로 확인 · 해석 필요 · 추정 · 못 찾음 */
export type FieldConfidence = 'verified' | 'needs_confirmation' | 'uncertain' | 'failed';
export type FieldSource = 'user' | 'text' | 'url' | 'pdf' | 'image' | 'email' | 'voice' | 'ai';
export const FIELD_SOURCE_LABEL: Record<FieldSource, string> = {
  user: '직접 입력',
  text: '붙여 넣은 글',
  url: '공개 웹페이지',
  pdf: 'PDF',
  image: '이미지',
  email: '이메일',
  voice: '음성 메모',
  ai: 'AI 추정',
};

/** 추출한 값 하나. 날짜는 YYYY-MM-DD, 금액은 정수 최소 단위 */
/** 받침에 따라 은/는 (한글이 아니면 "은(는)") */
export function topicJosa(word: string): string {
  const c = word.trim().slice(-1).charCodeAt(0);
  if (c < 0xac00 || c > 0xd7a3) return '은(는)';
  return (c - 0xac00) % 28 ? '은' : '는';
}

export interface ExtractedField {
  key: string;
  value: string | number | null;
  confidence: FieldConfidence;
  source: FieldSource;
  /** 원문 짧은 인용(민감 번호 제거 후, 200자 이하) */
  evidence: string | null;
}

export const FIELD_LABEL: Record<string, string> = {
  title: '이름',
  vendor: '업체',
  date: '날짜',
  time: '시간',
  place: '장소',
  amount: '금액',
  currency: '통화',
  dueDate: '마감·만료일',
  startDate: '시작일',
  endDate: '종료일',
  renewalDate: '갱신일',
  nextPaymentDate: '다음 결제일',
  trialEndDate: '무료 체험 종료일',
  warrantyEndDate: '보증 종료일',
  returnDeadline: '반품 기한',
  deliveryDate: '배송 예정일',
  inspectionDate: '검사·점검일',
  expiryDate: '만료일',
  cycle: '결제 주기',
  url: '링크',
  reference: '참조(마스킹)',
  phone: '업체 연락처',
  targetPrice: '목표 가격',
  personName: '사람',
  relationship: '관계',
};

export interface InboxItemDto {
  id: string;
  status: InboxStatus;
  sourceType: InboxSourceType;
  sourceReference: string | null;
  kind: InboxKind;
  title: string;
  summary: string;
  fields: ExtractedField[];
  /** 저장하지 않은 민감 정보 종류(예: "주민등록번호") */
  sensitiveFound: string[];
  /** 원문을 아직 갖고 있는지(보관 기간 지나면 false) */
  hasRaw: boolean;
  linkedType: string | null;
  linkedId: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  /** 같은 것으로 보이는 기존 항목 */
  duplicateOf: string | null;
}

/** 구매·구독 기록의 결과. 합계에는 normal 만 넣는다 */
export const RECORD_STATES = ['normal', 'returned', 'refunded', 'cancelled', 'duplicate'] as const;
export type RecordState = (typeof RECORD_STATES)[number];
export const RECORD_STATE_LABEL: Record<RecordState, string> = { normal: '정상', returned: '반품(환불 확인 전)', refunded: '환불 완료', cancelled: '취소', duplicate: '중복 기록' };

export interface LifeRecordDto {
  recordState: RecordState;
  id: string;
  kind: LifeKind;
  status: 'active' | 'ended' | 'archived';
  name: string;
  vendor: string | null;
  amountMinor: number | null;
  currency: string;
  cycle: 'monthly' | 'yearly' | 'weekly' | 'once' | null;
  /** 종류별 날짜(키: FIELD_LABEL 의 날짜 키) */
  dates: Record<string, string>;
  url: string | null;
  phone: string | null;
  reference: string | null;
  notes: string | null;
  nextDueDate: string | null;
  nextDueLabel: string | null;
  alertOffsets: number[] | null;
  fixedcostRef: string | null;
  sourceType: string;
  sourceLabel: string;
  createdAt: string;
  updatedAt: string;
}

export const RELATIONSHIP_TYPES = ['family', 'spouse', 'friend', 'colleague', 'acquaintance', 'custom'] as const;
export type RelationshipType = (typeof RELATIONSHIP_TYPES)[number];
export const RELATIONSHIP_LABEL: Record<RelationshipType, string> = { family: '가족', spouse: '배우자', friend: '친구', colleague: '동료', acquaintance: '지인', custom: '기타' };
export const DATE_KINDS = ['birthday', 'anniversary', 'appointment', 'event', 'gift_prep', 'custom'] as const;
export type DateKind = (typeof DATE_KINDS)[number];
export const DATE_KIND_LABEL: Record<DateKind, string> = { birthday: '생일', anniversary: '기념일', appointment: '약속', event: '행사', gift_prep: '선물 준비', custom: '지정한 날' };

export interface PersonDto {
  id: string;
  displayName: string;
  relationship: RelationshipType;
  notes: string | null;
  dates: ImportantDateDto[];
  createdAt: string;
  updatedAt: string;
}
export interface ImportantDateDto {
  id: string;
  personId: string | null;
  kind: DateKind;
  calendarType: 'solar' | 'lunar';
  month: number;
  day: number;
  year: number | null;
  repeatYearly: boolean;
  solarOverride: string | null;
  label: string;
  /** 다음 날짜(양력, KST). 음력이고 올해 양력 날짜를 모르면 null */
  nextDate: string | null;
  daysLeft: number | null;
  alertOffsets: number[] | null;
}

export interface PriceWatchDto {
  id: string;
  status: 'active' | 'paused';
  name: string;
  url: string;
  domain: string;
  currency: string;
  targetMinor: number | null;
  lastPriceMinor: number | null;
  lastShipMinor: number | null;
  lastInStock: boolean | null;
  lastOkAt: string | null;
  lastTryAt: string | null;
  lastResult: string | null;
  /** 마지막 성공 확인이 7일 넘게 지났거나 없음 */
  stale: boolean;
  /** 최신 가격으로 목표 이하(오래된 가격은 false) */
  targetReached: boolean;
  /** 마지막 가격이 목표 이하였음(최신 여부 무관, 표시용) */
  lastBelowTarget?: boolean;
  checkHours: number;
  history: { at: string; priceMinor: number; method: string }[];
  /** 랭 4.1 */
  nextCheckAt?: string | null;
  /** 하루 상한·순환을 반영한 다음 확인 예정일(KST) */
  estimatedCheckDay?: string | null;
  freshness?: Freshness;
  /** 가격 + 배송비. 배송비를 모르면 null(추측하지 않음) */
  totalMinor?: number | null;
}

/** 다가오는 일 한 줄(생활 장부·사람 날짜·가격 감시 공통) */
export interface UpcomingDto {
  ref: string;
  type: 'life' | 'date' | 'price' | 'inbox';
  kind: string;
  title: string;
  date: string | null;
  daysLeft: number | null;
  label: string;
  href: string;
}

export interface LifePrefsDto {
  /** 카카오 문구에 이름·금액 같은 상세를 넣을지(기본 false: "앱에서 확인"만) */
  kakaoDetail: boolean;
  /** 생활 점검 시각(KST 시) */
  scanHour: number;
  priceMaxItems: number;
  /** 하루 외부 읽기 중 가격 감시 몫 */
  priceDailyFetches: number;
  /** 추출 원문 보관 일수 */
  rawRetentionDays: number;
}
export const DEFAULT_LIFE_PREFS: LifePrefsDto = { kakaoDetail: false, scanHour: 8, priceMaxItems: 20, priceDailyFetches: 10, rawRetentionDays: 7 };

/** 종류별 기본 알림 시점(며칠 전). 0 = 당일 */
export const DEFAULT_OFFSETS: Record<string, number[]> = {
  payment: [1],
  trial_end: [3, 1],
  renewal: [30, 7],
  contract_end: [30, 7],
  warranty_end: [30],
  return_deadline: [3, 0],
  delivery: [0],
  inspection: [30, 7],
  expiry: [180, 30],
  birthday: [7, 1],
  anniversary: [7, 1],
  appointment: [1, 0],
  event: [3, 0],
  gift_prep: [0],
  custom: [1],
};
export const DUE_LABEL: Record<string, string> = {
  payment: '결제',
  trial_end: '무료 체험 종료',
  renewal: '갱신',
  contract_end: '종료',
  warranty_end: '보증 종료',
  return_deadline: '반품 마감',
  delivery: '배송 예정',
  inspection: '검사·점검',
  expiry: '만료',
};

export interface LifeOverviewDto {
  inboxNew: number;
  inboxNeedsConfirm: number;
  today: UpcomingDto[];
  soon: UpcomingDto[];
  priceReached: number;
}

export interface MailStatusDto {
  /** Gmail 연결은 기본 꺼짐. 수동 가져오기(붙여 넣기·.eml)는 항상 동작 */
  gmailAvailable: false;
  reason: string;
  manualImport: true;
}
