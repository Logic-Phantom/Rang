// 디자인 개편 체크포인트 2: 화면 5개 × 폭 3개 스크린샷. 로컬 데모(npm run dev:demo)가 떠 있어야 한다.
// 사용: node scripts/shots-layout.mjs before|after  → docs/shots/layout/{before|after}/{폭}-{화면}.png
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const BASE = process.env.RANG_URL ?? 'http://localhost:5173';
const LABEL = process.argv[2] ?? 'after';
const OUT = `docs/shots/layout/${LABEL}`;
mkdirSync(OUT, { recursive: true });
const WIDTHS = [
  [360, 780],
  [768, 1024],
  [1280, 800],
];
const SCREENS = [
  ['login', '/login'],
  ['console', '/'],
  ['tasks', '/tasks'],
  ['memory', '/memory'],
  ['settings', '/settings'],
];

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
for (const [w, h] of WIDTHS) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, ...(w < 800 ? { isMobile: true, hasTouch: true } : {}) });
  const page = await ctx.newPage();
  // 1) 로그아웃 상태의 로그인 화면
  await page.goto(`${BASE}/login?nointro`);
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${OUT}/${w}-login.png` });
  // 2) 데모 로그인 뒤 나머지 화면
  const res = await page.request.post(`${BASE}/api/auth/login`, { data: { password: 'demo', remember: false } });
  if (!res.ok()) throw new Error('데모 로그인 실패: ' + res.status());
  await page.evaluate(() => localStorage.setItem('rang.briefedOn', new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())));
  for (const [name, path] of SCREENS.slice(1)) {
    await page.goto(`${BASE}${path}?nointro`);
    await page.waitForTimeout(name === 'console' ? 3000 : 1500);
    await page.screenshot({ path: `${OUT}/${w}-${name}.png` });
  }
  await ctx.close();
}
await browser.close();
console.info('완료:', OUT);
