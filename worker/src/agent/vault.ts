// 민감값 금고: 도구 결과의 민감 필드를 {{v:이름}} 자리표시자로 바꿔 LLM에 넘기고, LLM 문장을 받은 뒤 Worker가 원값으로 되돌린다.
// LLM 공급자는 금액·평단·수량·손익·계좌/카드 이름·사람 이름·주소의 원값을 보지 않는다(docs/PRIVACY.md).

export type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

export class Vault {
  private readonly values = new Map<string, string>();
  private counter = 0;

  /** 값을 넣고 자리표시자를 돌려준다. 같은 값은 같은 자리표시자를 쓴다. */
  put(hint: string, value: string | number): string {
    const raw = String(value);
    for (const [k, v] of this.values) if (v === raw) return `{{v:${k}}}`;
    const key = `${hint.replace(/[^a-z0-9_]/gi, '_').toLowerCase().slice(0, 24) || 'v'}_${++this.counter}`;
    this.values.set(key, raw);
    return `{{v:${key}}}`;
  }

  /**
   * 객체에서 sensitive 경로의 값을 자리표시자로 바꾼 사본을 만든다.
   * 경로 표기: "total", "items[].amount", "holdings[].avg"
   */
  mask(data: Json, sensitivePaths: string[]): Json {
    const set = new Set(sensitivePaths);
    const hintOf = (path: string) => path.replace(/\[\]/g, '').split('.').pop() ?? 'v';
    const walk = (node: Json, path: string): Json => {
      if (set.has(path) && (typeof node === 'string' || typeof node === 'number')) return this.put(hintOf(path), node);
      if (Array.isArray(node)) return node.map((x) => walk(x, `${path}[]`));
      if (node && typeof node === 'object') {
        const out: { [k: string]: Json } = {};
        for (const [k, v] of Object.entries(node)) out[k] = walk(v, path ? `${path}.${k}` : k);
        return out;
      }
      return node;
    };
    return walk(data, '');
  }

  /** LLM 문장의 자리표시자를 원값으로 치환한다. 모르는 자리표시자는 '확인 필요'로 바꾼다(지어낸 키 방지). */
  unmask(text: string): string {
    return text.replace(/\{\{\s*v:([a-z0-9_]+)\s*\}\}/gi, (_m, key: string) => this.values.get(key.toLowerCase()) ?? '확인 필요');
  }

  /** 테스트·검증용: 금고에 든 원값 목록 */
  rawValues(): string[] {
    return [...this.values.values()];
  }
}

/** 공급자 요청 본문에 민감 원값이 섞였는지 검사한다(마지막 방어선). 숫자는 3자리 이상만 본다. */
export function leaksRaw(body: string, raws: string[]): string[] {
  return raws.filter((r) => {
    const v = r.trim();
    if (!v) return false;
    if (/^-?\d+(\.\d+)?$/.test(v) && v.replace(/[-.]/g, '').length < 3) return false;
    return body.includes(v);
  });
}
