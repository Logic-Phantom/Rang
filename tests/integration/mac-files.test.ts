// D-93: 맥 파일 찾기. 서버는 찾을 말만 주고, 파일은 브라우저가 맥의 도우미(127.0.0.1)에 묻는다.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error 타입 없는 mjs
import { createHelper, PORT, spotlightQuery } from '../../scripts/mac-files.mjs';
import type { ChatEvent } from '../../shared/types';
import { answerText, createHarness } from '../helpers/harness';

const ORIGIN = 'https://rang.dlacoaud96.workers.dev';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140.0 Safari/537.36';
const ask = async (text: string, userAgent = MAC) => {
  const h = await createHarness({ now: new Date('2027-01-01T05:00:00Z') });
  await h.login();
  const ev = (await h.chat(text, { voice: true, userAgent })) as unknown as ChatEvent[];
  return { text: answerText(ev), files: ev.find((e) => e.type === 'files'), card: ev.find((e) => e.type === 'handoff') };
};

describe('랭 서버', () => {
  it.each([
    ['내 맥에서 이력서 파일 찾아줘', { query: '이력서' }],
    ['맥에서 이력서 찾아줘', { query: '이력서' }],
    ['내 컴퓨터에서 계약서 pdf 찾아줘', { query: '계약서', kind: 'pdf' }],
    ['다운로드 폴더에서 계약서 찾아줘', { query: '계약서', folder: 'Downloads' }],
    ['바탕화면에 있는 메모 파일 찾아줘', { query: '메모', folder: 'Desktop' }],
    ['다운로드 폴더 열어줘', { query: '', folder: 'Downloads' }],
  ])('%s', async (t, want) => {
    const r = await ask(t);
    expect(r.files).toEqual({ type: 'files', ...want });
    expect(r.card).toBeUndefined();
  });
  it('어디인지 말하지 않으면 맥을 먼저 보고, 없을 때 열 드라이브 주소를 함께 준다', async () => {
    expect((await ask('이력서 파일 찾아줘')).files).toEqual({ type: 'files', query: '이력서', drive: `https://drive.google.com/drive/search?q=${encodeURIComponent('이력서')}` });
    expect((await ask('이력서 ppt 찾아줘')).files).toMatchObject({ query: '이력서', kind: 'ppt', drive: expect.stringContaining('ppt') });
  });
  it('드라이브라고 하면 드라이브만, 무엇인지 없으면 되묻고, 사이트는 그대로 연다', async () => {
    expect((await ask('드라이브에서 이력서 찾아줘')).files).toBeUndefined();
    expect((await ask('파일 찾아줘')).text).toContain('어떤 파일');
    expect((await ask('컴퓨터에서 유튜브 열어')).card).toMatchObject({ open: 'https://www.youtube.com/' });
  });
  it('휴대폰에서는 맥 파일을 찾는 척하지 않는다', async () => {
    const r = await ask('내 맥에서 이력서 찾아줘', 'Mozilla/5.0 (Linux; Android 16) Chrome/140.0 Mobile');
    expect(r.files).toBeUndefined();
    expect(r.text).toContain('그 맥에서');
  });
  it('화면의 보안 규칙이 도우미 주소 하나만 더 허용한다', () => {
    expect(readFileSync('public/_headers', 'utf8')).toContain(`connect-src 'self' http://127.0.0.1:${PORT};`);
    expect(readFileSync('src/lib/macFiles.ts', 'utf8')).toContain(`http://127.0.0.1:${PORT}`);
  });
});

describe('맥의 도우미', () => {
  const home = mkdtempSync(join(tmpdir(), 'rang-files-'));
  const put = (rel: string) => {
    mkdirSync(join(home, rel, '..'), { recursive: true });
    writeFileSync(join(home, rel), '비밀 내용');
    return join(home, rel);
  };
  const paths = ['Documents/이력서.pdf', 'Downloads/이력서.command', 'Library/이력서.pdf', '.ssh/이력서.txt', 'dev/node_modules/이력서.md'].map(put);
  const opened: string[][] = [];
  let server: Server;
  let port = 0;
  beforeAll(async () => {
    server = createHelper({ home, search: async () => [...paths, '/etc/이력서.pdf'], open: async (a: string[]) => void opened.push(a) });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => {
    server.close();
    rmSync(home, { recursive: true });
  });
  beforeEach(() => void (opened.length = 0));
  const call = (path: string, body: unknown, headers: Record<string, string> = {}, method = 'POST') =>
    new Promise<{ status: number; headers: Record<string, unknown>; raw: string; data: any }>((resolve, reject) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      const req = request({ host: '127.0.0.1', port, path, method, headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers } }, (res) => {
        let raw = '';
        res.on('data', (d) => (raw += d));
        res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, raw, data: raw ? JSON.parse(raw).data : null }));
      });
      req.on('error', reject);
      req.end(typeof body === 'string' ? body : JSON.stringify(body));
    });

  it('이름과 폴더만 주고, 숨김·Library·홈 밖은 뺀다', async () => {
    const r = await call('/find', { query: '이력서' });
    expect(r.data.files.map((f: { name: string }) => f.name).sort()).toEqual(['이력서.command', '이력서.pdf']);
    expect(r.raw).not.toContain('비밀 내용');
    expect(r.raw).not.toContain(home);
  });
  it('찾아 준 파일만 열고, 실행 파일은 보여만 준다', async () => {
    const { data } = await call('/find', { query: '이력서' });
    const id = (n: string) => data.files.find((f: { name: string }) => f.name === n).id;
    expect((await call('/open', { id: id('이력서.pdf') })).data).toEqual({ opened: true });
    expect((await call('/open', { id: id('이력서.command') })).data).toEqual({ opened: false });
    expect(opened).toEqual([[paths[0]], ['-R', paths[1]]]);
    for (const bad of [{ id: paths[0] }, { id: '-a' }, {}, { path: '/etc/passwd' }]) expect((await call('/open', bad)).status).toBe(400);
    expect(opened).toHaveLength(2);
  });
  it('정한 폴더만 연다', async () => {
    expect((await call('/folder', { folder: 'Downloads' })).status).toBe(200);
    for (const folder of ['../..', '/etc', '.ssh']) expect((await call('/folder', { folder })).status).toBe(400);
    expect(opened).toEqual([[join(home, 'Downloads')]]);
  });
  it('랭이 아닌 곳에서 온 요청은 거절한다', async () => {
    expect((await call('/find', { query: '이력서' }, { origin: 'https://evil.test' })).status).toBe(403);
    expect((await call('/find', { query: '이력서' }, { host: 'evil.test' })).status).toBe(403);
    expect((await call('/find', '', { origin: 'https://evil.test' }, 'OPTIONS')).headers['access-control-allow-origin']).toBeUndefined();
    expect((await call('/find', { query: '이력서' }, { 'content-type': 'text/plain' })).status).toBe(404);
    expect((await call('/find', '{', {})).status).toBe(400);
    expect((await call('/find', { query: 'a'.repeat(5000) })).status).toBe(413);
    expect((await call('/find', '', {}, 'OPTIONS')).headers).toMatchObject({ 'access-control-allow-origin': ORIGIN, 'access-control-allow-private-network': 'true' });
  });
  it('검색식에 끼어들 수 없다', () => {
    expect(spotlightQuery('이력서 2026')).toBe('kMDItemFSName == "*이력서*"cd && kMDItemFSName == "*2026*"cd');
    expect(spotlightQuery('a" || kMDItemFSName == "*')).not.toMatch(/"\s*\|\|/);
    expect(spotlightQuery('"*"')).toBeNull();
  });
});
