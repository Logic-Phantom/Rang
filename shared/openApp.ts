// "배민 앱 열어줘"에서 앱 이름 꺼내기(D-82). 위젯 앱(android/…/AppNames.kt)과 같은 규칙이고
// tests/fixtures/open-app.ko.json 을 양쪽 시험이 함께 쓴다. 이름표는 appNames.json 하나를 나눠 쓴다.
import APP_NAMES from './appNames.json';
import WEB_SITES from './webSites.json';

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

export const key = (s: string) => s.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const NOT_APPS = new Set(APP_NAMES.notApps.map(key));

/** 이름표에 있는 앱이면 대표 이름. common 은 "설정·메모"처럼 앱 말고 다른 뜻으로도 쓰는 말 */
export function knownApp(name: string): { name: string; common: boolean } | null {
  const k = key(name);
  const hit = APP_NAMES.apps.find((a) => a.names.some((n) => key(n) === k));
  return hit ? { name: hit.names[0]!, common: 'common' in hit } : null;
}

// ---------------- 컴퓨터에서 열기(D-90) ----------------
/** 랭에게 말한 기기. 컴퓨터와 iPhone 은 위젯 앱이 없어 웹 주소로 연다 */
export type Device = 'android' | 'widget' | 'ios' | 'desktop';
export function deviceOf(userAgent: string | undefined): Device {
  const ua = userAgent ?? '';
  if (/^RangWidget/i.test(ua)) return 'widget';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  return /Windows NT|Macintosh|X11|CrOS/i.test(ua) && !/Android/i.test(ua) ? 'desktop' : 'android';
}

const SITE_WORD = /\s*(?:웹\s*사이트|사이트|홈페이지|홈피|웹)$/;
/** 이름으로 찾은 공식 웹 주소. site 는 앱이 아니라 웹을 가리킨 말("네이버 메일", "유튜브 사이트") */
/** "구글 드라이브 내꺼", "내 계정으로 구글 드라이브" → "구글 드라이브". 로그인한 브라우저가 열므로 여는 주소는 같다(D-95) */
export const withoutMine = (name: string) =>
  name
    .replace(/(?<=\S{2})\s*(?:에서\s*|에\s*있는\s*)?(?:내|나의|제)\s*(?:꺼|거|것|계정)(?:으로|로|를|을)?$/, '')
    .replace(/^(?:(?:내|나의|제)\s*)?(?:꺼|거|것|계정)(?:으로|로|에서|에|의)?\s+(?=\S)/, '')
    .trim();
export const saysSite = (name: string) => SITE_WORD.test(name);
export function siteOf(name: string): { name: string; web: string; site: boolean } | null {
  const bare = withoutMine(name.replace(SITE_WORD, '').trim());
  const at = (k: string) => WEB_SITES.sites.find((s) => s.names.some((n) => key(n) === k));
  // "유튜브에서 내 채널", "깃허브 내 저장소": 그 사이트의 내 화면(D-95)
  const only = at(key(bare)) ?? at(key(bare.replace(/(?<=\S{2})(?:에서|에|의)\s+/, ' ').replace(/\s(?:내|나의|제)\s+/, ' ')));
  if (only) return { name: only.names[0]!, web: only.web, site: true };
  const app = knownApp(bare);
  const web = app && (WEB_SITES.apps as Record<string, string>)[app.name];
  return web ? { name: app.name, web, site: bare !== name } : null;
}
const SAY = '\\s*(?:해|하|봐)?\\s*(?:줘|주세요|줄래|봐|봐줘)?(?:요)?[\\s.!~?]*$';
const FIND = '(?:검색|찾아|틀어|재생|들려|쳐)';
const SEARCH_FORMS = [
  // "유튜브에서 침착맨 보여줘"
  new RegExp(`^(.{2,12}?)(?:에서|으로|로)\\s+(.{1,60}?)\\s*보여${SAY}`),
  // "유튜브에서 아이유 노래 틀어줘", "구글에 맛집 검색해"
  new RegExp(`^(.{2,12}?)(?:에서|에다가|에다|에|으로|로)\\s+(.{1,60}?)\\s*${FIND}${SAY}`),
  // "유튜브 열어서 아이유 노래 틀어줘"
  new RegExp(`^(.{2,12}?)(?:을|를)?\\s*(?:열고|열어서|켜고|켜서|틀고|들어가서|가서)\\s+(.{1,60}?)\\s*${FIND}${SAY}`),
  // "유튜브 아이유 노래 틀어줘"
  new RegExp(`^(\\S{2,8})\\s+(.{2,60}?)\\s*(?:검색|틀어|재생)${SAY}`),
];
/** "유튜브 메이플 영상 보여줘": 조사 없이 말해도 찾는 말로 볼 사이트. "네이버 주가 보여줘"처럼 내 자료를 묻는 말과 섞이지 않게 볼거리 사이트만 */
const WATCH = new Set(['유튜브', '유튜브 뮤직', '나무위키', '위키백과', '넷플릭스', '티빙', '왓챠', '멜론', '스포티파이', '치지직', 'SOOP', '트위치']);
const WATCH_FORM = new RegExp(`^(\\S{2,8})\\s+(.{2,60}?)(?:을|를)?\\s*(?:좀\\s*)?(보여|찾아|열어)${SAY}`);
const MY_STUFF = /(?:설정|알림|통계|조회\s*수|수익|댓글|자동화|게시|업로드|결제|요금|내역|구독|멤버십|계정|비밀번호|비번)/;
/** 그 사이트의 검색 결과로 여는 주소. 이름표에 검색 주소가 있는 사이트만 */
export function searchUrl(site: string, query: string): string | null {
  const base = (WEB_SITES.search as Record<string, string>)[site];
  return base ? base + encodeURIComponent(query) : null;
}
export function parseSiteSearch(text: string): { name: string; query: string } | null {
  for (const re of SEARCH_FORMS) {
    const m = re.exec(text.trim());
    const site = m && siteOf(m[1]!);
    if (!m || !site || !searchUrl(site.name, '')) continue;
    const query = m[2]!.replace(/\s*(?:을|를|좀|한\s*번)$/, '').trim();
    // "유튜브 뮤직 틀어줘"는 앱 이름이고, "구글에서 온 메일 찾아줘"는 내 메일이다
    if (!query || siteOf(`${m[1]} ${query}`) || /^(?:좀|다시|빨리|얼른|지금|바로|뭐|그거|이거|저거|내|내가|본|봤던|저장한|산|샀던|주문한)(?:\s|$)|(?:메일|문자|일정|주문|영수증)$/.test(query)) return null;
    return { name: site.name, query };
  }
  const w = WATCH_FORM.exec(text.trim());
  const site = w && siteOf(w[1]!);
  if (!w || !site || !WATCH.has(site.name) || siteOf(`${w[1]} ${w[2]}`) || MY_STUFF.test(w[2]!) || /^(?:내|내가|좀|다시|빨리|얼른|지금|바로)(?:\s|$)/.test(w[2]!)) return null;
  // "유튜브 침착맨 채널 열어줘"는 찾고, "유튜브 앱 열어줘"는 그냥 연다
  if (w[3] === '열어' && !/\S\s*(?:채널|영상|방송|문서|뮤비)$/.test(w[2]!)) return null;
  return { name: site.name, query: w[2]!.trim() };
}

/** "naver.com 열어줘": 말한 주소를 그대로. http 는 https 로 바꾸고, 파일 이름("readme.md")과 컴퓨터 안 주소는 받지 않는다 */
export function parseAddress(text: string): string | null {
  const m = /^(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/?#][^\s"'<>]*)?)\s*(?:을|를|에|으로|로)?\s*(?:좀\s*)?(?:열어|띄워|들어가|접속)/i.exec(text.trim());
  if (!m || !new RegExp(`(?:열어|띄워|들어가|접속)${SAY}`).test(text)) return null;
  const host = m[1]!.split(/[/?#]/)[0]!.toLowerCase();
  if (/\.(?:md|txt|pdf|docx?|xlsx?|pptx?|hwpx?|zip|png|jpe?g|gif|json|js|ts|py|sh|exe|local|localhost|internal|lan|home)$/.test(host)) return null;
  return `https://${host}${m[1]!.slice(host.length)}`;
}

/** "강남역 지도 보여줘" */
export function parseMap(text: string): string | null {
  const q = new RegExp(`^(.{2,20}?)\\s*(?:지도|약도)(?:를|에서)?\\s*(?:좀\\s*)?(?:보여|열어|띄워|찾아)${SAY}`).exec(text.trim())?.[1]?.trim();
  return q && !siteOf(`${q} 지도`) && !/^(?:내|관계|작업|이|그|저|여기)$/.test(q) ? q : null;
}

const LOCAL = '(?:(?:내|이|제)\\s*)?(?:로컬|맥북?|컴퓨터|컴|노트북|피씨|pc|데스크\\s*[탑톱]|바탕\\s*화면|(?:다운로드|문서|사진)\\s*폴더|파인더|탐색기)';
const FILE = '(?:파일|문서|자료|폴더|ppt|피피티|엑셀|워드|pdf|한글)';
export type MacFolder = 'Downloads' | 'Documents' | 'Desktop' | 'Pictures';
export type FileKind = 'ppt' | 'excel' | 'word' | 'pdf' | 'hwp';
export interface FileFind {
  /** local: 컴퓨터 안, drive: 드라이브, any: 어디인지 말하지 않음 */
  where: 'local' | 'drive' | 'any';
  /** 비면 무엇인지 말하지 않은 것 */
  query: string;
  folder?: MacFolder;
  kind?: FileKind;
  /** "다운로드 폴더 열어줘" */
  openFolder?: boolean;
}
const KINDS: [RegExp, FileKind][] = [[/\s*(?:ppt|피피티)$/i, 'ppt'], [/\s*엑셀$/, 'excel'], [/\s*워드$/, 'word'], [/\s*pdf$/i, 'pdf'], [/\s*한글$/, 'hwp']];
const folderOf = (t: string): MacFolder | undefined => (/^(?:(?:내|제)\s*)?(?:(?:맥북?|컴퓨터)(?:에서|의)?\s*)?(?:다운로드)/.test(t) ? 'Downloads' : /문서\s*폴더/.test(t) ? 'Documents' : /바탕\s*화면|데스크\s*[탑톱]\s*폴더/.test(t) ? 'Desktop' : /사진\s*폴더/.test(t) ? 'Pictures' : undefined);
/** "이력서 ppt 파일" → 이력서 + ppt */
function fileName(raw: string): { query: string; kind?: FileKind } {
  const q = raw.replace(/\s*(?:을|를|좀)$/, '').replace(/\s*(?:파일|문서|자료)$/, '').trim();
  const kind = KINDS.find(([re]) => re.test(q));
  const rest = kind ? q.replace(kind[0], '').trim() : q;
  return kind && rest ? { query: rest, kind: kind[1] } : { query: q };
}
export function parseFileFind(text: string): FileFind | null {
  const t = text.trim();
  const folder = folderOf(t);
  if (folder && new RegExp(`폴더(?:를|을)?\\s*(?:좀\\s*)?(?:열어|띄워|보여)${SAY}`).test(t)) return { where: 'local', query: '', folder, openFolder: true };
  const local = new RegExp(`^${LOCAL}(?:에서|에\\s*있는|에|\\s*안에서)?\\s*(.{0,40}?)\\s*(찾아|검색|열어)${SAY}`, 'i').exec(t);
  // "컴퓨터에서 유튜브 열어"는 사이트다: 내 것·폴더·파일이라고 했을 때만
  if (local && (/^(?:내|제|로컬|맥|바탕|다운로드|문서|사진)/.test(t) || new RegExp(FILE, 'i').test(local[1]!)) && !(local[2] === '열어' && siteOf(local[1]!))) return { where: 'local', ...fileName(local[1]!), ...(folder ? { folder } : {}) };
  const inDrive = new RegExp(`^(?:구글\\s*)?드라이브에\\s*있는\\s+(.{1,40}?)\\s*(?:찾아|열어|보여)${SAY}`).exec(t) ?? new RegExp(`^(?:구글\\s*)?드라이브에서\\s+(.{1,40}?)\\s*(?:찾아|검색|열어|보여)${SAY}`).exec(t);
  if (inDrive) return { where: 'drive', ...fileName(inDrive[1]!) };
  const any = new RegExp(`^((?:.{0,30}?\\s*)(?:파일|ppt|피피티|엑셀|워드|pdf))(?:을|를)?\\s*(?:좀\\s*)?(?:찾아|검색)${SAY}`, 'i').exec(t);
  return any ? { where: 'any', ...fileName(any[1]!.replace(/^(?:내|제)\s+/, '')) } : null;
}

/** 랭의 화면 */
export const SCREEN_NAMES = ['설정', '작업함', '기억', '생활', '기록', '오늘', '운영'] as const;
export const SCREEN_PATHS: Record<(typeof SCREEN_NAMES)[number], string> = { 설정: '/settings', 작업함: '/tasks', 기억: '/memory', 생활: '/life', 기록: '/history', 오늘: '/today', 운영: '/ops' };
/** "설정 열어줘", "작업함 화면 보여줘". "기억 보여줘"·"작업 보여줘"는 내용을 묻는 말이라 받지 않는다 */
export function parseScreen(text: string): (typeof SCREEN_NAMES)[number] | null {
  const m = new RegExp(`^(?:랭\\s*)?(${SCREEN_NAMES.join('|')})(\\s*(?:화면|페이지|메뉴|탭))?(?:을|를|으로|로)?\\s*(?:좀\\s*)?(열어|띄워|들어가|이동|보여)${SAY}`).exec(text.trim());
  return m && (m[2] || m[1] === '작업함' || (m[3] !== '보여' && m[1] !== '오늘')) ? (m[1] as (typeof SCREEN_NAMES)[number]) : null;
}

/** 웹으로는 열 수 없는 컴퓨터 프로그램 */
const PROGRAMS = new Set('계산기 메모장 그림판 탐색기 파인더 구글크롬 포토샵 일러스트레이터 일러스트 프리미어 파워쉘 터미널 이클립스 인텔리제이 작업관리자 제어판 크롬 엣지 사파리 스팀 한글'.split(' ').map(key));
export const isProgram = (name: string) => PROGRAMS.has(key(name)) || (!!knownApp(name) && !knownApp(name)!.common && !siteOf(name));
export const webSearch = (name: string) => `https://www.google.com/search?q=${encodeURIComponent(name)}`;

const WEB_PLACE = /(?:^|\s)(?:(?:컴퓨터|피씨|pc|데스크\s*[탑톱]|노트북|브라우저|웹|인터넷|(?:구글\s*)?크롬)(?:에서|으로|로)|새\s*(?:탭|창)(?:에서|으로|에|로)?)(?=\s)/gi;
/** "컴퓨터에서 유튜브 열어", "새 탭으로 네이버 열어줘": 어디서 열지 말한 것을 떼고, 웹으로 열라는 뜻인지 함께 준다 */
export function webPlace(text: string): { text: string; web: boolean } {
  const rest = text.replace(WEB_PLACE, ' ').replace(/\s+/g, ' ').trim();
  return { text: rest, web: rest !== text.replace(/\s+/g, ' ').trim() };
}

/** 이름표에 없어도 앱 이름으로 볼까(“크림 열어줘”). “루틴·사이트·불”처럼 앱이 아닌 말과 긴 문장은 뺀다 */
export function looksLikeApp(r: OpenAppRequest): boolean {
  if (r.weak || knownApp(r.name)?.common) return false;
  if (r.explicit) return true;
  const last = r.name.split(/\s+/).at(-1)!;
  return key(r.name).length >= 2 && r.name.length <= 15 && r.name.split(/\s+/).length <= 3 && !NOT_APPS.has(key(r.name)) && !NOT_APPS.has(key(last));
}

/** 아는 것을 여는 말인가. 호출어를 잘못 받아 적었을 때("냉 유튜브 열어줘") 부른 것으로 볼지 정한다(D-95) */
export function opensKnown(text: string): boolean {
  const t = webPlace(text).text;
  const file = parseFileFind(text);
  if (parseAddress(t) || parseSiteSearch(t) || parseScreen(text) || (file && (file.query || file.openFolder))) return true;
  const r = parseOpenApp(t);
  return !!r && (!!siteOf(r.name) || isProgram(r.name) || knownApp(r.name)?.common === false);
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
