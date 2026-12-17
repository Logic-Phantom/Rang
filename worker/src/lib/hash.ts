// 키 순서와 무관한 JSON·짧은 해시(승인 카드와 실행 인자 비교, 중복 키). 순환 의존을 피하려고 lib 에 둔다.
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v as Record<string, unknown>)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v ?? null);
}

export async function sha256hex(s: string, bytes = 16): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return Array.from(d.slice(0, bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function argsHash(args: unknown): Promise<string> {
  return sha256hex(canonical(args));
}
