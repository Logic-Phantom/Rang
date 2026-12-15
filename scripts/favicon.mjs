// 파비콘: public/favicon.svg 를 16·32·48px PNG 로 찍어 favicon.ico(PNG 내장 ICO)와 favicon-32.png 를 만든다
import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';

const svg = readFileSync('public/favicon.svg', 'utf8');
const browser = await chromium.launch();
const pngs = [];
for (const size of [16, 32, 48]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<style>*{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  pngs.push({ size, data: await page.screenshot() });
  await page.close();
}
await browser.close();
writeFileSync('public/favicon-32.png', pngs[1].data);

// ICO: 헤더 6바이트 + 항목 16바이트씩 + PNG 본문
const head = Buffer.alloc(6 + 16 * pngs.length);
head.writeUInt16LE(0, 0);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(pngs.length, 4);
let offset = head.length;
pngs.forEach(({ size, data }, i) => {
  const e = 6 + i * 16;
  head.writeUInt8(size, e);
  head.writeUInt8(size, e + 1);
  head.writeUInt16LE(1, e + 4);
  head.writeUInt16LE(32, e + 6);
  head.writeUInt32LE(data.length, e + 8);
  head.writeUInt32LE(offset, e + 12);
  offset += data.length;
});
writeFileSync('public/favicon.ico', Buffer.concat([head, ...pngs.map((p) => p.data)]));
console.info('완료: public/favicon.ico, favicon-32.png');
