// 맥용 랭의 판단(D-94). 앱(Rang.swift)이 들은 말을 한 줄 JSON 으로 주면, 호출어·말 끝·할 일을 정하고 연다.
// 호출어(wake.ts)·말 끝(pause.ts)·알아듣기(parser.ts)는 웹의 랭과 같은 코드를 쓴다. 서버에 묻지 않는다.
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { isProgram, key, knownApp, opensKnown, parseAddress, parseFileFind, parseOpenApp, SCREEN_PATHS, searchUrl, siteOf, webPlace, webSearch, withoutMine, type FileKind, type MacFolder } from '../shared/openApp';
import { dropMaybe, matchWake, maybeWake } from '../src/voice/wake';
import { quietAfter } from '../src/voice/pause';
import { objectJosa } from './josa';
import { parseIntent, type Parsed } from '../worker/src/agent/parser';
// @ts-expect-error 타입 없는 mjs
import { findFiles, mdfind, openWith } from '../scripts/mac-files.mjs';

const RANG = 'https://rang.dlacoaud96.workers.dev';
/** 부르기만 하고 말이 없을 때 기다리는 시간 */
const WAKE_ONLY_MS = 6000;

export interface Deps {
  open: (args: string[]) => Promise<void>;
  files: (q: { query: string; folder?: MacFolder; kind?: FileKind }) => Promise<{ path: string; rel: string }[] | null>;
  /** 이 맥에 설치한 앱을 보이는 이름으로 찾는다("계산기") */
  appNamed: (name: string) => Promise<string | null>;
  home: string;
  /** 내 주소를 적어 둔 파일의 내용(D-95). 없으면 빈 글 */
  mine?: () => Promise<string>;
}

/** 맥 앱의 이름. 설치돼 있지 않으면 open 이 실패하고 웹으로 넘어간다 */
const MAC_APPS: Record<string, string> = {
  카카오톡: 'KakaoTalk', 크롬: 'Google Chrome', 구글크롬: 'Google Chrome', 사파리: 'Safari', 파인더: 'Finder', 탐색기: 'Finder', 터미널: 'Terminal', 계산기: 'Calculator', 메모장: 'TextEdit',
  이클립스: 'Eclipse', 스팀: 'Steam', '스팀 상점': 'Steam', 디스코드: 'Discord', 슬랙: 'Slack', 노션: 'Notion', 피그마: 'Figma', 텔레그램: 'Telegram', 줌: 'zoom.us', 스포티파이: 'Spotify',
  '마이크로소프트 워드': 'Microsoft Word', '마이크로소프트 엑셀': 'Microsoft Excel', 파워포인트: 'Microsoft PowerPoint', '마이크로소프트 팀즈': 'Microsoft Teams', 클로드: 'Claude', 챗지피티: 'ChatGPT',
};

/** 내 주소 파일: 한 줄에 "이름 = https://…". "구글 계정 = 2"는 브라우저에 로그인한 두 번째 구글 계정 */
export function readMine(file: string): { at: Map<string, { name: string; url: string }>; account: number } {
  const at = new Map<string, { name: string; url: string }>();
  let account = 0;
  for (const line of file.split(/\r?\n/)) {
    const m = /^\s*([^#=][^=]*?)\s*=\s*(\S+)\s*$/.exec(line);
    if (!m) continue;
    if (key(m[1]!) === '구글계정') account = /^[1-9]$/.test(m[2]!) ? Number(m[2]) - 1 : 0;
    else if (URL.canParse(m[2]!) && m[2]!.startsWith('https://')) at.set(key(m[1]!), { name: m[1]!, url: m[2]! });
  }
  return { at, account };
}
/** 구글 주소를 고른 계정으로. 검색(www)과 유튜브는 그대로 */
export function asAccount(url: string, account: number): string {
  const u = new URL(url);
  if (!account || !/^(?:drive|mail|calendar|docs|photos|keep|contacts|meet)\.google\.com$/.test(u.hostname)) return url;
  u.searchParams.set('authuser', String(account));
  return u.href;
}

/** "랭"은 한 글자라 인식기가 통째로 빠뜨리기도 한다. 말 전체가 아는 것을 여는 부탁이면 부르지 않았어도 연다(D-95). 파일 찾기와 긴 말은 뺀다 */
const ORDER = /(?:열어|틀어|켜|띄워|들어가)\s*(?:줘|봐|주세요|줄래)(?:요)?[\s.!~]*$/;
export const directOrder = (t: string) => t.trim().length <= 30 && ORDER.test(t) && !parseFileFind(t) && opensKnown(t);

export function heard(text: string, awake: boolean): { wake: boolean; command: string; quiet: number; maybe?: true; direct?: true } {
  const m = matchWake(text);
  const wake = awake || m.matched;
  const command = m.matched ? m.command : awake ? dropMaybe(text) : '';
  if (!wake && maybeWake(text)) return { wake, command, quiet: WAKE_ONLY_MS, maybe: true };
  // "아 유튜브 열어줘": "랭"이 짧은 다른 말로 적혔으면 떼고 본다
  const order = [text.trim(), text.trim().replace(/^\S{1,2}[\s,.]+/, '')].find(directOrder);
  if (!wake && order) return { wake, command: order, quiet: quietAfter(order, false), direct: true };
  return { wake, command, quiet: command ? quietAfter(command, false) : WAKE_ONLY_MS };
}

async function openApp(name: string, d: Deps): Promise<boolean> {
  const tryOpen = (args: string[]) => d.open(args).then(() => true, () => false);
  const mac = MAC_APPS[name.replace(/^구글\s+크롬$/, '구글크롬')] ?? MAC_APPS[knownApp(name)?.name ?? ''];
  if (mac && (await tryOpen(['-a', mac]))) return true;
  const path = await d.appNamed(name).catch(() => null);
  return !!path && tryOpen([path]);
}

/** 말 하나를 실행하고, 소리 내어 할 말을 돌려준다 */
export async function run(text: string, d: Deps, now = new Date()): Promise<string> {
  const mine = readMine((await d.mine?.().catch(() => '')) ?? '');
  const to: Deps = { ...d, open: (args) => d.open(args.map((a) => (a.startsWith('https://') ? asAccount(a, mine.account) : a))) };
  // 내가 적어 둔 이름이 먼저다
  const asked = parseOpenApp(webPlace(text).text);
  const own = asked && mine.at.get(key(withoutMine(asked.name)));
  if (own) {
    await to.open([own.url]);
    return `${objectJosa(own.name)} 열게요.`;
  }
  const say = await act(parseIntent(text, now), text, to);
  return say.replace(/[“”]/g, '');
}

async function act(p: Parsed, text: string, d: Deps): Promise<string> {
  const web = async (url: string, what: string) => {
    if (!/^https:\/\//.test(url)) throw new Error('https 가 아님');
    await d.open([url]);
    return `${what} 열게요.`;
  };
  if (p.kind === 'multi') {
    const out: string[] = [];
    for (const x of p.parts) out.push(await act(x as Parsed, text, d));
    return out.join(' ');
  }
  if (p.kind === 'clarify') return p.question;
  // 지금 시각·"그만" 같은 것은 바로
  if (p.kind === 'reply' && p.intent !== 'repeat') return p.intent === 'stop' ? '' : p.polite;
  if (p.kind === 'tool' && p.tool === 'screen_open') {
    const name = String(p.args.name) as keyof typeof SCREEN_PATHS;
    return web(RANG + SCREEN_PATHS[name], `랭의 ${name} 화면을`);
  }
  if (p.kind === 'tool' && p.tool === 'app_open' && p.args.mine) {
    const { name } = p.args as { name: string };
    if (name === '깃허브') return web('https://github.com/', '깃허브를');
    return `${name} 주소를 아직 몰라요. 메뉴 막대의 랭에서 내 주소 적어 두기를 눌러 적어 주세요.`;
  }
  if (p.kind !== 'tool' || p.tool !== 'app_open') {
    // 여는 말이 아니면 랭 화면으로. 입력창에 채우기만 한다
    await d.open([`${RANG}/#ask=${encodeURIComponent(text.slice(0, 500))}`]);
    return '랭 화면에 적어 둘게요. 확인하고 보내 주세요.';
  }
  const a = p.args as { name: string; query?: string; web?: boolean; address?: boolean; file?: 'local' | 'drive' | 'any'; folder?: MacFolder; fileKind?: FileKind };
  if (a.address) {
    const url = parseAddress(webPlace(text).text);
    return url ? web(url, objectJosa(a.name)) : '주소를 다시 말해 주세요.';
  }
  if (a.file) {
    if (!a.query) {
      await d.open([`${d.home}/${a.folder}`]);
      return '폴더를 열게요.';
    }
    const drive = () => web(searchUrl('구글 드라이브', a.query!)!, '드라이브에서 찾은 화면을');
    if (a.file === 'drive') return drive();
    const rows = (await d.files({ query: a.query, folder: a.folder, kind: a.fileKind })) ?? [];
    if (!rows.length) return a.file === 'any' ? `맥에는 없어서 ${await drive()}` : `이 맥에는 이름에 ${a.query} 들어간 파일이 없어요.`;
    await d.open(['-R', rows[0]!.path]);
    const name = rows[0]!.rel.split('/').at(-1)!.normalize('NFC').replace(/\.[a-z0-9]+$/i, '');
    return rows.length === 1 ? `찾았어요. ${name}, Finder에서 보여 드릴게요.` : `${rows.length}개 찾았어요. 가장 최근 것은 ${name}, Finder에서 보여 드릴게요.`;
  }
  const site = siteOf(a.name);
  const found = a.query && site && searchUrl(site.name, a.query);
  if (found) return web(found, `${site.name}에서 찾은 화면을`);
  // "유튜브 사이트 열어"·"크롬에서 …"는 웹, 아니면 설치한 앱 먼저
  if (!a.web && (await openApp(a.name, d))) return `${objectJosa(a.name)} 열게요.`;
  if (site) return web(site.web, objectJosa(site.name));
  if (isProgram(a.name)) return `이 맥에 ${a.name} 앱이 없어요.`;
  return web(webSearch(a.name), `${a.name} 주소를 몰라서, 구글에서 찾은 화면을`);
}

const real: Deps = {
  open: openWith,
  files: (q) => findFiles(q),
  appNamed: async (name) => {
    const q = name.replace(/["'\\*]/g, '').trim();
    if (!q) return null;
    const hit: string[] = await mdfind(`kMDItemContentType == "com.apple.application-bundle" && kMDItemDisplayName == "${q}"cd`, '/');
    return hit.find((p) => /^(?:\/System)?\/Applications\/(?:Utilities\/)?[^/]+\.app$/.test(p)) ?? null;
  },
  home: process.env.HOME ?? '',
  mine: () => readFile(`${process.env.HOME}/.rang/my-sites.txt`, 'utf8'),
};

/** 앱이 주는 한 줄 JSON 을 차례로 처리한다 */
export function serve(): void {
  createInterface({ input: process.stdin }).on('line', async (line) => {
    const out = (o: unknown) => process.stdout.write(`${JSON.stringify(o)}\n`);
    let id = 0;
    try {
      const m = JSON.parse(line) as { id: number; op: 'heard' | 'run'; text: string; awake?: boolean };
      id = m.id;
      if (m.op === 'heard') out({ id, ...heard(m.text, !!m.awake) });
      else out({ id, say: await run(m.text, real) });
    } catch {
      out({ id, say: '열지 못했어요. 다시 말해 주세요.' });
    }
  }).on('close', () => process.exit(0));
}
