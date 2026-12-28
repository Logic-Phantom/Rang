// 배포 직후 스크립트 자리에 HTML 이 와도 검은 화면에 갇히지 않는다(2026-12-28 운영에서 겪음, D-80)
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SERVER_PATH } from '../../worker/src/app';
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

describe('서버: 파일이 아닌 주소', () => {
  const setup = async () => {
    const asked: string[] = [];
    const h = await createHarness({ env: { ASSETS: { fetch: async (r: Request) => (asked.push(new URL(r.url).pathname), HTML()) } } });
    return { h, asked };
  };
  it('없는 파일은 앱 껍데기 대신 저장하지 않는 404', async () => {
    const { h, asked } = await setup();
    for (const p of ['/assets/none.js', '/assets/none', '/fonts/none.woff2', '/none.png']) {
      const r = await h.request('GET', p);
      expect([p, r.status, r.headers.get('cache-control')]).toEqual([p, 404, 'no-store']);
    }
    expect(asked).toEqual([]);
  });
  it('화면 주소는 앱 껍데기, API 는 그대로 서버가 답한다', async () => {
    const { h, asked } = await setup();
    for (const p of ['/settings', '/tasks?x=1', '/life']) expect(await (await h.request('GET', p)).text()).toBe('<html>');
    expect(asked).toEqual(['/', '/', '/']);
    const api = await h.request('GET', '/api/none');
    expect(api.headers.get('content-type')).toContain('json');
    expect(asked).toHaveLength(3);
  });
  it('서버가 답하는 주소 목록이 배포 설정과 같다', () => {
    const list = JSON.parse(/"run_worker_first": (\[[^\]]*\])/.exec(readFileSync('wrangler.jsonc', 'utf8'))![1]!) as string[];
    for (const p of list) expect([p, SERVER_PATH.test(p.replace('*', 'x'))]).toEqual([p, true]);
    for (const p of ['/', '/settings', '/assets/a.js', '/apiary', '/mcp-guide']) expect([p, SERVER_PATH.test(p)]).toEqual([p, false]);
  });
});
