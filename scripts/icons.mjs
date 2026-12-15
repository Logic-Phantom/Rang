// PWA 아이콘: 로그인 화면의 두상만 보이게 글자·폼을 숨기고 정사각 뷰포트로 찍는다. 로컬 데모(npm run dev:demo)가 떠 있어야 한다.
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const BASE = process.env.RANG_URL ?? 'http://localhost:5173';
mkdirSync('public/icons', { recursive: true });
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

async function icon(size, file, scale) {
  const ctx = await browser.newContext({ viewport: { width: size, height: size }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login?nointro&still&tier=high&frame=0,0.06,${scale}`);
  await page.addStyleTag({ content: '.login > :not(.stage),.inapp{visibility:hidden!important}.login .stage{position:fixed!important;inset:0!important;height:auto!important;margin:0!important}' });
  await page.waitForFunction(() => window.__rangFace?.isReady?.(), null, { timeout: 30_000 });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `public/icons/${file}` });
  await ctx.close();
}
await icon(512, 'icon-512.png', 1.05);
await icon(192, 'icon-192.png', 1.05);
await icon(512, 'icon-maskable-512.png', 0.8);
await browser.close();
console.info('완료: public/icons');
