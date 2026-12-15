// 디자인 개편 체크포인트 1: 크롬 두상만 찍는다. 로컬 데모(npm run dev:demo)가 떠 있어야 한다.
// 결과: docs/shots/chrome/1280-{상태}.png(6), 3/4 측면 정지 컷 PC 3장·휴대폰 1장, fps(바꾸기 전·후), public/face-still.webp(WebGL 없는 기기용)
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const BASE = process.env.RANG_URL ?? 'http://localhost:5173';
const OUT = 'docs/shots/chrome';
const STATES = ['idle', 'listening', 'thinking', 'working', 'speaking', 'alert'];
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

async function loggedInPage(viewport, extra = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: 'no-preference', ...extra });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login?nointro`);
  const res = await page.request.post(`${BASE}/api/auth/login`, { data: { password: 'demo', remember: false } });
  if (!res.ok()) throw new Error('데모 로그인 실패: ' + res.status());
  await page.evaluate(() => localStorage.setItem('rang.briefedOn', new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())));
  return { ctx, page };
}

const ready = (page) => page.waitForFunction(() => window.__rangFace?.isReady?.(), null, { timeout: 30_000 });
const hideUi = (page) => page.addStyleTag({ content: '.debug,.corner,.draft-layer{visibility:hidden!important}' });
/** 엔진 시계로 주기 period 초 중 phase 지점이 올 때까지 기다린다(띠·스캔 선 위치 맞추기) */
async function waitPhase(page, period, phase) {
  await page.waitForFunction(
    ([p, ph]) => {
      const e = window.__rangFace;
      const t = (performance.now() - e.startTime) / 1000;
      const f = (t / p) % 1;
      return Math.abs(f - ph) < 0.03;
    },
    [period, phase],
    { polling: 'raf', timeout: 10_000 },
  );
}

// 1) 상태 6개(1280×800)
{
  const { ctx, page } = await loggedInPage({ width: 1280, height: 800 });
  await page.goto(`${BASE}/?nointro&debug=face&tier=high`);
  await ready(page);
  await hideUi(page);
  for (const [i, s] of STATES.entries()) {
    await page.keyboard.press(String(i + 1));
    await page.waitForTimeout(1200);
    if (s === 'thinking') await waitPhase(page, 1.9, 0.48); // 분해 띠가 얼굴 가운데를 지날 때
    if (s === 'working') await waitPhase(page, 2.6, 0.32); // 스캔 선이 눈 높이를 지날 때
    if (s === 'listening' || s === 'speaking') await page.evaluate(() => window.__rangFace.setLevel(0.7));
    if (s === 'listening' || s === 'speaking') await page.waitForTimeout(400);
    await page.screenshot({ path: `${OUT}/1280-${s}.png` });
  }
  await ctx.close();
}

// 2) 3/4 측면 정지 컷: PC 3장(기본, 시선 살짝 정면 쪽, 가까이) + 휴대폰 1장
async function still(viewport, file, opts = {}) {
  const { ctx, page } = await loggedInPage(viewport, opts.mobile ? { isMobile: true, hasTouch: true } : {});
  await page.goto(`${BASE}/?nointro&debug=face&tier=high${opts.frame ? `&frame=${opts.frame}` : ''}`);
  await ready(page);
  await hideUi(page);
  await page.keyboard.press('1');
  if (opts.gaze) await page.evaluate((g) => window.__rangFace.setGaze(g[0], g[1]), opts.gaze);
  await page.waitForTimeout(2200);
  await page.screenshot({ path: `${OUT}/${file}` });
  await ctx.close();
}
await still({ width: 1440, height: 900 }, 'still-pc-1-three-quarter.png');
await still({ width: 1440, height: 900 }, 'still-pc-2-gaze.png', { gaze: [0.9, -0.3] });
await still({ width: 1440, height: 900 }, 'still-pc-3-close.png', { frame: '0,0.08,1.25' });
await still({ width: 375, height: 812 }, 'still-mobile.png', { mobile: true, frame: '0,0.12,0.62' });

// 2-1) 첫 진입(펜이 등고선을 긋는 중)과 드래프트 레이어(커서가 얼굴 상자를 긋고 이름표를 단다)
{
  const { ctx, page } = await loggedInPage({ width: 1280, height: 800 });
  await page.evaluate(() => localStorage.removeItem('rang.introSeen'));
  await page.goto(`${BASE}/?debug=face&tier=high`);
  await page.addStyleTag({ content: '.debug,.corner{visibility:hidden!important}' });
  await page.waitForFunction(() => window.__rangFace?.isReady?.() && window.__rangFace.reveal > 0.28, null, { polling: 'raf', timeout: 30_000 });
  await page.screenshot({ path: `${OUT}/intro-draw.png` });
  await page.keyboard.press('1');
  await page.waitForTimeout(3200);
  await page.keyboard.press('4');
  await page.waitForTimeout(650);
  await page.screenshot({ path: `${OUT}/draft-layer.png` });
  await ctx.close();
}

// 2-2) 잡아 돌리기: 끄는 중(픽셀로 흩어짐) → 놓은 뒤 다시 조립
{
  const { ctx, page } = await loggedInPage({ width: 1280, height: 800 });
  await page.goto(`${BASE}/?nointro&debug=face&tier=high`);
  await ready(page);
  await hideUi(page);
  await page.keyboard.press('1');
  await page.waitForTimeout(1500);
  const r = await page.evaluate(() => window.__rangFace.getFaceRect());
  const x = (r.left + r.right) / 2,
    y = (r.top + r.bottom) / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(x + i * 22, y + i * 2);
  await page.screenshot({ path: `${OUT}/drag-spin.png` });
  await page.mouse.up();
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${OUT}/drag-rebuild.png` });
  await ctx.close();
}

// 3) fps: 바꾸기 전과 같은 조건(375px, CPU 4배 감속, SwiftShader, 중간 등급)
{
  const { ctx, page } = await loggedInPage({ width: 375, height: 812 }, { isMobile: true, hasTouch: true });
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.goto(`${BASE}/?nointro&debug=face&tier=medium`);
  await ready(page);
  await page.keyboard.press('1');
  await page.waitForTimeout(5000);
  const after = await page.locator('.debug div').last().textContent();
  const before = JSON.parse(readFileSync('docs/shots/v1/fps.json', 'utf8'));
  writeFileSync(
    'docs/shots/fps.json',
    JSON.stringify(
      {
        condition: { viewport: '375x812', cpuThrottle: 4, gl: 'SwiftShader(headless)', tier: 'medium', note: '실기기 측정 아님' },
        before: { at: before.at, engine: 'WebGL2 SDF + ASCII', reading: before.reading },
        after: { at: new Date().toISOString(), engine: 'three.js 크롬 + 등고선', reading: after },
      },
      null,
      2,
    ),
  );
  console.info('fps 전:', before.reading, '/ 후:', after);
  await ctx.close();
}

// 4) WebGL 없는 기기용 정지 이미지(흑백 WebP, 투명 배경)
{
  const { ctx, page } = await loggedInPage({ width: 900, height: 900 });
  await page.goto(`${BASE}/?nointro&debug=face&tier=high&frame=0,0.04,0.95`);
  await ready(page);
  await hideUi(page);
  await page.keyboard.press('1');
  await page.addStyleTag({ content: 'html.face-debug .stage{background:transparent!important}html,body{background:transparent!important}' });
  await page.waitForTimeout(2200);
  const png = await page.screenshot({ omitBackground: true });
  const dataUrl = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    c.getContext('2d').drawImage(img, 0, 0);
    return c.toDataURL('image/webp', 0.82);
  }, png.toString('base64'));
  writeFileSync('public/face-still.webp', Buffer.from(dataUrl.split(',')[1], 'base64'));
  await ctx.close();
}

await browser.close();
console.info('완료:', OUT);
