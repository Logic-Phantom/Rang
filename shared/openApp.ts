// "배민 앱 열어줘"에서 앱 이름 꺼내기(D-82). 위젯 앱(android/…/AppNames.kt)과 같은 규칙이고
// tests/fixtures/open-app.ko.json 을 양쪽 시험이 함께 쓴다. 이름표는 appNames.json 하나를 나눠 쓴다.
import APP_NAMES from './appNames.json';

export interface OpenAppRequest {
  name: string;
  /** "앱·어플"이라고 분명히 말했나 */
  explicit: boolean;
}

/** 위젯 앱의 패키지 이름과 주소 틀. android/app/build.gradle, AndroidManifest.xml 과 같아야 한다(시험이 확인한다) */
export const WIDGET_PACKAGE = 'com.logicphantom.rang';
export const WIDGET_SCHEME = 'rangwidget';

const HEAD = /^(?:랭(?:아|야)?(?=[\s,.!?~])[\s,.!?~]*)?(?:(?:내|나의)\s+)?(?:(?:핸드폰|휴대폰|폰)(?:에서|에\s*있는|의)?\s+)?/;
const TAIL = /\s*(?:(?:좀|빨리|얼른|한번|바로|지금)\s*)?(?:열어|(?<![시비])켜|띄워|실행\s*(?:해|시켜)?|들어가)\s*(?:줘(?:요|봐|봐요)?|줄래(?:요)?|주세요|주라|봐(?:요)?|라|요|줄\s*수\s*있(?:어|나|니|을까)(?:요)?)?[\s.!~?]*$/;
const APP_WORD = /\s*(?:어플리케이션|애플리케이션|어플|앱)(?:을|를|좀|도)?$/;

export function parseOpenApp(text: string): OpenAppRequest | null {
  const t = text.trim();
  const tail = TAIL.exec(t);
  if (!tail) return null;
  const said = t.slice(0, tail.index).replace(HEAD, '').trim();
  const name = said.replace(APP_WORD, '').trim();
  if (!name || name.length > 30 || /[\n:/]/.test(name)) return null;
  const explicit = name !== said;
  return { name: explicit ? name : name.replace(/(?<=\S{2})(?:을|를)$/, '').trim(), explicit };
}

const key = (s: string) => s.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** 이름표에 있는 앱이면 대표 이름. common 은 "설정·메모"처럼 앱 말고 다른 뜻으로도 쓰는 말 */
export function knownApp(name: string): { name: string; common: boolean } | null {
  const k = key(name);
  const hit = APP_NAMES.find((a) => a.names.some((n) => key(n) === k));
  return hit ? { name: hit.names[0]!, common: 'common' in hit } : null;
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
