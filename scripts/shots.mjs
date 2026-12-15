// 디자인 검수 스크린샷 + PWA 아이콘 생성. 로컬 데모(npm run dev:demo)가 떠 있어야 한다.
// 결과: docs/shots/{360,768,1280}-{상태}.png, public/icons/*.png, docs/shots/fps.json
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';

const BASE = process.env.RANG_URL ?? 'http://localhost:5173';
const STATES = ['idle', 'listening', 'thinking', 'working', 'speaking', 'alert'];
mkdirSync('docs/shots', { recursive: true });
mkdirSync('public/icons', { recursive: true });

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });

async function loggedInPage(viewport, extra = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: 'no-preference', ...extra });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login?nointro`);
  const res = await page.request.post(`${BASE}/api/auth/login`, { data: { password: 'demo', remember: false } });
  if (!res.ok()) throw new Error('데모 로그인 실패: ' + res.status());
  // 선제 브리핑이 화면을 덮지 않게 오늘 날짜로 표시
  await page.evaluate(() => localStorage.setItem('rang.briefedOn', new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())));
  return { ctx, page };
}

for (const width of [360, 768, 1280]) {
  const height = width === 1280 ? 800 : width === 768 ? 1024 : 780;
  const { ctx, page } = await loggedInPage({ width, height }, width < 800 ? { isMobile: true, hasTouch: true } : {});
  await page.goto(`${BASE}/?nointro&debug=face`);
  await page.waitForSelector('canvas');
  await page.waitForTimeout(2500);
  for (const [i, s] of STATES.entries()) {
    await page.keyboard.press(String(i + 1));
    await page.waitForTimeout(900);
    await page.evaluate(() => document.querySelector('.debug')?.setAttribute('style', 'display:none'));
    await page.screenshot({ path: `docs/shots/${width}-${s}.png` });
    await page.evaluate(() => document.querySelector('.debug')?.removeAttribute('style'));
  }
  await ctx.close();
}

// fps: 375px 휴대폰 뷰포트 + CPU 4배 감속(중간급 안드로이드 근사). 헤드리스는 소프트웨어 GL(SwiftShader)이라 실제 기기보다 느리게 나온다.
{
  const { ctx, page } = await loggedInPage({ width: 375, height: 812 }, { isMobile: true, hasTouch: true });
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.goto(`${BASE}/?nointro&debug=face&tier=medium`);
  await page.waitForTimeout(5000);
  const text = await page.locator('.debug div').last().textContent();
  writeFileSync('docs/shots/fps.json', JSON.stringify({ at: new Date().toISOString(), viewport: '375x812', cpuThrottle: 4, gl: 'SwiftShader(headless)', reading: text }, null, 2));
  console.info('fps(중간 등급, CPU 4x, SwiftShader):', text);
  await ctx.close();
}

// PWA 아이콘: 두상만 보이게 글자·입력창을 숨기고 정사각 뷰포트로 찍는다
async function icon(size, file, scale) {
  const ctx = await browser.newContext({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login?nointro&still&tier=high&mode=mixed&frame=0,0.06,${scale}`);
  await page.addStyleTag({ content: '.hero,form,.inapp{display:none!important}' });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `public/icons/${file}` });
  await ctx.close();
}
await icon(512, 'icon-512.png', 1.05);
await icon(192, 'icon-192.png', 1.05);
await icon(512, 'icon-maskable-512.png', 0.8);

await browser.close();
console.info('완료: docs/shots, public/icons');
