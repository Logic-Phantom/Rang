// 랭 4.0 규칙 의도: 생활 정보 수집·조회. LLM 없이 처리(0뉴런).
// 기존 규칙보다 먼저 보되 좁게 잡는다: "기억해:"(기억 카드)·"구독 취소"(넘겨받기)·"구독료"(고정비)·일정 등록 같은 기존 말은 건드리지 않는다.
export type IntentLife = { tool: string; args: Record<string, unknown>; intent: string };

const URL_RE = /https?:\/\/[^\s<>"')\]]+/;
const SAVE = /(저장|보관|담아|넣어|등록|기억|맡아)\s*(해\s*줘|해줘|해\s*둬|해둬|해\s*주세요|둬|줘|해\s*놔|해놔)/;
const ASK = /(뭐|뭔지|있어|있나|있니|있을까|알려|정리|보여|목록|언제|남았|남은|얼마)/;

/** "엄마 생일 언제야" → 엄마. "다음 생일", "가족 생일"처럼 한 사람이 아닌 말은 뺀다 */
function whose(t: string): string | null {
  const m = /([가-힣A-Za-z]{1,8}?)(?:의|네)?\s*(?:생일|생신|결혼\s*기념일)/.exec(t)?.[1];
  return m && !/^(다음|이번|가까운|제일|다가오는|오늘|내일|모레|가족|식구|사람|달|주|올해|내년|누구|저장한|등록한|[가-힣]*(?:달|요일))$/.test(m) ? m : null;
}

export function lifeIntent(text: string): IntentLife | null {
  const t = text.trim();
  if (/(해지|취소|탈퇴|해약)\s*(하고\s*싶|해\s*줘|방법)/.test(t)) return null;
  const url = URL_RE.exec(t)?.[0]?.replace(/[.,;:!?)>\]]+$/, '');

  // 가격 감시 등록: URL + "N원 이하(가 되면)" / "가격 떨어지면 알려줘"
  if (url && /(이하|아래로|밑으로|떨어지면|내려가면|가격.{0,8}알려)/.test(t)) {
    const target = /([\d,.]+\s*(?:억|만|천)?\s*[\d,]*\s*원?)\s*(?:이하|아래|밑)/.exec(t.replace(url, ' '))?.[1]?.trim();
    return { tool: 'price_watch_add', args: { url, ...(target ? { target } : {}) }, intent: 'price_watch_add' };
  }

  // 메일: 내용 없이 메일을 정리·찾아 달라는 말 → 수동 가져오기 안내
  if (/(메일|이메일|gmail|지메일)/i.test(t) && /(정리|찾아|확인|뽑아|분석|가져와)/.test(t) && t.length < 60 && !url) return { tool: 'mail_status', args: {}, intent: 'mail' };

  // 수집: 링크·사진·문서·문자·제품·식당 + 저장해 줘 / "나중에 살 거" / 메일 본문 붙여 넣기 + 뽑아 줘
  if ((url && SAVE.test(t)) || (SAVE.test(t) && !/(일정|약속|캘린더)(을|를|에)?\s*(등록|추가|넣어|잡아)/.test(t) && !/(캘린더|달력)에/.test(t) && /(링크|사진|이미지|PDF|pdf|문서|문자|메일|영수증|쿠폰|예약|제품|상품|식당|맛집|카페|구독|보험|보증|계약|택배|배송|여권|면허)/.test(t) && !/^(?:랭아?,?\s*)?기억\s*해/.test(t))) {
    return { tool: 'inbox_add', args: { text: t }, intent: 'inbox_add' };
  }
  if (/(나중에\s*(살|사려고|구매할)|사고\s*싶어서|위시리스트에|다음에\s*가\s*보고\s*싶|가고\s*싶으니까)/.test(t) && t.length >= 8) return { tool: 'inbox_add', args: { text: t }, intent: 'inbox_add' };
  if (t.length > 80 && /(메일|문자|안내|예약|결제|배송|보험|갱신)/.test(t) && /(뽑아|정리해|기억해|저장해|일정)/.test(t)) return { tool: 'inbox_add', args: { text: t }, intent: 'inbox_add' };
  // 기념일 알려 주기: "다음 달 15일이 친구 생일이야" → 저장하지 않고 Inbox(확인 대기)
  if (/(생일|생신|결혼\s*기념일|기념일)\s*(이야|이에요|예요|야|이다|임|입니다)/.test(t) && /(\d{1,2}\s*월\s*\d{1,2}\s*일|\d{1,2}\s*일|내일|모레|오늘)/.test(t)) return { tool: 'inbox_add', args: { text: t }, intent: 'anniversary_propose' };

  // 조회: 생활 장부
  if (/(다음\s*달|이번\s*달).{0,12}(고정\s*결제|결제할|나갈\s*(돈|거)|결제\s*(뭐|있|얼마))|고정\s*결제.{0,8}(얼마|합계|총)/.test(t)) return { tool: 'life_query', args: { topic: 'monthly_fixed' }, intent: 'life_query' };
  if (/(구독|정기\s*결제)(?!료|자).{0,10}/.test(t) && ASK.test(t)) return { tool: 'life_query', args: { topic: 'subscription' }, intent: 'life_query' };
  if (/보험/.test(t) && /(정리|뭐|있|알려|만료|만기|갱신|언제|목록|보여)/.test(t)) return { tool: 'life_query', args: { topic: 'insurance' }, intent: 'life_query' };
  if (/(계약|약정)/.test(t) && /(만료|끝나|갱신|뭐|있|알려|정리)/.test(t) && !/(일정|캘린더)/.test(t)) return { tool: 'life_query', args: { topic: 'contract' }, intent: 'life_query' };
  if (/보증(?!금|인|서)/.test(t) && /(남|끝나|만료|알려|정리|뭐|있)/.test(t)) return { tool: 'life_query', args: { topic: 'warranty' }, intent: 'life_query' };
  if (/(반품|환불)/.test(t) && /(기한|마감|남|언제|가능|있)/.test(t)) return { tool: 'life_query', args: { topic: 'return' }, intent: 'life_query' };
  if ((/(배송(?!비)|택배)/.test(t) && /(언제|뭐|있|예정|알려|와|왔|오|어디|조회|도착)/.test(t)) || /(주문|구매)(한|했던)\s*(거|것|물건|제품).{0,6}(언제|왔|도착)/.test(t)) return { tool: 'life_query', args: { topic: 'delivery' }, intent: 'life_query' };
  if (/(차|차량|자동차)\s*(의\s*)?(정기\s*)?(검사|점검|정비|엔진\s*오일)/.test(t) && ASK.test(t)) return { tool: 'life_query', args: { topic: 'vehicle' }, intent: 'life_query' };
  if (/(여권|운전\s*면허|면허\s*갱신|회원권|증명서)/.test(t) && /(만료|갱신|언제|남)/.test(t)) return { tool: 'life_query', args: { topic: 'document' }, intent: 'life_query' };
  if (/((곧|다가오는|임박한?).{0,6}(만료|마감|갱신)|만료\s*(예정|되는|될)|마감\s*임박)/.test(t) && !/토큰/.test(t)) return { tool: 'life_query', args: { topic: 'upcoming' }, intent: 'life_query' };

  // 조회: 기념일·약속
  if (/(기념일|생일|생신)/.test(t) && (ASK.test(t) || /누구/.test(t)) && !/(문구|인사말|편지|노래|케이크|파티|선물.{0,12}(찾아|추천|좋을까))/.test(t)) return { tool: 'people_dates', args: { days: /(이번\s*달|다음\s*달)/.test(t) ? 45 : whose(t) || /(다음|누구|제일|가까운|언제)/.test(t) ? 400 : 31, ...(whose(t) ? { who: whose(t)! } : {}), ...(/가족/.test(t) ? { familyOnly: true } : {}) }, intent: 'people_dates' };
  if (/선물\s*(준비|사야|고를|살\s*거)/.test(t) || /(저장한|지난번).{0,6}약속/.test(t)) return { tool: 'people_dates', args: { days: /다음\s*주/.test(t) ? 14 : 31 }, intent: 'people_dates' };

  // 조회: 가격 감시
  if (/(사고\s*싶은|위시|가격\s*감시|목표\s*가격|살\s*물건)/.test(t) && /(보여|뭐|있|알려|도달|목록|정리)/.test(t)) return { tool: 'price_watch_list', args: {}, intent: 'price_watch_list' };
  return null;
}
