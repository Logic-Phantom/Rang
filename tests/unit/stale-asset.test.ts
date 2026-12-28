// 배포 직후 스크립트 자리에 HTML 이 와도 검은 화면에 갇히지 않는다(2026-12-28 운영에서 겪음, D-80)
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { createHarness } from '../helpers/harness';

const JS = () => new Response('ok()', { headers: { 'content-type': 'text/javascript', 'cache-control': 'immutable' } });
const HTML = () => new Response('<html>', { headers: { 'content-type': 'text/html' } });

function worker(replies: (() => Response)[], stored?: () => Response) {
  const on: Record<string, (e: unknown) => void> = {};
  const saved: string[] = [];
  const asked: (string | undefined)[] = [];
  const caches = { match: async () => stored?.(), open: async () => ({ put: async (_: unknown, r: Response) => void saved.push(await r.text()) }) };
  const fetch = async (_: unknown, o?: { cache?: string }) => {
    asked.push(o?.cache);
    return (replies.shift() ?? HTML)();
  };
  vm.runInNewContext(readFileSync('public/sw.js', 'utf8'), { self: { addEventListener: (k: string, f: (e: unknown) => void) => (on[k] = f) }, caches, fetch, URL, Response, location: { origin: 'https://r.test' }, setTimeout: (f: () => void) => setTimeout(f, 0) });
  const get = async () => {
    let out: Promise<Response> | undefined;
    on.fetch!({ request: { url: 'https://r.test/assets/index-a.js', method: 'GET', mode: 'cors' }, respondWith: (p: Promise<Response>) => (out = p) });
    const res = await out!;
    await new Promise((r) => setTimeout(r, 0));
    return res;
  };
  return { get, saved, asked };
}

describe('서비스 워커: 화면 파일', () => {
  it('HTML 이 오면 저장하지 않고 새로 받아 온다', async () => {
    const w = worker([HTML, HTML, JS]);
    expect(await (await w.get()).text()).toBe('ok()');
    expect(w.asked).toEqual([undefined, 'reload', 'reload']);
    expect(w.saved).toEqual(['ok()']);
  });
  it('이미 HTML 이 저장된 기기도 스스로 낫는다', async () => {
    const w = worker([HTML, JS], HTML);
    expect(await (await w.get()).text()).toBe('ok()');
  });
  it('제대로 저장된 파일은 다시 받지 않고, 끝내 못 받으면 저장하지 않는다', async () => {
    const a = worker([], JS);
    expect(await (await a.get()).text()).toBe('ok()');
    expect(a.asked).toEqual([]);
    const b = worker([]);
    expect((await b.get()).status).toBe(503);
    expect(b.saved).toEqual([]);
  });
});

describe('서버: 없는 화면 파일', () => {
  it('앱 껍데기 대신 저장하지 않는 404 를 주고, 있는 파일은 그대로 준다', async () => {
    const h = await createHarness({ env: { ASSETS: { fetch: async (r: Request) => (r.url.includes('index-a') ? JS() : HTML()) } } });
    const missing = await h.request('GET', '/assets/none.js');
    expect([missing.status, missing.headers.get('cache-control')]).toEqual([404, 'no-store']);
    const real = await h.request('GET', '/assets/index-a.js');
    expect([real.status, real.headers.get('cache-control'), await real.text()]).toEqual([200, 'immutable', 'ok()']);
  });
});
