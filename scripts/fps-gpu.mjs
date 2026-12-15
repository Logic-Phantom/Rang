// 실제 GPU(이 PC)로 fps 측정: 헤드리스 크롬 + 하드웨어 가속. 로컬 데모가 떠 있어야 한다. 결과는 docs/shots/fps.json 의 gpu 항목.
import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';

const BASE = process.env.RANG_URL ?? 'http://localhost:5173';
const browser = await chromium.launch({ headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--enable-unsafe-webgpu'] });
const out = [];
for (const [w, h, tier] of [
  [1280, 800, 'high'],
  [375, 812, 'medium'],
]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: w < 800 ? 2 : 1 });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login?nointro`);
  await page.request.post(`${BASE}/api/auth/login`, { data: { password: 'demo', remember: false } });
  await page.goto(`${BASE}/?nointro&debug=face&tier=${tier}`);
  await page.waitForFunction(() => window.__rangFace?.isReady?.(), null, { timeout: 30_000 });
  const gpu = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
  });
  await page.keyboard.press('1');
  await page.waitForTimeout(5000);
  const reading = await page.locator('.debug div').last().textContent();
  out.push({ viewport: `${w}x${h}@${w < 800 ? 2 : 1}x`, tier, gpu, reading });
  console.info(w, tier, gpu, reading);
  await ctx.close();
}
await browser.close();
const j = JSON.parse(readFileSync('docs/shots/fps.json', 'utf8'));
j.gpu = { at: new Date().toISOString(), note: '이 개발 PC의 실제 GPU(헤드리스 크롬). 휴대폰 실기기 아님', runs: out };
writeFileSync('docs/shots/fps.json', JSON.stringify(j, null, 2));
