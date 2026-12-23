// 빠른 이동(D-72)의 순수 규칙
import { filterItems, isPaletteKey, LINKS } from '../../src/app/palette';
import { readFileSync } from 'node:fs';

const key = (o: Partial<Parameters<typeof isPaletteKey>[0]>) => isPaletteKey({ key: 'k', code: 'KeyK', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, repeat: false, defaultPrevented: false, ...o });

describe('빠른 이동', () => {
  it('Ctrl+K, Cmd+K 만 연다. 한글 자판에서도 되고, 조합 중이거나 다른 조합키면 열지 않는다', () => {
    expect(key({ ctrlKey: true })).toBe(true);
    expect(key({ metaKey: true })).toBe(true);
    expect(key({ ctrlKey: true, key: 'ㅏ' })).toBe(true);
    for (const o of [{}, { ctrlKey: true, metaKey: true }, { ctrlKey: true, shiftKey: true }, { ctrlKey: true, altKey: true }, { ctrlKey: true, isComposing: true }, { ctrlKey: true, repeat: true }, { ctrlKey: true, defaultPrevented: true }, { ctrlKey: true, key: 'j', code: 'KeyJ' }]) expect(key(o)).toBe(false);
  });

  it('띄어쓰기를 무시하고 찾고, 앞에서 맞은 것이 먼저다', () => {
    const items = [{ label: '회의 모드 켜기' }, { label: '집중 모드 켜기' }, { label: '모드' }];
    expect(filterItems(items, '집중모드').map((x) => x.label)).toEqual(['집중 모드 켜기']);
    expect(filterItems(items, '모드')[0]!.label).toBe('모드');
    expect(filterItems(items, ' ')).toHaveLength(3);
    expect(filterItems(items, '없음')).toEqual([]);
  });

  it('메뉴는 실제로 있는 화면만 가리킨다', () => {
    // router.ts 는 window 가 있어야 해서 목록만 글로 읽는다
    const routes = /ROUTES = \[([^\]]+)\]/.exec(readFileSync('src/lib/router.ts', 'utf8'))![1]!;
    for (const l of LINKS) expect(routes).toContain(`'${l.href}'`);
  });
});
