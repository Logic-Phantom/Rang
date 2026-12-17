// QR 변신 효과의 순수 계산부(three·DOM 없음 → 단위 시험 가능).
// - makeQrMatrix: 글자 → 흑백 모듈 행렬(오류 정정 M, 버전 자동, 테두리 여백 4모듈 포함)
// - qrDelays: 모듈마다 "언제 조립되는지"(0~1). 위치 표시 사각형 3개 → 중심에서 바깥으로 → hash 지터 순서
// - isTap(tap.ts): 포인터가 거의 안 움직이고 짧게 눌렸으면 탭(그 외는 기존 잡아 돌리기)
import qrcode from 'qrcode-generator';

/** 일반 카메라 앱이 안정적으로 읽도록 표준이 권하는 여백(4모듈) */
export const QR_MARGIN = 4;
/** 한 모듈이 0→1로 바뀌는 데 쓰는 전환 폭(전체 진행 0~1 기준). 지연 최댓값 + 폭 ≤ 1 */
export const QR_CELL_WINDOW = 0.24;
const MAX_DELAY = 1 - QR_CELL_WINDOW;

/** true = 검은 모듈. 바깥 여백(QR_MARGIN)까지 포함한 정사각 행렬 */
export function makeQrMatrix(text: string, margin = QR_MARGIN): boolean[][] {
  const qr = qrcode(0, 'M');
  // 기본 인코더는 문자 코드 하위 8비트만 쓴다: 한글·이모지가 섞인 링크도 깨지지 않게 UTF-8로
  let bin = '';
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  qr.addData(bin, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  const size = n + margin * 2;
  const out: boolean[][] = [];
  for (let y = 0; y < size; y++) {
    const row: boolean[] = [];
    for (let x = 0; x < size; x++) {
      const ix = x - margin;
      const iy = y - margin;
      row.push(ix >= 0 && iy >= 0 && ix < n && iy < n ? qr.isDark(iy, ix) : false);
    }
    out.push(row);
  }
  return out;
}

/** 위치 표시 사각형(왼쪽 위·오른쪽 위·왼쪽 아래 7×7, 바깥 1모듈 분리대 포함 8×8)에 드는지 */
export function inFinder(x: number, y: number, size: number, margin = QR_MARGIN): boolean {
  const n = size - margin * 2;
  const ix = x - margin;
  const iy = y - margin;
  const f = 8;
  const inL = ix >= -1 && ix < f;
  const inR = ix >= n - f && ix <= n;
  const inT = iy >= -1 && iy < f;
  const inB = iy >= n - f && iy <= n;
  return (inL && inT) || (inR && inT) || (inL && inB);
}

function hash2(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * 모듈별 조립 지연(0 ~ 1-QR_CELL_WINDOW). 행 우선(y*size+x).
 * 위치 표시 사각형은 0~0.08(가운데 점 → 바깥 고리), 나머지는 0.16부터 중심에서 먼 순서 + 지터.
 */
export function qrDelays(size: number, margin = QR_MARGIN): Float32Array {
  const out = new Float32Array(size * size);
  const c = (size - 1) / 2;
  const maxR = Math.hypot(c, c);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let d: number;
      if (inFinder(x, y, size, margin)) {
        // 사각형 중심까지의 체비쇼프 거리(0~4)로 안쪽부터 채운다
        const n = size - margin * 2;
        const ix = x - margin;
        const iy = y - margin;
        const cx = ix < 8 ? 3 : n - 4;
        const cy = iy < 8 ? 3 : n - 4;
        const ring = Math.max(Math.abs(ix - cx), Math.abs(iy - cy));
        d = (ring / 4) * 0.08;
      } else {
        const r = Math.hypot(x - c, y - c) / maxR;
        d = 0.16 + r * (MAX_DELAY - 0.16 - 0.1) + hash2(x, y) * 0.1;
      }
      out[y * size + x] = Math.min(MAX_DELAY, Math.max(0, d));
    }
  }
  return out;
}

/** 모듈 하나의 전환 진행도(셰이더와 같은 식): 0 = 아직 두상, 1 = QR 모듈 */
export function cellProgress(delay: number, mix: number): number {
  const t = Math.min(1, Math.max(0, (mix - delay) / QR_CELL_WINDOW));
  return t * t * (3 - 2 * t);
}

/** RGBA 바이트(텍스처용): R = 검은 모듈이면 255, G = 지연(0~255) */
export function qrTextureData(matrix: boolean[][]): { data: Uint8Array; size: number } {
  const size = matrix.length;
  const delays = qrDelays(size);
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      data[i] = matrix[y]![x] ? 255 : 0;
      data[i + 1] = Math.round(delays[y * size + x]! * 255);
      data[i + 2] = 0;
      data[i + 3] = 255;
    }
  }
  return { data, size };
}

export { TAP_MAX_MOVE, TAP_MAX_MS, isTap } from './tap';

/**
 * 화면(캔버스, 기기 픽셀) 안 QR 정사각형 위치. 얼굴 중심에 두고, 한 변은 want(보통 화면 짧은 변의 60%)를 넘지 않되
 * 캔버스 짧은 변의 92% 안에 들게 줄인다. 모듈 하나가 정수 픽셀이 되게 내림하고(모듈 폭이 들쭉날쭉하면 인식률이 떨어진다),
 * 화면 밖으로 나가지 않게 민다.
 */
export function qrPlacement(
  canvasW: number,
  canvasH: number,
  centerX: number,
  centerY: number,
  modules: number,
  want: number,
) {
  const target = Math.min(want, Math.min(canvasW, canvasH) * 0.92);
  const px = Math.max(1, Math.floor(target / modules));
  const side = px * modules;
  const half = side / 2;
  const cx = Math.min(canvasW - half, Math.max(half, centerX));
  const cy = Math.min(canvasH - half, Math.max(half, centerY));
  const left = Math.round(cx - half);
  const top = Math.round(cy - half);
  return { left, top, side, modulePx: px };
}
