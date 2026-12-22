/** Workers KV 흉내: 라이브러리가 쓰는 get/put/delete/list 만. 만료는 Date.now() 기준(가짜 시계로 시험한다) */
export function fakeKv() {
  const m = new Map<string, { v: string; exp: number | null; meta: unknown }>();
  const live = (k: string) => {
    const e = m.get(k);
    if (e?.exp && e.exp <= Date.now()) m.delete(k);
    return m.get(k);
  };
  return {
    keys: () => [...m.keys()],
    dump: () => JSON.stringify([...m.entries()]),
    async get(k: string, o?: { type?: string } | string) {
      const e = live(k);
      if (!e) return null;
      return (typeof o === 'string' ? o : o?.type) === 'json' ? JSON.parse(e.v) : e.v;
    },
    async put(k: string, v: string, o: { expirationTtl?: number; expiration?: number; metadata?: unknown } = {}) {
      m.set(k, { v, exp: o.expirationTtl ? Date.now() + o.expirationTtl * 1000 : o.expiration ? o.expiration * 1000 : null, meta: o.metadata });
    },
    async delete(k: string) {
      m.delete(k);
    },
    async list(o: { prefix?: string } = {}) {
      return { keys: [...m.keys()].filter((k) => live(k) && k.startsWith(o.prefix ?? '')).map((name) => ({ name, metadata: m.get(name)!.meta })), list_complete: true, cursor: '' };
    },
  };
}
