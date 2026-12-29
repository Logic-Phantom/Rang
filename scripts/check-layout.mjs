// 레이아웃 검사(브라우저): 얼굴(눈~턱) 경계 상자와 글자·패널의 겹침, 키보드 탭 순서, 가로 넘침.
// 로컬 데모(npm run dev:demo)가 떠 있어야 한다. 결과: docs/shots/layout/checks.json, 실패가 있으면 종료 코드 1.
import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';

const BASE = process.env.RANG_URL ?? 'http://localhost:5173';
const WIDTHS = [
  [360, 780],
  [768, 1024],
  [1280, 800],
];
// 화면마다 얼굴과 겹치면 안 되는 요소
const UI = {
  login: ['.login-top', '.login-form', '.login-foot'],
  console: ['.topbar', '.greet .g1', '.greet .g2', '.readouts', '.panel'],
};
// 기대하는 탭 순서(앞부분): 접근 가능한 이름이나 id
// 로그인은 비밀번호를 넣은 뒤 검사한다(빈 칸이면 버튼은 누를 수 없고, 이유 한 줄이 입력칸에 연결돼 읽힌다)
const TAB_ORDER = {
  login: () => ['pw', 'checkbox', 'submit'],
  // 두상 아래 "탭하면 QR"(휴대폰으로 이어서)은 키보드로도 누를 수 있어야 해서 두상 자리(판독값 앞)에 온다
  // "말하기" 단추는 D-81 에서 입력칸 옆 마이크 하나로 합쳤다
  console: (w) => (w >= 1024 ? ['랭 콘솔로', '콘솔', '오늘', '운영', '작업함', '생활', '기억', '기록', '설정', '호출 듣기 꺼짐', '작업 요약', '브리핑', '정면', 'QR 이어받기', '날씨'] : ['랭 콘솔로', '메뉴 열기', '호출 듣기 꺼짐', '작업 요약', '브리핑', '정면', 'QR 이어받기', '날씨']),
};

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const results = [];
let failed = 0;

const intersect = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

async function faceRect(page) {
  await page.waitForFunction(() => window.__rangFace?.isReady?.(), null, { timeout: 30_000 });
  await page.waitForTimeout(600);
  return page.evaluate(() => {
    const r = window.__rangFace.getFaceRect();
    const c = document.querySelector('.stage canvas').getBoundingClientRect();
    return r && { left: c.left + r.left, top: c.top + r.top, right: c.left + r.right, bottom: c.top + r.bottom };
  });
}

async function check(page, screen, w) {
  const face = await faceRect(page);
  const overlaps = [];
  for (const sel of UI[screen]) {
    const rects = await page.$$eval(sel, (els) =>
      els
        .filter((e) => getComputedStyle(e).visibility !== 'hidden' && e.getClientRects().length)
        .map((e) => {
          const r = e.getBoundingClientRect();
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
        }),
    );
    for (const r of rects) {
      const a = face ? intersect(face, r) : 0;
      if (a > 4) overlaps.push({ sel, area: Math.round(a) });
    }
  }
  // 가로 넘침
  const overflowX = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  // 탭 순서
  if (screen === 'login') await page.fill('#pw', 'x');
  await page.evaluate(() => document.activeElement?.blur());
  const order = [];
  for (let i = 0; i < 16; i++) {
    await page.keyboard.press('Tab');
    order.push(
      await page.evaluate(() => {
        const e = document.activeElement;
        if (!e || e === document.body) return null;
        const r = e.getBoundingClientRect();
        const name = e.id || e.getAttribute('aria-label') || (e.type === 'checkbox' ? 'checkbox' : e.type === 'submit' ? 'submit' : '') || e.textContent?.trim().slice(0, 12);
        return { name, visible: r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight };
      }),
    );
  }
  const names = order.filter(Boolean).map((o) => o.name);
  const want = TAB_ORDER[screen](w);
  // 시작점은 브라우저가 기억하는 마지막 포커스 위치라 다를 수 있다: 기대 순서가 연속으로 나오는지 본다
  const start = names.findIndex((n) => (n ?? '').startsWith(want[0]));
  const tabOk = start >= 0 && want.every((n, i) => (names[start + i] ?? '').startsWith(n));
  const hiddenFocus = order.filter((o) => o && !o.visible).map((o) => o.name);
  const ok = overlaps.length === 0 && !overflowX && tabOk && hiddenFocus.length === 0;
  if (!ok) failed++;
  results.push({ screen, width: w, ok, face, overlaps, overflowX, tabOrder: names, tabOk, hiddenFocus });
  console.info(`${ok ? 'OK  ' : 'FAIL'} ${screen} ${w}px`, ok ? '' : JSON.stringify({ overlaps, overflowX, names, hiddenFocus }));
}

for (const [w, h] of WIDTHS) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, ...(w < 800 ? { isMobile: true, hasTouch: true } : {}) });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login?nointro`);
  await check(page, 'login', w);
  const res = await page.request.post(`${BASE}/api/auth/login`, { data: { password: 'demo', remember: false } });
  if (!res.ok()) throw new Error('데모 로그인 실패: ' + res.status());
  await page.evaluate(() => localStorage.setItem('rang.briefedOn', new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())));
  await page.goto(`${BASE}/?nointro`);
  await check(page, 'console', w);
  await ctx.close();
}
await browser.close();
writeFileSync('docs/shots/layout/checks.json', JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
console.info(failed ? `실패 ${failed}건` : '모두 통과');
process.exit(failed ? 1 : 0);
