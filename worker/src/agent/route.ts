// 길 찾기 질문("선릉역까지 2시 20분에 도착하려면 언제 출발?") 알아보기. 규칙만, AI 호출 없음(DECISIONS D-76).
// - 랭은 지도 자료가 없다 → 답은 Claude 가 찾고, 지도 길찾기 링크를 함께 준다.
// - 출발지를 모르면 지어내지 않고 되묻는다. "우리 집은 ○○역" 같은 관계는 밖으로 보내지 않고 장소만 남긴다.

export interface RoutePlan {
  /** 출발지(말하지 않았으면 null) */
  from: string | null;
  /** "집에서"·"회사에서"처럼 기억을 봐야 아는 출발지 */
  fromRef: '집' | '회사' | null;
  to: string | null;
  /** 출발지를 모르면 답할 수 없는 질문인가 */
  needsOrigin: boolean;
  /** 밖에 물어볼 질문(집·회사 같은 관계를 뺀 글) */
  question: string;
}

const MOVE = /(출발|도착|가려면|갈려면|가야|가면\s*(돼|되)|가는\s*(길|법|방법)|(어떻게|어케|어떡해?)\s*가|걸려|걸릴|걸리|환승|길\s*찾|경로|나가야|나가면)/;
const ASK = /(언제|몇\s*시|몇\s*분|어떻게|어케|어떡|얼마나|어디서|길\s*찾|경로|가는\s*(길|법|방법))/;
/** 도착·출발이 사람의 이동이 아닌 말, 랭 자료를 묻는 말 */
const NOT_ROUTE = /(택배|배송|주문|소포|등기|우편|배포|청약|고정비|자동화|루틴|워크플로|브리핑|예산|진도)/;
const NEED_ORIGIN = /(출발|도착|가야|가려면|갈려면|나가|가는\s*(길|법|방법)|(어떻게|어케|어떡해?)\s*가)/;

/** "번역·지역"처럼 역으로 끝나지만 역이 아닌 낱말 */
const NOT_STATION = new Set(['지역', '영역', '통역', '번역', '구역', '무역', '내역', '면역', '방역', '검역', '현역', '주역', '의역', '용역', '이역', '광역']);
const STATION = /([가-힣A-Za-z0-9]{1,14}역)(?=까지|에|으로|로|은|는|이|가|을|부터|서|인|도|\s|$|[,.?!)])/g;
const TIME_WORD = /(\d\s*시|\d\s*분|시간|몇\s*시|몇\s*분|언제|오늘|내일|모레|이번|다음|주|주말|달|월|\d일|요일|년|생일|기념일|회의|약속|마감|휴가|방학|추석|아침|점심|저녁|밤|지금|이제|어디|여기|거기|저기|처음|끝)$/;
const ADDRESS = /([가-힣]{2,}(?:시|도|구|군)\s+)?[가-힣0-9]{2,}(?:로|길)\s*\d+|[가-힣]{2,}(?:시|도)?\s+[가-힣]{1,}(?:구|군)\s/;
const HOME_IS = /(?:우리\s*|내\s*|제\s*)?(집|회사|사무실)\s*(?:은|는|이|가)?\s*([가-힣0-9]{1,10}(?:역|동|구|읍|면))\s*(?:인데|이고|이라서|이라|이야|이니까|근처(?:인데|야)?|에\s*있는데)?[\s,]*/;
const LOCAL_PLACE = /(역|동|구|로|길|공항|터미널|대학교|입구|빌딩|타워|사거리|\d)$/;

function stations(text: string): string[] {
  return [...text.matchAll(STATION)].map((m) => m[1]!).filter((w) => !NOT_STATION.has(w));
}

/** "선릉역까지", "부산까지" — 시각·행사 낱말은 장소가 아니다 */
function untilPlace(text: string): string | null {
  for (const m of text.matchAll(/([가-힣A-Za-z0-9]{2,20})\s*까지/g)) if (!TIME_WORD.test(m[1]!)) return m[1]!;
  return null;
}

function originOf(text: string): { from: string | null; ref: '집' | '회사' | null } {
  const home = HOME_IS.exec(text);
  if (home) return { from: home[2]!, ref: null };
  for (const m of text.matchAll(/([가-힣A-Za-z0-9]{1,15}?)\s*(?:에서|부터)(?![가-힣]*역)/g)) {
    const w = m[1]!;
    if (/^(우리)?집$/.test(w)) return { from: null, ref: '집' };
    if (/^(우리)?(회사|사무실)$/.test(w)) return { from: null, ref: '회사' };
    if (w.length < 2 || TIME_WORD.test(w) || /^(어디|여기|거기|저기)/.test(w)) continue;
    return { from: w, ref: null };
  }
  const st = /([가-힣0-9]{1,14}역)\s*출발/.exec(text);
  return { from: st && !NOT_STATION.has(st[1]!) ? st[1]! : null, ref: null };
}

function destinationOf(text: string, from: string | null): string | null {
  const st = stations(text).filter((s) => s !== from);
  const until = untilPlace(text);
  if (until && until !== from) return until;
  if (st.length) return st.at(-1)!;
  // 주소: "서울 송파구 백제고분로33길 31-15 (석촌동) 대성빌딩 2층로 가야해"
  const a = /([가-힣]{2,}(?:시|도)?\s+[가-힣]{1,}(?:구|군|시)\s+[가-힣0-9]+(?:로|길)[가-힣0-9]*\s*[\d-]+)/.exec(text) ?? /([가-힣0-9]{2,}(?:로|길)\s*\d[\d-]*)/.exec(text);
  return a ? a[1]!.replace(/^\s*\d*\s*분?\s*까지\s*/, '').trim() : null;
}

/** 길 찾기 질문이면 계획, 아니면 null */
export function parseRoute(text: string): RoutePlan | null {
  if (NOT_ROUTE.test(text) || !MOVE.test(text) || !ASK.test(text)) return null;
  const { from, ref } = originOf(text);
  const to = destinationOf(text, from);
  if (!to && !stations(text).length && !ADDRESS.test(text)) return null;
  const local = !to || LOCAL_PLACE.test(to) || /(출발|도착|가야|가려면|갈려면|나가)/.test(text);
  return {
    from,
    fromRef: ref,
    to,
    needsOrigin: !from && (!!ref || (local && NEED_ORIGIN.test(text))),
    question: text.replace(HOME_IS, (_m, _who: string, place: string) => `출발지는 ${place}, `).replace(/\s+/g, ' ').trim(),
  };
}

/** 저장된 기억에서 집·회사 근처 장소 이름만 뽑는다("우리 집은 등촌역이야" → 등촌역) */
export function placeFromMemories(texts: string[], ref: '집' | '회사'): string | null {
  const re = new RegExp(`(?:우리\\s*|내\\s*)?${ref}(?:은|는|이|가)?\\s*[:：]?\\s*(?:서울\\s*|근처\\s*|가까운\\s*)?(?:역은\\s*)?([가-힣0-9]{1,10}역)`);
  for (const t of texts) {
    const m = re.exec(t);
    if (m && !NOT_STATION.has(m[1]!)) return m[1]!;
  }
  return null;
}

/** 대중교통 길찾기 주소. 출발·도착이 모두 분명할 때만. 카카오맵은 이름만으로는 칸이 비어 열려서(좌표 필요, 2026-12-28 확인) 구글 지도를 쓴다 */
export function mapUrl(from: string | null, to: string | null): string | null {
  if (!from || !to || !LOCAL_PLACE.test(from) || !LOCAL_PLACE.test(to)) return null;
  return `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(from)}&destination=${encodeURIComponent(to)}&travelmode=transit&hl=ko`;
}
