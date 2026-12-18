// R45-01: 기기 OCR(tesseract.js) 파일을 node_modules 에서 public/ocr 로 복사한다(바이너리는 git 에 넣지 않음).
// 외부 CDN 을 쓰지 않고 같은 출처에서 받는다 → 사진은 기기 밖으로 나가지 않는다.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const root = process.cwd();
const out = join(root, 'public', 'ocr');
const files = [
  ['node_modules/tesseract.js/dist/worker.min.js', 'worker.min.js'],
  ['node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js', 'core/tesseract-core-lstm.wasm.js'],
  ['node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'core/tesseract-core-simd-lstm.wasm.js'],
  ['node_modules/tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js', 'core/tesseract-core-relaxedsimd-lstm.wasm.js'],
  ['node_modules/@tesseract.js-data/kor/4.0.0_best_int/kor.traineddata.gz', 'lang/kor.traineddata.gz'],
  ['node_modules/tesseract.js/LICENSE.md', 'LICENSE-tesseract.js.md'],
  ['node_modules/tesseract.js-core/LICENSE', 'LICENSE-tesseract.js-core'],
];
let copied = 0;
for (const [from, to] of files) {
  const src = join(root, from);
  if (!existsSync(src)) {
    console.warn(`[ocr] 없음: ${from} (npm install 필요). 사진 글자 읽기는 직접 입력으로 대체된다.`);
    continue;
  }
  const dst = join(out, to);
  mkdirSync(dirname(dst), { recursive: true });
  copyFileSync(src, dst);
  copied++;
}
console.info(`[ocr] ${copied}/${files.length} 파일 → public/ocr`);
