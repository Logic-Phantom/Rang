// 얼굴 QR 화면 검증: 360·672·768·1280 폭에서 로그인 두상 → 전환 중 → QR 완성 / 콘솔 QR / 메시지 QR / /pair 승인 화면을 찍고,
// QR 완성 스크린샷을 jsQR 로 실제 디코드해 원래 링크와 같은지 확인한다(하나라도 실패하면 종료 코드 1).
// 로컬 데모(npm run dev:demo)가 떠 있어야 한다. 사용: node scripts/shots-qr.mjs [login,console,message,pair]
import { chromium } from '@playwright/test';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import { mkdirSync, writeFileSync } from 'node:fs';

const BASE = process.env.RANG_URL ?? 'http://localhost:5173';
const OUT = 'docs/shots/qr';
const WIDTHS = [
  { w: 360, h: 780, mobile: true },
  { w: 672, h: 683, mobile: true }, // 낮은 태블릿·창: 대화 시트와 겹치지 않는지
  { w: 768, h: 1024, mobile: true },
  { w: 1280, h: 800, mobile: false },
];
const only = (process.argv[2] ?? 'login,console,message,pair').split(',');
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const results = [];

async function newPage(v) {
  const ctx = await browser.newContext({
    viewport: { width: v.w, height: v.h },
    deviceScaleFactor: 1,
    reducedMotion: 'no-preference',
    ...(v.mobile ? { isMobile: true, hasTouch: true } : {}),
  });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login?nointro`);
  await page.evaluate(() =>
    localStorage.setItem(
      'rang.briefedOn',
      new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date()),
    ),
  );
  return { ctx, page };
}
async function demoLogin(page) {
  const res = await page.request.post(`${BASE}/api/auth/login`, { data: { password: 'demo', remember: false } });
  if (!res.ok()) throw new Error('데모 로그인 실패: ' + res.status());
}
const ready = (page) => page.waitForFunction(() => window.__rangFace?.isReady?.(), null, { timeout: 30_000 });
const mixAtLeast = (page, v) =>
  page.waitForFunction((x) => (window.__rangFace?.getQrInfo?.().mix ?? 0) >= x, v, { polling: 'raf', timeout: 15_000 });

/** QR 정사각형(+여유)을 잘라 디코드한다 */
async function decode(page, file, expected) {
  const info = await page.evaluate(() => {
    const e = window.__rangFace;
    const c = document.querySelector('.stage canvas.qr-on') ?? document.querySelector('.stage canvas');
    const r = c.getBoundingClientRect();
    return { qr: e.getQrInfo(), canvas: { left: r.left, top: r.top } };
  });
  const buf = await page.screenshot({ path: `${OUT}/${file}` });
  const png = PNG.sync.read(buf);
  const q = info.qr.rect;
  const pad = 16;
  const x0 = Math.max(0, Math.floor(info.canvas.left + q.left - pad));
  const y0 = Math.max(0, Math.floor(info.canvas.top + q.top - pad));
  const x1 = Math.min(png.width, Math.ceil(info.canvas.left + q.left + q.side + pad));
  const y1 = Math.min(png.height, Math.ceil(info.canvas.top + q.top + q.side + pad));
  const w = x1 - x0;
  const h = y1 - y0;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    data.set(png.data.subarray(((y + y0) * png.width + x0) * 4, ((y + y0) * png.width + x1) * 4), y * w * 4);
  // 랭 QR 은 검은 바탕·밝은 모듈(반전 QR). jsQR 의 onlyInvert 는 버그가 있어 픽셀을 직접 뒤집고 일반 QR 로 읽는다
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 255 - data[i];
    data[i + 1] = 255 - data[i + 1];
    data[i + 2] = 255 - data[i + 2];
  }
  const found = jsQR(data, w, h, { inversionAttempts: 'dontInvert' });
  // QR·안내 줄이 콘솔 대화 시트를 덮지 않아야 한다(시트가 아래에 붙어 있는 좁은 화면)
  const overlap = await page.evaluate(() => {
    const panel = document.querySelector('.console .panel');
    const bar = document.querySelector('.qr-bar');
    if (!panel || !bar) return 0;
    const p = panel.getBoundingClientRect();
    if (p.left > bar.getBoundingClientRect().right) return 0; // 넓은 화면: 시트가 오른쪽 열
    return Math.max(0, Math.round(bar.getBoundingClientRect().bottom - p.top));
  });
  const ok = found?.data === expected && overlap === 0;
  results.push({
    file,
    expected,
    decoded: found?.data ?? null,
    ok,
    modulePx: Math.round((q.side / q.modules) * 10) / 10,
    side: Math.round(q.side),
    overlap,
  });
  console.info(
    `${ok ? 'OK  ' : 'FAIL'} ${file} · ${found?.data ?? '(디코드 실패)'} · 모듈 ${Math.round((q.side / q.modules) * 10) / 10}px${overlap ? ` · 대화 시트와 ${overlap}px 겹침` : ''}`,
  );
  return ok;
}

for (const v of WIDTHS) {
  // 1) 로그인: 두상 → (QR로 로그인) 전환 중 → QR 완성. 두 번째 브라우저(로그인됨)로 /pair 승인 화면도 찍는다
  if (only.includes('login') || only.includes('pair')) {
    const { ctx, page } = await newPage(v);
    await page.goto(`${BASE}/login?nointro`);
    await ready(page);
    await page.waitForTimeout(800);
    if (only.includes('login')) await page.screenshot({ path: `${OUT}/${v.w}-login-1-face.png` });
    const started = page.waitForResponse((r) => r.url().includes('/api/auth/pair/start'));
    await page.getByRole('button', { name: 'QR로 로그인' }).first().click();
    const startBody = await (await started).json();
    const url = startBody.data.url;
    await mixAtLeast(page, 0.45);
    if (only.includes('login')) await page.screenshot({ path: `${OUT}/${v.w}-login-2-transition.png` });
    await mixAtLeast(page, 1);
    await page.waitForTimeout(150);
    if (only.includes('login')) await decode(page, `${v.w}-login-3-qr.png`, url);

    if (only.includes('pair')) {
      const other = await newPage(v);
      await demoLogin(other.page);
      await other.page.goto(url.replace(/^https?:\/\/[^/]+/, BASE) + '&nointro');
      await other.page.getByRole('button', { name: '승인' }).waitFor({ timeout: 10_000 });
      await other.page.waitForTimeout(300);
      await other.page.screenshot({ path: `${OUT}/${v.w}-pair-approve.png` });
      // 승인하면 첫 기기가 폴링으로 로그인되어 콘솔로 간다
      await other.page.getByRole('button', { name: '승인' }).click();
      await page.waitForURL((u) => new URL(u).pathname === '/', { timeout: 15_000 });
      await page.locator('.console').waitFor({ timeout: 15_000 });
      results.push({ file: `${v.w}-pair-flow`, ok: true, note: 'QR 로그인 승인 → 요청 기기 콘솔 진입' });
      console.info(`OK   ${v.w} QR 로그인 전체 흐름(승인 → 요청 기기 로그인)`);
      await other.ctx.close();
    }
    await ctx.close();
  }

  // 2) 콘솔: 두상 탭 → 휴대폰으로 이어서 QR
  if (only.includes('console')) {
    const { ctx, page } = await newPage(v);
    await demoLogin(page);
    await page.goto(`${BASE}/?nointro`);
    await ready(page);
    await page.waitForTimeout(600);
    const made = page.waitForResponse((r) => r.url().includes('/api/pair/handoff'));
    await page.locator('.console-face .qr-hint').click();
    const body = await (await made).json();
    await mixAtLeast(page, 1);
    await page.waitForTimeout(150);
    await decode(page, `${v.w}-console-qr.png`, body.data.url);
    await ctx.close();
  }

  // 3) 메시지: 링크가 있는 답변의 QR 버튼(데모 답변의 출처 링크)
  if (only.includes('message')) {
    const { ctx, page } = await newPage(v);
    await demoLogin(page);
    await page.goto(`${BASE}/?nointro`);
    await ready(page);
    await page.locator('#ask').fill('오늘 뭐 챙겨야 해?');
    await page.locator('#ask').press('Enter');
    const btn = page.locator('.msg-qr').first();
    await btn.waitFor({ timeout: 15_000 });
    if (v.mobile)
      await page
        .locator('.grabber')
        .click()
        .catch(() => undefined); // 시트를 올려 둔 상태에서도 큰 무대로 돌아오는지
    await btn.click();
    const item = page.locator('.msg-qr-menu [role=menuitem]').first();
    let expected;
    if (await item.count()) {
      expected = await item.getAttribute('title');
      await item.click();
    } else expected = await page.evaluate(() => window.__rangFace.getQrInfo().text);
    await mixAtLeast(page, 1);
    await page.waitForTimeout(150);
    await decode(page, `${v.w}-message-qr.png`, expected);
    await ctx.close();
  }
}

await browser.close();
writeFileSync(`${OUT}/decode.json`, JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok);
console.info(`\n${results.length - failed.length}/${results.length} 통과`);
if (failed.length) process.exit(1);
