import {
  QR_CELL_WINDOW,
  QR_MARGIN,
  cellProgress,
  inFinder,
  isTap,
  makeQrMatrix,
  qrDelays,
  qrPlacement,
  qrTextureData,
} from '../../src/face/qr';
import { messageUrls } from '../../src/chat/urls';

const URL1 = 'https://rang.example.test/pair?c=abcDEF123_-xyz';

describe('makeQrMatrix', () => {
  it('같은 입력 → 같은 행렬, 여백 4모듈 포함 정사각형', () => {
    const a = makeQrMatrix(URL1);
    const b = makeQrMatrix(URL1);
    expect(a).toEqual(b);
    const size = a.length;
    expect(a.every((r) => r.length === size)).toBe(true);
    // QR 한 변은 21 + 4k 모듈, 여기에 양쪽 여백
    expect((size - 2 * QR_MARGIN - 21) % 4).toBe(0);
    // 여백은 모두 흰색
    for (let i = 0; i < size; i++) {
      for (let m = 0; m < QR_MARGIN; m++) {
        expect(a[m]![i]).toBe(false);
        expect(a[size - 1 - m]![i]).toBe(false);
        expect(a[i]![m]).toBe(false);
        expect(a[i]![size - 1 - m]).toBe(false);
      }
    }
    // 왼쪽 위 위치 표시 사각형: 바깥 고리는 검정, 그 안 고리는 흰색, 가운데 3×3 검정
    const o = QR_MARGIN;
    expect(a[o]![o]).toBe(true);
    expect(a[o + 1]![o + 1]).toBe(false);
    expect(a[o + 3]![o + 3]).toBe(true);
  });
  it('입력이 다르면 행렬이 다르고, 한글 링크도 만든다', () => {
    expect(makeQrMatrix(URL1)).not.toEqual(makeQrMatrix(URL1 + 'Z'));
    expect(makeQrMatrix('https://example.com/검색?q=랭').length).toBeGreaterThan(21);
  });
});

describe('칸 지연 순서', () => {
  const size = makeQrMatrix(URL1).length;
  const d = qrDelays(size);
  it('위치 표시 사각형 3개가 가장 먼저 조립된다', () => {
    let maxFinder = 0;
    let minOther = 1;
    let finderCount = 0;
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const v = d[y * size + x]!;
        if (inFinder(x, y, size)) {
          finderCount++;
          maxFinder = Math.max(maxFinder, v);
        } else minOther = Math.min(minOther, v);
      }
    expect(finderCount).toBeGreaterThanOrEqual(3 * 49);
    expect(maxFinder).toBeLessThan(minOther);
  });
  it('나머지는 중심에서 바깥으로 퍼진다(평균 지연이 거리에 따라 늘어남)', () => {
    const c = (size - 1) / 2;
    const near: number[] = [];
    const far: number[] = [];
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        if (inFinder(x, y, size)) continue;
        const r = Math.hypot(x - c, y - c);
        if (r < size * 0.15) near.push(d[y * size + x]!);
        if (r > size * 0.45) far.push(d[y * size + x]!);
      }
    const avg = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
    expect(avg(near)).toBeLessThan(avg(far));
  });
  it('모든 칸은 진행 1에서 완성되고 0에서는 시작 전', () => {
    for (const v of d) {
      expect(v + QR_CELL_WINDOW).toBeLessThanOrEqual(1 + 1e-6);
      expect(cellProgress(v, 1)).toBe(1);
      expect(cellProgress(v, 0)).toBe(0);
    }
  });
  it('텍스처 바이트: R=검은 모듈, G=지연', () => {
    const m = makeQrMatrix(URL1);
    const { data, size: s } = qrTextureData(m);
    expect(s).toBe(m.length);
    expect(data[0]).toBe(0);
    const o = (QR_MARGIN * s + QR_MARGIN) * 4;
    expect(data[o]).toBe(255);
  });
});

describe('탭 판정', () => {
  it('6px 미만·300ms 미만이면 탭', () => {
    expect(isTap(0, 0, 100)).toBe(true);
    expect(isTap(3, 4, 299)).toBe(true); // 5px
    expect(isTap(6, 0, 100)).toBe(false);
    expect(isTap(0, 0, 300)).toBe(false);
    expect(isTap(30, 2, 120)).toBe(false); // 드래그
  });
});

describe('QR 배치', () => {
  it('원하는 크기(화면 짧은 변 60%) 이하, 모듈은 정수 픽셀, 캔버스 밖으로 나가지 않는다', () => {
    const p = qrPlacement(360, 380, 180, 190, 41, 360 * 0.6);
    expect(p.side % 41).toBe(0);
    expect(p.side).toBeLessThanOrEqual(360 * 0.6);
    expect(p.side).toBeGreaterThan(360 * 0.5);
    const q = qrPlacement(360, 380, 10, 370, 41, 216);
    expect(q.left).toBeGreaterThanOrEqual(0);
    expect(q.top + q.side).toBeLessThanOrEqual(380);
  });
  it('캔버스가 작으면 캔버스 짧은 변의 92% 안으로 줄인다', () => {
    const p = qrPlacement(360, 150, 180, 75, 37, 216);
    expect(p.side).toBeLessThanOrEqual(150 * 0.92);
    expect(p.top).toBeGreaterThanOrEqual(0);
  });
});

describe('메시지 링크 찾기', () => {
  it('글자와 출처 칩에서 http/https 만, 끝 문장부호 제거, 중복 제거', () => {
    const urls = messageUrls('자료는 https://a.example/x?y=1. 그리고 (https://b.example/p) 참고. javascript:alert(1)', [
      { label: 'A', href: 'https://a.example/x?y=1' },
      { label: '내부', href: '/tasks' },
      { label: 'C', href: 'https://c.example' },
    ]);
    expect(urls).toEqual(['https://a.example/x?y=1', 'https://b.example/p', 'https://c.example']);
  });
  it('링크가 없으면 빈 목록', () => {
    expect(messageUrls('링크 없음', [])).toEqual([]);
  });
});
