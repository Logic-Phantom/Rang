// "배민 앱 열어줘"에서 앱 이름 꺼내기(D-82). 위젯 앱(android/…/AppNames.kt)과 같은 규칙이고
// tests/fixtures/open-app.ko.json 을 양쪽 시험이 함께 쓴다. 이름표는 appNames.json 하나를 나눠 쓴다.
import APP_NAMES from './appNames.json';

export interface OpenAppRequest {
  name: string;
  /** "앱·어플"이라고 분명히 말했나 */
  explicit: boolean;
  /** "켜줘·틀어줘"나 "크림 어플"처럼 앱을 열라는 말이 아닐 수도 있나 */
  weak: boolean;
}

/** 위젯 앱의 패키지 이름과 주소 틀. android/app/build.gradle, AndroidManifest.xml 과 같아야 한다(시험이 확인한다) */
export const WIDGET_PACKAGE = 'com.logicphantom.rang';
export const WIDGET_SCHEME = 'rangwidget';

const HEAD = /^(?:랭(?:아|야)?(?=[\s,.!?~])[\s,.!?~]*)?(?:(?:지금|빨리|얼른|그럼|그냥|아니|이제|나|좀|내|나의)\s+)*(?:(?:핸드폰|휴대폰|폰)(?:에서|에\s*있는|의)?\s+)?/;
const TAIL = /\s*(?:(?:좀|빨리|얼른|한\s*번|바로|지금)\s*)*(열(?:어|기|자|래|려)|열(?=\s*고\s*싶)|여러(?=\s*줘)|(?<![시비])켜|켤래|(?<![시비지])키(?=\s*(?:줘|고\s*싶))|틀어|띄워|실행\s*(?:해|시켜|하자|하기)?|들어(?:가자|가|갈래)|드가|접속\s*(?:해|하자)?|오픈\s*(?:해|하자)?|가자|가(?=\s*(?:줘|주세요))|보여(?=\s*(?:줘|주세요)))\s*(?:줘(?:요|봐|봐요)?|줄래(?:요)?|주실래(?:요)?|주시겠(?:어|어요|습니까)|주세요|주라|죠|조|쥬|고\s*싶(?:어|어요|은데)|달라(?:고|구|니까|니깐|는데)?(?:요)?|봐(?:요)?|라(?:고|니까)?|요|줄\s*수\s*있(?:어|나|니|을까)(?:요)?)?(?:\s*(?:빨리|얼른|지금|당장|좀))?[\s.!~?]*$/;
const APP_WORD = /\s*(?:어플리케이션|애플리케이션|어플|앱|엡)(?:을|를|좀|도|으로|에)?$/;
/** "어플 배민 열어줘"처럼 앞에 붙인 것 */
const APP_FIRST = /^(?:어플|앱)\s+(?!하나|아무|좀)(?=\S)/;
/** "은행 몇 시에 열어"는 앱이 아니라 물음이다 */
const ASKS = /(?:몇\s*시|언제|어디|누가|왜|어떻게)/;
/** "크림 어플" 하고 만 말 */
const ONLY_APP = /(?:어플리케이션|애플리케이션|어플|앱|엡)(?:\s*좀)?[\s.!~?]*$/;

export function parseOpenApp(text: string): OpenAppRequest | null {
  const t = text.trim();
  const tail = TAIL.exec(t);
  if (!tail && !ONLY_APP.test(t)) return null;
  const verb = tail?.[1] ?? '';
  const said = (tail ? t.slice(0, tail.index) : t.replace(/[\s.!~?]+$/, '').replace(/좀$/, '').trim()).replace(HEAD, '').trim();
  const name = said.replace(APP_FIRST, '').replace(APP_WORD, '').trim();
  if (!name || name.length > 30 || /[\n:/]/.test(name) || ASKS.test(name)) return null;
  const explicit = name !== said;
  // "배민 앱 보여줘"·"유튜브로 가줘"만. "날씨 보여줘"·"나가줘"는 앱 열기가 아니다
  if ((verb === '보여' && !explicit) || (/^가/.test(verb) && !/(?:으로|로)$/.test(said))) return null;
  const place = /^(?:들어|드가|접속|가)/.test(verb);
  // "유니클로 들어가줘"의 "로"는 이름이다
  const bare = explicit || (place && knownApp(name)) ? name : name.replace(place ? /(?<=\S{2})(?:으로|로|에)$/ : /(?<=\S{2})(?:을|를)$/, '').trim();
  return { name: bare, explicit, weak: !tail || /^(?:가|보여)/.test(verb) || (!explicit && /^(?:켜|켤|키|틀어)/.test(verb)) };
}

const key = (s: string) => s.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const NOT_APPS = new Set(APP_NAMES.notApps.map(key));

/** 이름표에 있는 앱이면 대표 이름. common 은 "설정·메모"처럼 앱 말고 다른 뜻으로도 쓰는 말 */
export function knownApp(name: string): { name: string; common: boolean } | null {
  const k = key(name);
  const hit = APP_NAMES.apps.find((a) => a.names.some((n) => key(n) === k));
  return hit ? { name: hit.names[0]!, common: 'common' in hit } : null;
}

/** 이름표에 없어도 앱 이름으로 볼까(“크림 열어줘”). “루틴·사이트·불”처럼 앱이 아닌 말과 긴 문장은 뺀다 */
export function looksLikeApp(r: OpenAppRequest): boolean {
  if (r.weak || knownApp(r.name)?.common) return false;
  if (r.explicit) return true;
  const last = r.name.split(/\s+/).at(-1)!;
  return key(r.name).length >= 2 && r.name.length <= 15 && r.name.split(/\s+/).length <= 3 && !NOT_APPS.has(key(r.name)) && !NOT_APPS.has(key(last));
}

/** 웹에서 누르면 위젯 앱이 그 앱을 연다. 위젯 앱이 없으면 Play 스토어 검색(설치된 앱은 거기서 "열기") */
export function openAppLink(name: string): string {
  return `intent://open?app=${encodeURIComponent(name)}#Intent;scheme=${WIDGET_SCHEME};package=${WIDGET_PACKAGE};S.browser_fallback_url=${encodeURIComponent(storeSearch(name))};end`;
}
export const storeSearch = (name: string) => `https://play.google.com/store/search?q=${encodeURIComponent(name)}&c=apps`;

/** 안드로이드가 아니면 intent: 주소는 아무 일도 하지 않는다 → 대체 주소로 */
export function linkFor(href: string, userAgent: string): { href: string; newTab: boolean } {
  if (!href.startsWith('intent:')) return { href, newTab: true };
  if (/Android/i.test(userAgent)) return { href, newTab: false };
  const m = /S\.browser_fallback_url=([^;]+);/.exec(href);
  return { href: m ? decodeURIComponent(m[1]!) : '/', newTab: true };
}
