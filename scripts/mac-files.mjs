#!/usr/bin/env node
// 맥 파일 도우미(D-93). 랭을 연 브라우저가 이 맥의 파일을 이름으로 찾고 열게 해 준다.
//
//   npm run mac:files                # 지금 창에서 켜기(시험용)
//   npm run mac:files -- --install   # 로그인할 때 저절로 켜기(~/.rang 에 복사, LaunchAgent 등록)
//   npm run mac:files -- --uninstall # 끄고 지우기
//
// 안전:
// - 127.0.0.1 에서만 듣는다. 랭 주소(Origin)에서 온 요청만 받고, Host 도 확인한다(다른 사이트·DNS 바꿔치기 막기).
// - 파일 내용은 읽지 않는다. 이름·폴더·고친 날만 브라우저에 주고, 랭 서버로는 보내지 않는다.
// - 여는 것은 방금 찾아 준 파일뿐이다(경로를 받지 않는다). 프로그램·스크립트는 실행하지 않고 Finder 에서 보여만 준다.
// - ~/Library, 숨김 폴더, node_modules 는 찾지 않는다. 지우기·옮기기·고치기는 없다.
import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PORT = 47321;
const ORIGIN = 'https://rang.dlacoaud96.workers.dev';
const LABEL = 'com.logicphantom.rang.files';
const MAX = 8;
const FOLDERS = ['Downloads', 'Documents', 'Desktop', 'Pictures'];
/** 그냥 열어도 되는 문서·그림·소리. 나머지는 Finder 에서 보여만 준다 */
export const SAFE = new Set('pdf doc docx xls xlsx ppt pptx hwp hwpx key pages numbers txt md rtf csv png jpg jpeg gif heic webp bmp tiff mp3 m4a wav mp4 mov m4v'.split(' '));
const KIND = { ppt: ['ppt', 'pptx', 'key'], excel: ['xls', 'xlsx', 'numbers', 'csv'], word: ['doc', 'docx', 'pages'], pdf: ['pdf'], hwp: ['hwp', 'hwpx'] };

/** 낱말이 이름에 모두 든 파일. 따옴표와 별표는 검색식을 깨므로 뺀다 */
export function spotlightQuery(query) {
  const words = query.replace(/["'\\*]/g, ' ').split(/\s+/).filter(Boolean).slice(0, 6);
  return words.length ? words.map((w) => `kMDItemFSName == "*${w}*"cd`).join(' && ') : null;
}
export const hidden = (rel) => rel.split('/').some((p) => p.startsWith('.') || p === 'node_modules') || /^Library\//.test(rel);

export function mdfind(query, dir) {
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/mdfind', ['-onlyin', dir, query], { timeout: 10_000, maxBuffer: 16 * 1024 * 1024 }, (err, out) => (err ? reject(err) : resolve(out.split('\n').filter(Boolean))));
  });
}
export const openWith = (args) => new Promise((resolve, reject) => execFile('/usr/bin/open', args, { timeout: 10_000 }, (err) => (err ? reject(err) : resolve())));

/** 이름으로 찾은 파일을 최근 것부터. 잘못된 물음이면 null */
export async function findFiles({ query, folder, kind }, { home = homedir(), search = mdfind } = {}) {
  const q = typeof query === 'string' ? spotlightQuery(query.slice(0, 80)) : null;
  if (!q || (folder !== undefined && !FOLDERS.includes(folder)) || (kind !== undefined && !Object.hasOwn(KIND, kind))) return null;
  const rows = [];
  for (const path of await search(q, folder ? join(home, folder) : home)) {
    const rel = relative(home, path);
    if (rel.startsWith('..') || hidden(rel)) continue;
    if (kind && !KIND[kind].includes(extname(path).slice(1).toLowerCase())) continue;
    let at = 0;
    try {
      at = statSync(path).mtimeMs;
    } catch {
      /* 권한이 없으면 날짜만 모른다 */
    }
    rows.push({ path, rel, at });
  }
  return rows.sort((a, b) => b.at - a.at);
}

export function createHelper({ origin = ORIGIN, port = PORT, home = homedir(), search = mdfind, open = openWith } = {}) {
  /** 찾아 준 파일: 번호 → 경로. 최근 200개만 */
  const known = new Map();

  async function find(input) {
    const rows = await findFiles(input, { home, search });
    if (!rows) return null;
    const files = rows.slice(0, MAX).map(({ path, rel, at }) => {
      const id = randomUUID();
      known.set(id, path);
      const dir = dirname(rel);
      return { id, name: basename(path).normalize('NFC'), folder: (dir === '.' ? '~' : `~/${dir}`).normalize('NFC'), modifiedAt: at ? new Date(at).toISOString() : null, canOpen: SAFE.has(extname(path).slice(1).toLowerCase()) };
    });
    while (known.size > 200) known.delete(known.keys().next().value);
    return { files, total: rows.length };
  }

  async function act({ id, reveal }) {
    const path = known.get(id);
    if (!path) return null;
    const show = reveal === true || !SAFE.has(extname(path).slice(1).toLowerCase());
    await open(show ? ['-R', path] : [path]);
    return { opened: !show };
  }
  const openFolder = async ({ folder }) => (FOLDERS.includes(folder) ? (await open([join(home, folder)]), { opened: true }) : null);

  const routes = { '/find': find, '/open': act, '/folder': openFolder };
  return createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    if (req.headers.origin !== origin || req.headers.host !== `127.0.0.1:${req.socket.localPort ?? port}`) return send(403, { ok: false });
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('vary', 'origin');
    if (req.method === 'OPTIONS') {
      res.setHeader('access-control-allow-methods', 'POST');
      res.setHeader('access-control-allow-headers', 'content-type');
      res.setHeader('access-control-allow-private-network', 'true');
      return send(204);
    }
    const run = Object.hasOwn(routes, req.url) ? routes[req.url] : null;
    if (req.method !== 'POST' || !run || !/^application\/json\b/.test(req.headers['content-type'] ?? '')) return send(404, { ok: false });
    try {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 2000) return send(413, { ok: false });
      }
      const body = JSON.parse(raw);
      const data = body && typeof body === 'object' ? await run(body) : null;
      send(data ? 200 : 400, data ? { ok: true, data } : { ok: false });
    } catch (e) {
      console.error(new Date().toISOString(), req.url, e.code ?? e.name);
      send(e instanceof SyntaxError ? 400 : 500, { ok: false });
    }
  });
}

const DIR = join(homedir(), '.rang');
const COPY = join(DIR, 'mac-files.mjs');
const PLIST = join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const domain = () => `gui/${process.getuid()}`;
const quiet = (args) => {
  try {
    execFileSync('/bin/launchctl', args, { stdio: 'ignore' });
  } catch {
    /* 등록돼 있지 않음 */
  }
};

function install() {
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  mkdirSync(dirname(PLIST), { recursive: true });
  // 저장소가 데스크톱에 있으면 로그인 때 켜진 프로그램은 읽을 권한이 없다 → 홈의 .rang 으로 복사해 쓴다
  copyFileSync(fileURLToPath(import.meta.url), COPY);
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  // 버전이 붙은 경로 대신 PATH 의 node 를 쓴다(올려도 그대로 돌게)
  const node = (process.env.PATH ?? '').split(delimiter).map((d) => join(d, 'node')).find((p) => p.startsWith('/') && !p.includes('node_modules') && existsSync(p)) ?? process.execPath;
  writeFileSync(
    PLIST,
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>${esc(node)}</string><string>${esc(COPY)}</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>60</integer>
  <key>StandardErrorPath</key><string>${esc(join(DIR, 'mac-files.log'))}</string>
</dict></plist>
`,
  );
  quiet(['bootout', `${domain()}/${LABEL}`]);
  execFileSync('/bin/launchctl', ['bootstrap', domain(), PLIST], { stdio: 'inherit' });
  console.log(`맥 파일 도우미를 켰습니다. 로그인할 때마다 저절로 켜집니다.\n끄고 지우기: npm run mac:files -- --uninstall`);
}
function uninstall() {
  quiet(['bootout', `${domain()}/${LABEL}`]);
  rmSync(PLIST, { force: true });
  rmSync(COPY, { force: true });
  console.log('맥 파일 도우미를 끄고 지웠습니다.');
}

// 맥용 랭(mac/brain.ts)에 묶여 들어갔을 때는 켜지 않는다
if (process.argv[1] && basename(process.argv[1]) === 'mac-files.mjs' && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.platform !== 'darwin') {
    console.error('맥에서만 쓸 수 있습니다.');
    process.exit(1);
  }
  if (process.argv.includes('--install')) install();
  else if (process.argv.includes('--uninstall')) uninstall();
  else
    createHelper()
      .on('error', (e) => {
        console.error(e.code === 'EADDRINUSE' ? '이미 켜져 있습니다.' : e.message);
        process.exit(e.code === 'EADDRINUSE' ? 0 : 1);
      })
      .listen(PORT, '127.0.0.1', () => console.log(`맥 파일 도우미 · 127.0.0.1:${PORT}`));
}
