// 디자인 규칙 검사: 흑백 토큰 대비, 유채색·그라디언트·블러 금지, 글자 크기 단계, 모서리 반경, 문구의 이모지.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync('src/styles/app.css', 'utf8');
const copy = readFileSync('src/copy.ts', 'utf8');

function tokens() {
  const root = css.match(/:root\s*{([^}]*)}/)![1]!;
  const out: Record<string, string> = {};
  for (const m of root.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})/gi)) out[m[1]!] = m[2]!.toLowerCase();
  return out;
}
const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
};

describe('흑백 팔레트', () => {
  const t = tokens();
  it('토큰 8개가 프롬프트 값 그대로다', () => {
    expect(t).toMatchObject({ void: '#000000', plate: '#0b0b0b', rule: '#1f1f1f', 'rule-2': '#3a3a3a', mute: '#8a8a8a', 'ink-2': '#c8c8c8', ink: '#f4f4f4', white: '#ffffff' });
  });
  it('본문 대비 4.5:1 이상(배경·패널 면 모두)', () => {
    for (const fg of ['ink', 'ink-2', 'mute']) {
      for (const bg of ['void', 'plate']) expect(contrast(t[fg]!, t[bg]!), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
    // 반전(흰 면 검은 글자): 주 버튼·경고 띠
    expect(contrast(t.void!, t.white!)).toBeGreaterThanOrEqual(4.5);
  });
  it('입력칸 테두리(rule-2)는 UI 구성요소 대비 기준(3:1)을 넘지 않아도 포커스 때 ink 2px로 바뀐다', () => {
    expect(css).toMatch(/input:focus[^{]*{\s*border-bottom:\s*2px solid var\(--ink\)/);
  });
});

describe('금지 목록(스타일)', () => {
  it('유채색이 없다: 모든 hex·rgb 색은 R=G=B', () => {
    for (const m of css.matchAll(/#([0-9a-f]{6}|[0-9a-f]{3})\b/gi)) {
      const h = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join('') : m[1]!;
      expect(h.slice(0, 2) === h.slice(2, 4) && h.slice(2, 4) === h.slice(4, 6), `#${m[1]}`).toBe(true);
    }
    for (const m of css.matchAll(/rgba?\(([^)]*)\)/g)) {
      const [r, g, b] = m[1]!.split(/[ ,/]+/).map(Number);
      expect(r === g && g === b, m[0]).toBe(true);
    }
  });
  it('UI 그라디언트·블러 유리가 없다', () => {
    expect(css).not.toMatch(/gradient\(/);
    expect(css).not.toMatch(/backdrop-filter|filter:\s*blur/);
  });
  it('글자 크기는 11·13·15·20·28·44·72·120 단계만 쓴다', () => {
    const allowed = new Set([11, 13, 15, 20, 28, 44, 72, 120]);
    for (const m of css.matchAll(/font-size:\s*(\d+)px/g)) expect(allowed.has(Number(m[1])), m[0]).toBe(true);
  });
  it('굵기는 300·400(모노)·500·700만 쓴다', () => {
    for (const m of css.matchAll(/font-weight:\s*(\d+)(?!\s*\d)/g)) expect([300, 400, 500, 700]).toContain(Number(m[1]));
    expect(css).not.toMatch(/Pretendard-Black/);
  });
  it('모서리 반경은 2px(버튼·입력), 원형은 마이크와 상태 점뿐', () => {
    const radii = [...css.matchAll(/border-radius:\s*([^;]+);/g)].map((m) => m[1]!.trim());
    for (const r of radii) expect(['0', '2px', '50%']).toContain(r);
    expect(radii.filter((r) => r === '50%').length).toBeLessThanOrEqual(3); // .dot, .mic, .mic::after
  });
});

describe('문구', () => {
  it('copy.ts 에 이모지가 없다', () => {
    // ©(저작권 표기)는 Extended_Pictographic 에 들어가므로 그림 문자로 보이는 것(Emoji_Presentation·변형 선택자)만 막는다
    expect(copy).not.toMatch(/\p{Emoji_Presentation}|\uFE0F/u);
  });
  it('영문은 상태·모노 라벨에만: 문장 문구(인사·안내)는 한국어', () => {
    const sentences = [...copy.matchAll(/'([^']{12,})'/g)].map((m) => m[1]!).filter((s) => /[.?]$/.test(s));
    for (const s of sentences) expect(/[가-힣]/.test(s), s).toBe(true);
  });
});
