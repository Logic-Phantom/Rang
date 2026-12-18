// API 클라이언트: 세션 쿠키(HttpOnly) + 세션별 CSRF 토큰. 응답 형식은 HQ와 같다({ ok, data } | { ok:false, error }).
import type { ChatEvent } from '@shared/types';

let csrfToken = '';
export const getCsrf = () => csrfToken;
export function setCsrf(token: string) {
  csrfToken = token;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    /** 서버가 함께 보낸 정보(예: 대상이 바뀌어 새로 만든 승인 카드 id) */
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

async function parse<T>(res: Response): Promise<T> {
  let body: { ok: boolean; data?: T; error?: { code: string; message: string; details?: unknown } } | null = null;
  try {
    body = await res.json();
  } catch {
    /* 비어 있거나 JSON이 아님 */
  }
  if (!res.ok || !body?.ok) {
    throw new ApiError(res.status, body?.error?.code ?? 'NETWORK', body?.error?.message ?? '서버에 연결하지 못했습니다.', body?.error?.details);
  }
  return body.data as T;
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const method = init.method ?? 'GET';
  const headers: Record<string, string> = { accept: 'application/json' };
  if (method !== 'GET') {
    headers['content-type'] = 'application/json';
    headers['x-csrf-token'] = csrfToken;
  }
  const res = await fetch(path, {
    method,
    headers,
    credentials: 'same-origin',
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return parse<T>(res);
}

/** /api/chat SSE 스트림을 읽어 이벤트마다 콜백을 부른다. */
export async function streamChat(text: string, voice: boolean, onEvent: (e: ChatEvent) => void, signal?: AbortSignal) {
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken, accept: 'text/event-stream' },
    credentials: 'same-origin',
    body: JSON.stringify({ text, voice }),
    signal,
  });
  if (!res.ok || !res.body) {
    await parse(res);
    return;
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let idx: number;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const data = chunk
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trimStart())
        .join('\n');
      if (data) {
        try {
          onEvent(JSON.parse(data) as ChatEvent);
        } catch {
          /* 깨진 이벤트는 버린다 */
        }
      }
    }
  }
}
