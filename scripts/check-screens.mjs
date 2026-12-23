// 신규 화면 검사(4.1~6.0): 360·375·768·1280px 에서 가로 넘침, 키보드 포커스, 긴 한국어, 콘솔 오류, 외부 호출 0, 오프라인·재연결.
// 로컬 데모(npm run dev:demo)가 떠 있어야 한다. 시험용 프로젝트·목표는 끝나면 지운다. 결과: docs/shots/layout/screens.json
import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';

const BASE = process.env.RANG_URL ?? 'http://localhost:5173';
const WIDTHS = [
  [360, 780],
  [375, 812],
  [768, 1024],
  [1280, 800],
];
const LONG = '아주긴이름의프로젝트를띄어쓰기없이적었을때에도화면이옆으로밀리지않는지확인하는시험';
const PAGES = [
  ['오늘', '/today'],
  ['운영', '/ops'],
  ['운영·건강검진', '/ops#health'],
  ['운영·결정과 약속', '/ops#records'],
  ['작업함·인수인계', '/tasks?handoff=pj_demo_handoff#projects'],
  ['생활', '/life'],
  ['기억', '/memory'],
  ['기록·보고서', '/history'],
  ['설정', '/settings'],
];
const browser = await chromium.launch();
const results = [];
let failed = 0;
const external = new Set();

async function open(w, h) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, serviceWorkers: 'block', ...(w < 800 ? { isMobile: true, hasTouch: true } : {}) });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 160)));
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)));
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (/^https?:$/.test(u.protocol) && !['localhost', '127.0.0.1'].includes(u.hostname)) external.add(u.origin);
  });
  const res = await page.request.post(`${BASE}/api/auth/login`, { data: { password: 'demo', remember: false } });
  if (!res.ok()) throw new Error('데모 로그인 실패: ' + res.status());
  const csrf = (await res.json()).data.csrfToken;
  const call = async (method, path, data) => (await (await page.request.fetch(`${BASE}${path}`, { method, data, headers: { 'X-CSRF-Token': csrf } })).json()).data;
  return { ctx, page, errors, call };
}
const record = (r) => {
  results.push(r);
  if (!r.ok) failed++;
  console.info(`${r.ok ? 'OK  ' : 'FAIL'} ${r.name} ${r.width}px`, r.ok ? '' : JSON.stringify(r));
};

// 긴 한국어 자료를 만들어 두고 모든 폭에서 본다
const setup = await open(1280, 800);
const goal = await setup.call('POST', '/api/goals', { title: `${LONG}목표`, steps: [`${LONG}단계`] });
const project = await setup.call('POST', '/api/projects', { name: LONG, goalId: goal.id, nextAction: LONG.repeat(3) });
try {
  for (const [w, h] of WIDTHS) {
    const { ctx, page, errors } = await open(w, h);
    for (const [name, path] of PAGES) {
      errors.length = 0;
      await page.goto(`${BASE}${path}`);
      await page.waitForSelector('h1, h2', { timeout: 15_000 });
      await page.waitForTimeout(1200);
      // 접힌 줄까지 모두 펼쳐 본다
      await page.evaluate(() => document.querySelectorAll('details').forEach((d) => (d.open = true)));
      await page.waitForTimeout(200);
      const wide = await page.evaluate(() => {
        const over = document.documentElement.scrollWidth > innerWidth + 1;
        // 넘치게 만든 요소 찾기(가로 스크롤 상자 안은 제외)
        const bad = over ? [...document.querySelectorAll('main *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).slice(0, 3).map((e) => `${e.tagName}.${e.className}`) : [];
        return { over, bad };
      });
      // 탭으로 옮겨 가며: 포커스된 요소가 보이고, 이름이 있고, 포커스 표시가 있는지
      await page.evaluate(() => document.activeElement?.blur());
      const focus = [];
      for (let i = 0; i < 30; i++) {
        await page.keyboard.press('Tab');
        const f = await page.evaluate(() => {
          const e = document.activeElement;
          if (!e || e === document.body) return null;
          const r = e.getBoundingClientRect();
          const s = getComputedStyle(e);
          const label = e.getAttribute('aria-label') || (e.id && document.querySelector(`label[for="${CSS.escape(e.id)}"]`)?.textContent) || e.closest('label')?.textContent || e.textContent || e.getAttribute('placeholder') || '';
          const ring = (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || s.boxShadow !== 'none' || ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.tagName);
          return { tag: e.tagName, name: label.trim().slice(0, 30), seen: r.width > 0 && r.height > 0, ring };
        });
        if (f) focus.push(f);
      }
      const badFocus = focus.filter((f) => !f.seen || !f.name || !f.ring);
      record({ name, width: w, ok: !wide.over && !badFocus.length && !errors.length && focus.length > 3, overflow: wide.bad, badFocus: badFocus.slice(0, 4), errors: errors.slice(0, 3), focused: focus.length });
    }
    // 보고서 펼침·관계 화면
    await page.goto(`${BASE}/tasks#projects`);
    const row = page.locator('#projects details', { hasText: LONG }).first();
    await row.locator('summary').click();
    await row.getByRole('button', { name: '관계', exact: true }).click();
    await page.waitForSelector('#projects .rel-panel .line');
    record({ name: '관계(긴 이름)', width: w, ok: await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1) });

    // 빠른 이동(D-72): 열기(휴대폰은 메뉴에서) → 긴 글에도 안 넘침 → 포커스가 안에 머묾 → ESC 로 닫고 포커스 돌아옴 → 검색어는 주소에 안 남음
    await page.goto(`${BASE}/today`);
    await page.waitForSelector('h1, h2');
    const menu = page.locator('.menu-btn');
    if (await menu.isVisible()) {
      await menu.click();
      await page.getByRole('button', { name: '빠른 이동' }).click();
    } else {
      await page.locator('.wordmark').focus();
      await page.keyboard.press('Control+k');
    }
    await page.waitForSelector('dialog.palette[open]');
    await page.keyboard.insertText(LONG);
    const fits = await page.evaluate(() => {
      const r = document.querySelector('.palette').getBoundingClientRect();
      const list = document.querySelector('.palette-list');
      return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && list.scrollWidth <= list.clientWidth + 1;
    });
    await page.keyboard.press('Tab');
    const inside = await page.evaluate(() => !!document.activeElement?.closest('dialog.palette'));
    await page.keyboard.press('Escape');
    await page.waitForSelector('dialog.palette', { state: 'detached' });
    const back0 = w < 1024 || (await page.evaluate(() => document.activeElement?.classList.contains('wordmark') ?? false));
    await page.keyboard.press('Control+k');
    await page.waitForSelector('dialog.palette[open]');
    await page.keyboard.insertText('없는낱말시험');
    await page.keyboard.press('Enter');
    await page.waitForURL(`${BASE}/history`);
    const searched = await page.waitForFunction(() => document.querySelector('form[role=search] input')?.value === '없는낱말시험', null, { timeout: 5000 }).then(() => true, () => false);
    record({ name: '빠른 이동', width: w, ok: fits && inside && back0 && searched, fits, inside, back: back0, searched });

    // 오프라인 → 재연결
    await page.goto(`${BASE}/today`);
    await page.waitForSelector('h1, h2');
    await ctx.setOffline(true);
    await page.waitForTimeout(500);
    const off = await page.evaluate(() => document.body.innerText.length > 20);
    await ctx.setOffline(false);
    await page.waitForTimeout(300);
    await page.reload();
    const back = await page.waitForSelector('h1, h2', { timeout: 15_000 }).then(() => true, () => false);
    record({ name: '오프라인·재연결', width: w, ok: off && back });
    await ctx.close();
  }
} finally {
  await setup.call('DELETE', `/api/projects/${project.id}`);
  await setup.call('DELETE', `/api/goals/${goal.id}`);
  await browser.close();
}
if (external.size) failed++;
console.info(`외부 호출: ${external.size ? [...external].join(', ') : '0건'}`);
writeFileSync('docs/shots/layout/screens.json', JSON.stringify({ at: new Date().toISOString(), external: [...external], results }, null, 2));
console.info(failed ? `실패 ${failed}건` : `모두 통과(${results.length})`);
process.exit(failed ? 1 : 0);
