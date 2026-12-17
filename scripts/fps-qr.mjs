// QR 변신 중 fps: 대기 상태 4초 vs QR 들어가기·나오기를 반복하는 4초를 비교한다(fps-gpu.mjs 와 같은 GPU 설정).
// 엔진의 그리기 함수를 감싸 실제로 그린 프레임 수와 프레임당 작업 시간을 잰다. 로컬 데모가 떠 있어야 한다. 결과: docs/shots/qr/fps.json
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';

const BASE = process.env.RANG_URL ?? 'http://localhost:5173';
const browser = await chromium.launch({
  headless: true,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--enable-unsafe-webgpu'],
});
const out = [];
for (const [w, h, tier, dpr] of [
  [1280, 800, 'high', 1],
  [375, 812, 'medium', 2],
]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login?nointro`);
  await page.request.post(`${BASE}/api/auth/login`, { data: { password: 'demo', remember: false } });
  await page.evaluate(() =>
    localStorage.setItem(
      'rang.briefedOn',
      new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date()),
    ),
  );
  await page.goto(`${BASE}/?nointro&tier=${tier}`);
  await page.waitForFunction(() => window.__rangFace?.isReady?.(), null, { timeout: 30_000 });
  await page.waitForTimeout(1500);
  const gpu = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
  });
  const r = await page.evaluate(async () => {
    const e = window.__rangFace;
    const frames = [];
    const orig = e.draw.bind(e);
    e.draw = (now) => {
      const t0 = performance.now();
      orig(now);
      e.renderer.getContext().finish?.();
      frames.push({ at: t0, ms: performance.now() - t0 });
    };
    const measure = async (ms, during) => {
      frames.length = 0;
      const start = performance.now();
      let stop = false;
      const work = during?.(() => stop);
      await new Promise((res) => setTimeout(res, ms));
      stop = true;
      await work;
      const list = frames.filter((f) => f.at >= start);
      const sorted = list.map((f) => f.ms).sort((a, b) => a - b);
      return {
        fps: Math.round((list.length * 1000) / ms),
        frames: list.length,
        medianWorkMs: Math.round((sorted[Math.floor(sorted.length / 2)] ?? 0) * 100) / 100,
        p95WorkMs: Math.round((sorted[Math.floor(sorted.length * 0.95)] ?? 0) * 100) / 100,
      };
    };
    const idle = await measure(4000);
    const qr = await measure(4000, async (stopped) => {
      const until = (v) =>
        new Promise((res) => {
          const i = setInterval(() => {
            if (e.getQrInfo().mix === v || stopped()) {
              clearInterval(i);
              res();
            }
          }, 16);
        });
      while (!stopped()) {
        e.showQr('https://rang.dlacoaud96.workers.dev/pair?c=Ab3dEf6hIj9kLm0nOp');
        await until(1);
        e.hideQr();
        await until(0);
      }
    });
    e.draw = orig;
    return { idle, qr, tier: e.getTier() };
  });
  out.push({ viewport: `${w}x${h}@${dpr}x`, requestedTier: tier, gpu, ...r });
  console.info(
    `${w}x${h} ${tier}(${r.tier}) · 대기 ${r.idle.fps}fps ${r.idle.medianWorkMs}ms · QR 전환 ${r.qr.fps}fps ${r.qr.medianWorkMs}ms (p95 ${r.qr.p95WorkMs}ms)`,
  );
  await ctx.close();
}
await browser.close();
mkdirSync('docs/shots/qr', { recursive: true });
writeFileSync(
  'docs/shots/qr/fps.json',
  JSON.stringify(
    {
      at: new Date().toISOString(),
      note: '이 개발 PC의 GPU(헤드리스 크롬). 휴대폰 실기기 아님. 작업 시간은 gl.finish 까지 포함',
      runs: out,
    },
    null,
    2,
  ),
);
