// Google 캘린더 커넥터(OAuth 2.0 + Calendar API v3). 유료 서비스 없음 — Calendar API 는 무료 할당량 안에서 쓴다.
// 보안:
// - state: 로그인한 사용자만 만들 수 있는 10분·1회용 값(쓰자마자 지움) + PKCE(S256). 카카오 콜백과 같은 이유로 콜백은 세션 대신 state 로 검증한다.
// - redirect_uri: PUBLIC_BASE_URL 에서만 만들고, 토큰 교환 때도 같은 값을 보낸다(구글이 등록된 값과 비교한다).
// - scope: calendar.events(일정 읽기·쓰기) + drive.readonly(내 정보 출처, D-29 — 읽기만). 연락처·메일·사진은 요청하지 않는다.
//   드라이브는 동의 화면에서 빼도 캘린더는 연결된다(드라이브만 꺼짐).
// - 토큰: access·refresh 모두 AES-GCM(키 RANG_ENCRYPTION_KEY, AAD 'rang-gcal')으로 settings 에 저장. 프런트로 보내지 않는다.
// - 연결 정보가 없으면 캘린더 기능만 꺼지고 나머지는 정상 동작한다.
import type { CalendarEventDto, CalendarStatusDto } from '../../../shared/types';
import type { AppDeps, Env } from '../env';
import { noteConnector } from '../hub/note';
import { getSetting, putSetting } from '../lib/kv';
import { kstDay } from '../lib/time';
import { base64Url, decryptSecret, encryptSecret, randomToken } from '../security/crypto';
import { redact } from '../security/redact';

const TOKEN_KEY = 'gcal.tokens';
const STATE_KEY = 'gcal.oauth_state';
const ERROR_KEY = 'gcal.last_error';
const REAUTH_KEY = 'gcal.needs_reauth';
const DEMO_KEY = 'gcal.demo_events';
const AAD = 'rang-gcal';
export const GCAL_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const API = 'https://www.googleapis.com/calendar/v3';
export const TZ = 'Asia/Seoul';

interface Tokens {
  access: string;
  accessExp: string;
  refresh: string;
  scope: string;
}

export class CalendarNotConnected extends Error {
  constructor(public readonly reason: 'not_configured' | 'not_connected' | 'reauth') {
    super(reason);
  }
}

const ring = (env: Env) => ({ current: env.RANG_ENCRYPTION_KEY, previous: env.RANG_ENCRYPTION_KEY_PREVIOUS });
export const calendarRedirectUri = (env: Env) => (env.PUBLIC_BASE_URL ? `${env.PUBLIC_BASE_URL.replace(/\/$/, '')}/api/calendar/callback` : null);
const configured = (env: Env) => Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.PUBLIC_BASE_URL && env.RANG_ENCRYPTION_KEY);
const calId = (env: Env) => encodeURIComponent(env.GOOGLE_CALENDAR_ID || 'primary');

async function sha256b64u(s: string): Promise<string> {
  return base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))));
}

async function noteError(env: Env, deps: AppDeps, detail: string | null) {
  await putSetting(env.DB, ERROR_KEY, detail ? { at: deps.now().toISOString(), detail: redact(detail, 200) } : null, deps.now());
}

// ---------------- OAuth ----------------
export async function calendarAuthorizeUrl(env: Env, deps: AppDeps): Promise<string> {
  const redirect = calendarRedirectUri(env);
  if (!configured(env) || !redirect) throw new CalendarNotConnected('not_configured');
  const state = randomToken(24);
  const verifier = randomToken(48);
  await putSetting(env.DB, STATE_KEY, { state, verifier, exp: deps.now().getTime() + 10 * 60_000 }, deps.now());
  const q = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID!,
    redirect_uri: redirect,
    response_type: 'code',
    scope: `${GCAL_SCOPE} ${DRIVE_SCOPE}`,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'false',
    state,
    code_challenge: await sha256b64u(verifier),
    code_challenge_method: 'S256',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

async function tokenRequest(env: Env, deps: AppDeps, form: Record<string, string>) {
  const body = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID ?? '', client_secret: env.GOOGLE_CLIENT_SECRET ?? '', ...form });
  const res = await deps.fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: body.toString() });
  const j = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; refresh_token?: string; scope?: string; error?: string };
  return { ok: res.ok && Boolean(j.access_token), status: res.status, body: j };
}

/** 콜백: state 검증(1회용) → 코드 교환(PKCE) → scope 확인 → 암호화 저장 */
export async function calendarCallback(env: Env, deps: AppDeps, params: { code?: string; state?: string; error?: string }): Promise<void> {
  const saved = await getSetting<{ state: string; verifier: string; exp: number } | null>(env.DB, STATE_KEY, null);
  // 맞는 state 는 토큰 교환 전에 바로 지운다(1회용, 재전송 방지). 틀린 state 로 온 요청이 진행 중인 정상 연결을 망치지 않도록 틀리면 그대로 둔다.
  if (!saved || !params.state || saved.state !== params.state || saved.exp < deps.now().getTime()) throw new Error('캘린더 연결 요청이 만료됐거나 올바르지 않습니다. 설정에서 다시 연결하세요.');
  await putSetting(env.DB, STATE_KEY, null, deps.now());
  if (params.error) {
    await noteError(env, deps, `연결 거부: ${params.error}`);
    throw new Error('캘린더 연결을 취소했습니다.');
  }
  if (!params.code) throw new Error('구글 응답에 코드가 없습니다.');
  const r = await tokenRequest(env, deps, { grant_type: 'authorization_code', code: params.code, redirect_uri: calendarRedirectUri(env) ?? '', code_verifier: saved.verifier });
  if (!r.ok) {
    await noteError(env, deps, `토큰 교환 실패(HTTP ${r.status} ${r.body.error ?? ''})`);
    throw new Error('구글 토큰 교환에 실패했습니다.');
  }
  const scope = r.body.scope ?? '';
  if (!scope.split(' ').includes(GCAL_SCOPE)) {
    await noteError(env, deps, '캘린더 권한이 허용되지 않음');
    throw new Error('캘린더 권한에 동의하지 않아 연결하지 않았습니다.');
  }
  if (!r.body.refresh_token) {
    await noteError(env, deps, 'refresh_token 없음(다시 연결 필요)');
    throw new Error('구글이 갱신 토큰을 주지 않았습니다. 구글 계정의 타사 앱 접근에서 랭을 지운 뒤 다시 연결하세요.');
  }
  const t: Tokens = { access: r.body.access_token!, accessExp: new Date(deps.now().getTime() + (r.body.expires_in ?? 3600) * 1000).toISOString(), refresh: r.body.refresh_token, scope };
  await putSetting(env.DB, TOKEN_KEY, await encryptSecret(ring(env), JSON.stringify(t), AAD), deps.now());
  await putSetting(env.DB, REAUTH_KEY, false, deps.now());
  await noteError(env, deps, null);
}

async function readTokens(env: Env): Promise<Tokens | null> {
  const enc = await getSetting<string | null>(env.DB, TOKEN_KEY, null);
  if (!enc || !env.RANG_ENCRYPTION_KEY) return null;
  try {
    return JSON.parse(await decryptSecret(ring(env), enc, AAD)) as Tokens;
  } catch {
    return null;
  }
}

/** 유효한 access token. 만료 2분 전이면 갱신. 갱신이 거절되면(invalid_grant) 재인증 필요로 표시한다. */
async function accessToken(env: Env, deps: AppDeps): Promise<string> {
  if (!configured(env)) throw new CalendarNotConnected('not_configured');
  let t = await readTokens(env);
  if (!t) throw new CalendarNotConnected('not_connected');
  if (new Date(t.accessExp).getTime() - deps.now().getTime() < 2 * 60_000) {
    const r = await tokenRequest(env, deps, { grant_type: 'refresh_token', refresh_token: t.refresh });
    if (!r.ok) {
      if (r.status === 400 || r.status === 401) {
        await putSetting(env.DB, REAUTH_KEY, true, deps.now());
        await noteError(env, deps, `토큰 갱신 거절(${r.body.error ?? r.status})`);
        await noteConnector(env, deps.now(), 'google_calendar', false, `토큰 갱신 거절(HTTP ${r.status})`);
        throw new CalendarNotConnected('reauth');
      }
      throw new Error(`토큰 갱신 실패(HTTP ${r.status})`);
    }
    t = { ...t, access: r.body.access_token!, accessExp: new Date(deps.now().getTime() + (r.body.expires_in ?? 3600) * 1000).toISOString(), refresh: r.body.refresh_token ?? t.refresh };
    await putSetting(env.DB, TOKEN_KEY, await encryptSecret(ring(env), JSON.stringify(t), AAD), deps.now());
  }
  return t.access;
}

/** 드라이브 읽기 권한까지 받았는가(내 정보 출처) */
export async function driveGranted(env: Env): Promise<boolean> {
  if (!configured(env) || env.APP_MODE === 'demo') return false;
  const t = await readTokens(env);
  return Boolean(t?.scope.split(' ').includes(DRIVE_SCOPE)) && !(await getSetting<boolean>(env.DB, REAUTH_KEY, false));
}

/** 드라이브 API 호출(같은 구글 연결의 토큰) */
export async function driveFetch(env: Env, deps: AppDeps, path: string): Promise<Response> {
  const token = await accessToken(env, deps);
  const res = await deps.fetch(`https://www.googleapis.com/drive/v3${path}`, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok && res.status !== 404) throw new Error(`드라이브 HTTP ${res.status}`);
  return res;
}

export async function calendarStatus(env: Env): Promise<CalendarStatusDto> {
  const demo = env.APP_MODE === 'demo';
  const lastError = await getSetting<{ at: string; detail: string } | null>(env.DB, ERROR_KEY, null);
  if (demo) return { configured: true, connected: true, needsReauth: false, calendar: '데모 캘린더', lastError: null, redirectUri: calendarRedirectUri(env), demo };
  const tokens = configured(env) ? await readTokens(env) : null;
  const needsReauth = await getSetting<boolean>(env.DB, REAUTH_KEY, false);
  return { configured: configured(env), connected: Boolean(tokens) && !needsReauth, needsReauth: Boolean(tokens) && needsReauth, calendar: tokens ? '기본 캘린더' : null, lastError, redirectUri: calendarRedirectUri(env), demo };
}

/** 연결 해제: 구글에 토큰 폐기 요청(실패해도 진행) → 저장된 암호문 삭제 */
export async function calendarDisconnect(env: Env, deps: AppDeps): Promise<void> {
  const t = await readTokens(env);
  if (t && env.APP_MODE !== 'demo') {
    await deps.fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: t.refresh }).toString() }).catch(() => undefined);
  }
  await putSetting(env.DB, TOKEN_KEY, null, deps.now());
  await putSetting(env.DB, REAUTH_KEY, false, deps.now());
  await noteError(env, deps, null);
  cacheOf(env).clear();
}

// ---------------- 일정 API ----------------
interface GEvent {
  id: string;
  etag?: string;
  status?: string;
  summary?: string;
  location?: string;
  htmlLink?: string;
  recurringEventId?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  /** 랭이 만든 일정의 멱등 키(응답이 끊겼을 때 다시 만들지 않고 조회로 대조) */
  extendedProperties?: { private?: Record<string, string> };
}

/** 하루 종일 일정의 date(YYYY-MM-DD)는 KST 자정으로 바꾼다 */
const kstMidnight = (date: string) => new Date(`${date}T00:00:00+09:00`).toISOString();

export function toDto(e: GEvent): CalendarEventDto & { etag: string | null } {
  const allDay = Boolean(e.start?.date && !e.start?.dateTime);
  return {
    id: e.id,
    etag: e.etag ?? null,
    title: e.summary?.trim() || '(제목 없음)',
    start: allDay ? kstMidnight(e.start!.date!) : new Date(e.start?.dateTime ?? 0).toISOString(),
    end: allDay ? kstMidnight(e.end?.date ?? e.start!.date!) : new Date(e.end?.dateTime ?? e.start?.dateTime ?? 0).toISOString(),
    allDay,
    recurring: Boolean(e.recurringEventId),
    location: e.location ?? null,
    href: e.htmlLink && e.htmlLink.startsWith('https://www.google.com/calendar') ? e.htmlLink : e.htmlLink?.startsWith('https://calendar.google.com/') ? e.htmlLink : null,
  };
}
export type CalEvent = ReturnType<typeof toDto>;

// 캐시는 DB 바인딩(=환경)마다 따로 둔다. 데모·운영·테스트 환경이 같은 isolate 에 있어도 섞이지 않게
const caches = new WeakMap<object, Map<string, { at: number; value: CalEvent[] }>>();
const cacheOf = (env: Env) => {
  let c = caches.get(env.DB);
  if (!c) caches.set(env.DB, (c = new Map()));
  return c;
};

async function gfetch(env: Env, deps: AppDeps, path: string, init: RequestInit & { etag?: string | null } = {}): Promise<Response> {
  const token = await accessToken(env, deps);
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: 'application/json' };
  if (init.body) headers['content-type'] = 'application/json';
  if (init.etag) headers['if-match'] = init.etag;
  const res = await deps.fetch(`${API}${path}`, { method: init.method ?? 'GET', headers, body: init.body });
  if (res.status === 401) {
    await putSetting(env.DB, REAUTH_KEY, true, deps.now());
    await noteConnector(env, deps.now(), 'google_calendar', false, '다시 연결 필요(HTTP 401)');
    throw new CalendarNotConnected('reauth');
  }
  // 404(없는 일정)·412(그사이 바뀜)는 연결 문제가 아니라 적지 않는다
  if (res.ok) await noteConnector(env, deps.now(), 'google_calendar', true);
  else if (res.status === 403 || res.status >= 500) await noteConnector(env, deps.now(), 'google_calendar', false, `HTTP ${res.status}`);
  return res;
}

// ---- 데모: D1 settings 에 가짜 일정(오늘 기준)을 둔다. 외부 호출 없음 ----
async function demoEvents(env: Env, deps: AppDeps): Promise<GEvent[]> {
  const saved = await getSetting<{ day: string; events: GEvent[] } | null>(env.DB, DEMO_KEY, null);
  const today = kstDay(deps.now());
  if (saved && saved.day === today) return saved.events;
  const at = (dayOffset: number, h: number, m = 0) => new Date(new Date(`${today}T00:00:00+09:00`).getTime() + dayOffset * 86400_000 + (h * 60 + m) * 60_000).toISOString();
  const d = (off: number) => kstDay(new Date(new Date(`${today}T12:00:00+09:00`).getTime() + off * 86400_000));
  const events: GEvent[] = [
    { id: 'demo1', etag: '"1"', summary: '팀 주간 회의', start: { dateTime: at(0, 14) }, end: { dateTime: at(0, 15) } },
    { id: 'demo2', etag: '"1"', summary: '치과 정기 검진', start: { dateTime: at(1, 10, 30) }, end: { dateTime: at(1, 11, 30) } },
    { id: 'demo3', etag: '"1"', summary: '서현 생일', start: { date: d(3) }, end: { date: d(4) } },
    { id: 'demo4', etag: '"1"', summary: '운동', recurringEventId: 'demoR', start: { dateTime: at(2, 19) }, end: { dateTime: at(2, 20) } },
  ];
  await putSetting(env.DB, DEMO_KEY, { day: today, events }, deps.now());
  return events;
}
async function saveDemo(env: Env, deps: AppDeps, events: GEvent[]) {
  await putSetting(env.DB, DEMO_KEY, { day: kstDay(deps.now()), events }, deps.now());
}

/** 기간 일정(반복 일정은 회차로 펼친다). 2분 캐시로 같은 질문의 반복 호출을 줄인다. */
/** opts.fresh: 캐시를 쓰지 않고 다시 읽는다(승인 직전 재조회, R50-02) */
export async function listEvents(env: Env, deps: AppDeps, from: Date, to: Date, opts: { fresh?: boolean } = {}): Promise<CalEvent[]> {
  const key = `${from.toISOString()}|${to.toISOString()}`;
  const cache = cacheOf(env);
  const hit = cache.get(key);
  if (!opts.fresh && hit && deps.now().getTime() - hit.at < 2 * 60_000) return hit.value;
  let items: GEvent[];
  if (env.APP_MODE === 'demo') {
    items = (await demoEvents(env, deps)).filter((e) => {
      const ev = toDto(e);
      return new Date(ev.end) > from && new Date(ev.start) < to;
    });
  } else {
    const q = new URLSearchParams({ singleEvents: 'true', orderBy: 'startTime', timeMin: from.toISOString(), timeMax: to.toISOString(), maxResults: '100', timeZone: TZ });
    items = [];
    for (let page = 0; page < 5; page++) {
      const res = await gfetch(env, deps, `/calendars/${calId(env)}/events?${q}`);
      if (!res.ok) throw new Error(`캘린더 조회 실패(HTTP ${res.status})`);
      const b = (await res.json()) as { items?: GEvent[]; nextPageToken?: string };
      items.push(...(b.items ?? []));
      if (!b.nextPageToken) break;
      q.set('pageToken', b.nextPageToken);
    }
  }
  const value = items.filter((e) => e.status !== 'cancelled').map(toDto).sort((a, b) => a.start.localeCompare(b.start));
  cache.set(key, { at: deps.now().getTime(), value });
  if (cache.size > 50) cache.delete(cache.keys().next().value!);
  return value;
}

export async function getEvent(env: Env, deps: AppDeps, id: string): Promise<CalEvent | null> {
  if (env.APP_MODE === 'demo') {
    const e = (await demoEvents(env, deps)).find((x) => x.id === id);
    return e ? toDto(e) : null;
  }
  const res = await gfetch(env, deps, `/calendars/${calId(env)}/events/${encodeURIComponent(id)}`);
  if (res.status === 404 || res.status === 410) return null;
  if (!res.ok) throw new Error(`일정 조회 실패(HTTP ${res.status})`);
  const e = (await res.json()) as GEvent;
  // 지운 일정도 한동안 200 + status=cancelled 로 온다 → 없는 것으로 본다(안 그러면 삭제 확인이 실패로 기록된다)
  return e.status === 'cancelled' ? null : toDto(e);
}

export interface EventInput {
  title: string;
  start: string;
  end: string;
  allDay: boolean;
}
function toGoogle(i: EventInput): Partial<GEvent> & { summary: string } {
  if (i.allDay) return { summary: i.title, start: { date: kstDay(new Date(i.start)) }, end: { date: kstDay(new Date(i.end)) } };
  return { summary: i.title, start: { dateTime: i.start, timeZone: TZ } as GEvent['start'], end: { dateTime: i.end, timeZone: TZ } as GEvent['end'] };
}

export async function createEvent(env: Env, deps: AppDeps, i: EventInput & { rangKey?: string }): Promise<CalEvent> {
  cacheOf(env).clear();
  const body: Partial<GEvent> = { ...toGoogle(i), ...(i.rangKey ? { extendedProperties: { private: { rangKey: i.rangKey } } } : {}) };
  if (env.APP_MODE === 'demo') {
    const list = await demoEvents(env, deps);
    // 같은 키로 이미 만들었으면 새로 만들지 않는다(데모도 운영과 같은 멱등 규칙)
    const dup = i.rangKey ? list.find((x) => x.extendedProperties?.private?.rangKey === i.rangKey) : undefined;
    if (dup) return toDto(dup);
    const e: GEvent = { id: `demo${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, etag: '"1"', ...body };
    await saveDemo(env, deps, [...list, e]);
    return toDto(e);
  }
  const res = await gfetch(env, deps, `/calendars/${calId(env)}/events`, { method: 'POST', body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`일정 등록 실패(HTTP ${res.status})`);
  return toDto((await res.json()) as GEvent);
}

/** 랭 멱등 키로 만든 일정 찾기(캐시 없이). 응답이 끊긴 뒤 다시 만들기 전에 먼저 부른다 */
export async function findByRangKey(env: Env, deps: AppDeps, rangKey: string): Promise<CalEvent | null> {
  if (env.APP_MODE === 'demo') {
    const e = (await demoEvents(env, deps)).find((x) => x.extendedProperties?.private?.rangKey === rangKey);
    return e ? toDto(e) : null;
  }
  const q = new URLSearchParams({ privateExtendedProperty: `rangKey=${rangKey}`, maxResults: '5', showDeleted: 'false' });
  const res = await gfetch(env, deps, `/calendars/${calId(env)}/events?${q}`);
  if (!res.ok) throw new Error(`일정 대조 실패(HTTP ${res.status})`);
  const items = ((await res.json()) as { items?: GEvent[] }).items ?? [];
  const hit = items.find((x) => x.status !== 'cancelled');
  return hit ? toDto(hit) : null;
}

/** etag 가 다르면(승인 사이에 일정이 바뀌면) 412 → 덮어쓰지 않는다 */
export async function updateEvent(env: Env, deps: AppDeps, id: string, etag: string | null, i: Partial<EventInput> & { allDay?: boolean }): Promise<CalEvent | 'conflict' | null> {
  cacheOf(env).clear();
  if (env.APP_MODE === 'demo') {
    const list = await demoEvents(env, deps);
    const idx = list.findIndex((x) => x.id === id);
    if (idx < 0) return null;
    const cur = toDto(list[idx]!);
    if (etag && list[idx]!.etag !== etag) return 'conflict';
    const next: GEvent = { ...list[idx]!, etag: `"${Number(String(list[idx]!.etag ?? '"1"').replace(/\D/g, '') || 1) + 1}"`, ...toGoogle({ title: i.title ?? cur.title, start: i.start ?? cur.start, end: i.end ?? cur.end, allDay: i.allDay ?? cur.allDay }) };
    list[idx] = next;
    await saveDemo(env, deps, list);
    return toDto(next);
  }
  const cur = await getEvent(env, deps, id);
  if (!cur) return null;
  const body = toGoogle({ title: i.title ?? cur.title, start: i.start ?? cur.start, end: i.end ?? cur.end, allDay: i.allDay ?? cur.allDay });
  const res = await gfetch(env, deps, `/calendars/${calId(env)}/events/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body), etag });
  if (res.status === 412) return 'conflict';
  if (res.status === 404 || res.status === 410) return null;
  if (!res.ok) throw new Error(`일정 수정 실패(HTTP ${res.status})`);
  return toDto((await res.json()) as GEvent);
}

export async function deleteEvent(env: Env, deps: AppDeps, id: string, etag: string | null): Promise<'deleted' | 'conflict' | 'missing' | 'forbidden'> {
  cacheOf(env).clear();
  if (env.APP_MODE === 'demo') {
    const list = await demoEvents(env, deps);
    const e = list.find((x) => x.id === id);
    if (!e) return 'missing';
    if (etag && e.etag !== etag) return 'conflict';
    await saveDemo(env, deps, list.filter((x) => x.id !== id));
    return 'deleted';
  }
  const res = await gfetch(env, deps, `/calendars/${calId(env)}/events/${encodeURIComponent(id)}`, { method: 'DELETE', etag });
  if (res.status === 412) return 'conflict';
  if (res.status === 404 || res.status === 410) return 'missing';
  // 권한 오류는 "지워짐"과 다르다(읽기 전용 캘린더·공유 일정). 삭제했다고 말하지 않는다
  if (res.status === 403) return 'forbidden';
  if (!res.ok) throw new Error(`일정 삭제 실패(HTTP ${res.status})`);
  return 'deleted';
}

/** 겹치는 일정(자기 자신 제외) */
export function overlaps(events: CalEvent[], start: string, end: string, exceptId?: string): CalEvent[] {
  const s = new Date(start).getTime();
  const e = new Date(end).getTime();
  return events.filter((x) => x.id !== exceptId && new Date(x.start).getTime() < e && new Date(x.end).getTime() > s);
}

export function notConnectedText(reason: CalendarNotConnected['reason']): string {
  if (reason === 'not_configured') return '구글 캘린더가 아직 설정되지 않았어요(GOOGLE_CLIENT_ID·GOOGLE_CLIENT_SECRET). 설정 → 캘린더에 방법이 있어요.';
  if (reason === 'reauth') return '구글 캘린더 연결이 만료됐어요. 설정 → 캘린더에서 다시 연결해 주세요.';
  return '구글 캘린더가 연결되지 않았어요. 설정 → 캘린더에서 연결해 주세요.';
}
