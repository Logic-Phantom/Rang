// 글자 아틀라스: 런타임에 캔버스로 그린 뒤 실제 잉크 픽셀 비율로 정렬해 밝기 램프를 만든다.
export type GlyphSet = 'latin' | 'hangul';

const LATIN = " .`'-:,_^~;=+<>!/|?ilrc*vxtjfzunsoaeTJYLCZ%3517VXk2Fhy4wq6p9Ug8bdmEPSHAKODGR0NBQ$W#M&@";
// 한글 자모 + 이름 글자. 가장 밀도 높은 칸에 '랭'이 온다.
const HANGUL = ' ·ㆍ-ㅡㅣㄱㄴㅅㅇㄷㅈㄹㅋㅊㅌㅁㅍㅂㅎㅃㅉ가나다라마바사아자차카타파하밤봄랭';

export interface GlyphAtlas {
  canvas: HTMLCanvasElement;
  count: number;
  /** 밝기 순으로 정렬된 글자(디버그·테스트용) */
  glyphs: string[];
  size: number;
}

/** 잉크 비율로 정렬. DOM 없는 테스트에서도 쓰도록 측정 함수와 분리한다. */
export function sortByInk(glyphs: string[], inkOf: (g: string) => number): string[] {
  const measured = glyphs.map((g) => ({ g, ink: inkOf(g) }));
  // 같은 잉크 비율이 여럿이면 하나만 남긴다(램프가 평평해지는 것을 막음)
  const seen = new Set<number>();
  return measured
    .sort((a, b) => a.ink - b.ink)
    .filter(({ ink }) => {
      const key = Math.round(ink * 400);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map(({ g }) => g);
}

export function buildGlyphAtlas(set: GlyphSet, cellPx: number): GlyphAtlas {
  const size = Math.max(6, Math.round(cellPx));
  const source = [...(set === 'latin' ? LATIN : HANGUL)];
  const probe = document.createElement('canvas');
  const big = 48;
  probe.width = big;
  probe.height = big;
  const pctx = probe.getContext('2d', { willReadFrequently: true })!;
  const font = (px: number) =>
    set === 'latin'
      ? `700 ${px}px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace`
      : `900 ${px}px Pretendard, system-ui, sans-serif`;

  const inkOf = (g: string) => {
    pctx.clearRect(0, 0, big, big);
    pctx.fillStyle = '#fff';
    pctx.font = font(big * 0.86);
    pctx.textAlign = 'center';
    pctx.textBaseline = 'middle';
    pctx.fillText(g, big / 2, big / 2 + big * 0.04);
    const data = pctx.getImageData(0, 0, big, big).data;
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) sum += data[i]!;
    return sum / (255 * big * big);
  };

  const glyphs = sortByInk(source, inkOf);
  const canvas = document.createElement('canvas');
  canvas.width = size * glyphs.length;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#fff';
  ctx.font = font(size * (set === 'latin' ? 1.02 : 0.9));
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  glyphs.forEach((g, i) => ctx.fillText(g, i * size + size / 2, size / 2 + size * 0.06));
  return { canvas, count: glyphs.length, glyphs, size };
}
