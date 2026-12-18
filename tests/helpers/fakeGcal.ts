// 상태를 가진 가짜 Google 캘린더(랭 4.1~). 실제 Google 에는 요청하지 않는다.
// - 일정 목록·단건 조회·생성·수정(If-Match)·삭제, privateExtendedProperty 조회
// - 장애 주입: 다음 POST 는 처리한 뒤 응답을 끊는다(timeoutAfterWrite), 다음 DELETE 는 403(forbidDelete)
import { json, mockFetch, type MockCall } from './harness';
import { GCAL_SCOPE } from '../../worker/src/connectors/gcal';

export interface FakeEvent {
  id: string;
  etag: string;
  summary: string;
  start: { dateTime?: string; date?: string };
  end: { dateTime?: string; date?: string };
  status?: string;
  extendedProperties?: { private?: Record<string, string> };
}

export function fakeGcal(initial: FakeEvent[] = []) {
  const state = {
    events: [...initial],
    posts: 0,
    patches: 0,
    deletes: 0,
    timeoutAfterWrite: false,
    lookupFails: false,
    forbidDelete: false,
    seq: 0,
  };
  const tombs = new Map<string, FakeEvent>();
  const BASE = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
  const m = mockFetch((c: MockCall) => {
    if (c.url === 'https://oauth2.googleapis.com/token') return json({ access_token: 'acc', expires_in: 3600, refresh_token: 'ref', scope: GCAL_SCOPE });
    if (c.url === 'https://oauth2.googleapis.com/revoke') return new Response(null, { status: 200 });
    if (!c.url.startsWith(BASE)) throw new Error(`예상하지 못한 호출 ${c.url}`);
    const rest = c.url.slice(BASE.length);
    if (c.method === 'GET' && rest.startsWith('?')) {
      const q = new URLSearchParams(rest.slice(1));
      const prop = q.get('privateExtendedProperty');
      if (prop) {
        if (state.lookupFails) throw new Error('network down');
        const [k, v] = prop.split('=');
        return json({ items: state.events.filter((e) => e.extendedProperties?.private?.[k!] === v) });
      }
      const from = q.get('timeMin') ? new Date(q.get('timeMin')!).getTime() : -Infinity;
      const to = q.get('timeMax') ? new Date(q.get('timeMax')!).getTime() : Infinity;
      const t = (x: { dateTime?: string; date?: string }) => new Date(x.dateTime ?? `${x.date}T00:00:00+09:00`).getTime();
      return json({ items: state.events.filter((e) => t(e.end) > from && t(e.start) < to) });
    }
    if (c.method === 'POST' && rest === '') {
      state.posts++;
      const b = JSON.parse(c.body) as Omit<FakeEvent, 'id' | 'etag'>;
      const e: FakeEvent = { id: `ev${++state.seq}`, etag: '"1"', summary: b.summary, start: b.start, end: b.end, extendedProperties: b.extendedProperties };
      state.events.push(e);
      if (state.timeoutAfterWrite) {
        state.timeoutAfterWrite = false;
        throw new Error('The operation timed out');
      }
      return json(e);
    }
    const id = decodeURIComponent(rest.slice(1));
    const idx = state.events.findIndex((e) => e.id === id);
    if (c.method === 'GET') return idx >= 0 ? json(state.events[idx]) : tombs.has(id) ? json(tombs.get(id)) : new Response('{}', { status: 404 });
    if (c.method === 'PATCH') {
      state.patches++;
      if (idx < 0) return new Response('{}', { status: 404 });
      const cur = state.events[idx]!;
      if (c.headers['if-match'] && c.headers['if-match'] !== cur.etag) return new Response('{}', { status: 412 });
      const b = JSON.parse(c.body) as Partial<FakeEvent>;
      const next = { ...cur, ...b, etag: `"${Number(cur.etag.replace(/\D/g, '')) + 1}"` };
      state.events[idx] = next;
      return json(next);
    }
    if (c.method === 'DELETE') {
      state.deletes++;
      if (state.forbidDelete) return new Response('{}', { status: 403 });
      if (idx < 0) return new Response('{}', { status: 404 });
      // 실제 Google 처럼: 지운 일정도 단건 조회에는 status=cancelled 로 200 이 온다
      tombs.set(state.events[idx]!.id, { ...state.events[idx]!, status: 'cancelled' });
      state.events.splice(idx, 1);
      return new Response(null, { status: 204 });
    }
    throw new Error(`예상하지 못한 호출 ${c.method} ${c.url}`);
  });
  /** 사용자가 캘린더 앱에서 직접 바꾼 것처럼(etag 증가) */
  const touch = (id: string, patch: Partial<FakeEvent>) => {
    const i = state.events.findIndex((e) => e.id === id);
    const cur = state.events[i]!;
    state.events[i] = { ...cur, ...patch, etag: `"${Number(cur.etag.replace(/\D/g, '')) + 1}"` };
  };
  return { ...m, state, touch };
}

export const GCAL_ENV = { GOOGLE_CLIENT_ID: 'cid.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'sec' };

/** 하네스에서 OAuth 를 끝까지 진행해 캘린더를 연결한다 */
export async function connectCalendar(h: { request: (m: string, p: string, b?: unknown) => Response | Promise<Response> }) {
  const go = await h.request('GET', '/api/calendar/connect');
  const state = new URL(go.headers.get('location')!).searchParams.get('state')!;
  const back = await h.request('GET', `/api/calendar/callback?code=abc&state=${state}`);
  if (back.headers.get('location') !== '/settings?calendar=connected') throw new Error('캘린더 연결 실패');
}
