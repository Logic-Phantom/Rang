// 랭 4.0 API(추가만): Personal Inbox · 생활 장부 · 사람과 중요한 날짜 · 가격 감시 · 생활 설정 · 내보내기/삭제 · 메일 상태.
// 기존 /api/* 세션·CSRF 검사 뒤에 붙는다. 원본 파일은 받지 않는다(브라우저가 글자만 보낸다, 이미지는 줄인 것 한 장).
import type { Hono } from 'hono';
import { z } from 'zod';
import { DATE_KINDS, INBOX_KINDS, INBOX_STATUSES, LIFE_KINDS, RECORD_STATES, RELATIONSHIP_TYPES, type ExtractedField, type MailStatusDto } from '../../../shared/life';
import { DEFAULT_SETTINGS, type SettingsDto } from '../../../shared/types';
import { pokeAgenda } from '../agenda/Agenda';
import type { AppDeps, Env } from '../env';
import { badRequest, conflict, notFound } from '../lib/http';
import { audit, getSetting } from '../lib/kv';
import { convertInbox } from '../life/convert';
import { applyReturn, listLinks, planMulti, planReturn, runMulti } from '../life/multi';
import { featureOn } from '../lib/features';
import { onScopeDeleted, purgeDeleted } from '../report/rollup';
import { isValidDate } from '../life/dates';
import { lifeOverview, upcoming } from '../life/due';
import { ingest, MAX_IMAGE_BYTES, MAX_TEXT } from '../life/ingest';
import { checkPriceItem, observeManual } from '../life/price';
import {
  createDate,
  createLife,
  createPerson,
  createPrice,
  deleteAllLife,
  deleteDate,
  deleteInbox,
  deleteLife,
  deletePerson,
  deletePrice,
  exportLife,
  getInbox,
  getLifePrefs,
  LifeError,
  listDates,
  listInbox,
  listLife,
  listPeople,
  listPrice,
  priceDto,
  putLifePrefs,
  updateDate,
  updateInbox,
  updateLife,
  updatePerson,
  updatePrice,
  type PriceRow,
} from '../life/store';
import { first } from '../lib/db';
import type { AppVars } from '../security/session';
import { SETTINGS_KEY } from './auth';
import { decryptSecret } from '../security/crypto';

const date = z.string().refine(isValidDate, '날짜는 YYYY-MM-DD');
const offsets = z.array(z.number().int().min(0).max(366)).max(6).nullable();
const fieldSchema = z.object({
  key: z.string().min(1).max(40),
  value: z.union([z.string().max(500), z.number().int(), z.null()]),
  confidence: z.enum(['verified', 'needs_confirmation', 'uncertain', 'failed']),
  source: z.enum(['user', 'text', 'url', 'pdf', 'image', 'email', 'voice', 'ai']),
  evidence: z.string().max(300).nullable(),
});
const ingestInput = z.object({
  type: z.enum(['text', 'url', 'image', 'pdf', 'file', 'email', 'voice']),
  text: z.string().max(MAX_TEXT).optional(),
  url: z.string().max(2000).optional(),
  title: z.string().max(300).optional(),
  fileHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  fileName: z.string().max(200).optional(),
  imageBase64: z.string().max(Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 8).optional(),
  imageMime: z.enum(['image/jpeg', 'image/png', 'image/webp']).optional(),
  shared: z.boolean().optional(),
  mail: z.object({ subject: z.string().max(300).optional(), fromDomain: z.string().max(120).optional(), date: z.string().max(40).nullable().optional(), messageId: z.string().max(200).nullable().optional() }).optional(),
  force: z.boolean().optional(),
});
const lifeInput = z.object({
  kind: z.enum(LIFE_KINDS),
  name: z.string().min(1).max(80),
  vendor: z.string().max(60).nullable().optional(),
  amountMinor: z.number().int().min(0).max(1e12).nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).default('KRW'),
  cycle: z.enum(['monthly', 'yearly', 'weekly', 'once']).nullable().optional(),
  dates: z.record(z.string().max(40), date).default({}),
  url: z.string().url().max(500).nullable().optional(),
  phone: z.string().max(20).nullable().optional(),
  reference: z.string().max(20).nullable().optional(),
  notes: z.string().max(500).nullable().optional(),
  alertOffsets: offsets.optional(),
});
// PATCH 는 기본값 없이(zod 4 는 partial 뒤에도 default 를 채워 넣어 빠진 칸을 덮어쓴다)
const lifePatch = z.object({
  name: z.string().min(1).max(80).optional(),
  vendor: z.string().max(60).nullable().optional(),
  amountMinor: z.number().int().min(0).max(1e12).nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  cycle: z.enum(['monthly', 'yearly', 'weekly', 'once']).nullable().optional(),
  dates: z.record(z.string().max(40), date).optional(),
  url: z.string().url().max(500).nullable().optional(),
  phone: z.string().max(20).nullable().optional(),
  reference: z.string().max(20).nullable().optional(),
  notes: z.string().max(500).nullable().optional(),
  alertOffsets: offsets.optional(),
  status: z.enum(['active', 'ended', 'archived']).optional(),
  fixedcostRef: z.string().max(80).nullable().optional(),
  recordState: z.enum(RECORD_STATES).optional(),
});
const datePatch = z.object({
  month: z.number().int().min(1).max(12).optional(),
  day: z.number().int().min(1).max(31).optional(),
  repeatYearly: z.boolean().optional(),
  label: z.string().max(80).optional(),
  alertOffsets: offsets.optional(),
  solarOverride: date.nullable().optional(),
});
const personInput = z.object({ displayName: z.string().min(1).max(40), relationship: z.enum(RELATIONSHIP_TYPES), notes: z.string().max(300).nullable().optional(), allowDuplicate: z.boolean().optional() });
const dateInput = z.object({
  personId: z.string().max(40).nullable().default(null),
  kind: z.enum(DATE_KINDS),
  calendarType: z.enum(['solar', 'lunar']).default('solar'),
  month: z.number().int().min(1).max(12),
  day: z.number().int().min(1).max(31),
  year: z.number().int().min(1900).max(2200).nullable().optional(),
  repeatYearly: z.boolean().default(true),
  solarOverride: date.nullable().optional(),
  label: z.string().max(80).default(''),
  alertOffsets: offsets.optional(),
});
const priceInput = z.object({ url: z.string().url().max(2000), name: z.string().min(1).max(80), targetMinor: z.number().int().min(0).nullable().default(null), currency: z.string().regex(/^[A-Z]{3}$/).default('KRW'), checkHours: z.number().int().min(24).max(24 * 30).default(24) });
const prefsInput = z.object({ kakaoDetail: z.boolean().optional(), scanHour: z.number().int().min(5).max(22).optional(), priceMaxItems: z.number().int().min(1).max(50).optional(), priceDailyFetches: z.number().int().min(0).max(30).optional(), rawRetentionDays: z.number().int().min(0).max(30).optional() });

async function settingsOf(env: Env): Promise<SettingsDto> {
  return { ...DEFAULT_SETTINGS, ...(await getSetting<Partial<SettingsDto>>(env.DB, SETTINGS_KEY, {})) };
}
async function guard<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    if (err instanceof LifeError) throw err.code === 'not_found' ? notFound(err.message) : err.code === 'conflict' ? conflict(err.message) : badRequest(err.message);
    throw err;
  }
}

export function lifeRoutes(app: Hono<{ Bindings: Env; Variables: AppVars }>, deps: AppDeps) {
  // ---------------- Inbox ----------------
  app.get('/api/inbox', async (c) => {
    const st = c.req.query('status')?.split(',').filter((s): s is (typeof INBOX_STATUSES)[number] => (INBOX_STATUSES as readonly string[]).includes(s));
    return c.json({ ok: true, data: await listInbox(c.env, { statuses: st, limit: 100 }) });
  });
  app.post('/api/inbox', async (c) => {
    const input = ingestInput.parse(await c.req.json());
    if (input.type === 'image' && !input.imageBase64 && !input.text?.trim()) throw badRequest('이미지가 비어 있어요.');
    if (input.type === 'image' && input.imageBase64 && !input.imageMime) throw badRequest('JPG·PNG·WEBP 이미지만 받아요.');
    if (input.type !== 'image' && input.type !== 'url' && !input.text?.trim()) throw badRequest('내용이 비어 있어요.');
    const r = await guard(ingest(c.env, deps, input));
    await audit(c.env.DB, deps.now(), 'inbox.add', r.item.id, `${input.type}${r.duplicateOf ? ' dup' : ''}`);
    return c.json({ ok: true, data: r });
  });
  app.get('/api/inbox/:id', async (c) => {
    const it = await getInbox(c.env, c.req.param('id'));
    if (!it) throw notFound();
    return c.json({ ok: true, data: it });
  });
  app.patch('/api/inbox/:id', async (c) => {
    const body = z.object({ kind: z.enum(INBOX_KINDS).optional(), title: z.string().max(120).optional(), fields: z.array(fieldSchema).max(40).optional() }).parse(await c.req.json());
    // 사용자가 고친 값은 user·verified 로
    const fields = body.fields?.map((f) => ({ ...f, source: 'user' as const, confidence: 'verified' as const })) as ExtractedField[] | undefined;
    return c.json({ ok: true, data: await guard(updateInbox(c.env, deps.now(), c.req.param('id'), { kind: body.kind, title: body.title, fields, ...(body.kind || fields ? { status: 'classified' as const } : {}) })) });
  });
  app.post('/api/inbox/:id/convert', async (c) => {
    const body = z.object({ target: z.enum(['life', 'memory', 'reminder', 'price', 'date', 'calendar']), lifeKind: z.enum(LIFE_KINDS).optional(), fields: z.array(fieldSchema).max(40).optional(), relationship: z.enum(RELATIONSHIP_TYPES).optional(), personId: z.string().max(40).nullable().optional() }).parse(await c.req.json());
    const r = await guard(convertInbox(c.env, deps, await settingsOf(c.env), c.req.param('id'), body.target, { lifeKind: body.lifeKind, fields: body.fields as ExtractedField[] | undefined, relationship: body.relationship, personId: body.personId }));
    await audit(c.env.DB, deps.now(), `inbox.convert.${body.target}`, c.req.param('id'), r.id);
    await pokeAgenda(c.env).catch(() => undefined);
    return c.json({ ok: true, data: r });
  });
  // ---- R45-01 다중 등록(원본 한 건 → 여러 목적지) ----
  const selectionSchema = z.object({ target: z.enum(['life', 'memory', 'reminder', 'price', 'date', 'calendar']), lifeKind: z.enum(LIFE_KINDS).optional(), fields: z.array(fieldSchema).max(40).optional(), relationship: z.enum(RELATIONSHIP_TYPES).optional(), personId: z.string().max(40).nullable().optional() });
  const multiBody = z.object({ selections: z.array(selectionSchema).min(1).max(6) });
  const multiOn = async (env: Env) => {
    if (!(await featureOn(env.DB, 'inbox_multi'))) throw notFound('다중 등록이 꺼져 있어요(마이그레이션 0010 필요).');
  };
  const userFields = (sel: z.infer<typeof selectionSchema>[]) => sel.map((x) => ({ ...x, fields: x.fields?.map((f) => ({ ...f, source: 'user' as const, confidence: 'verified' as const })) as ExtractedField[] | undefined }));
  app.get('/api/inbox/:id/links', async (c) => {
    await multiOn(c.env);
    return c.json({ ok: true, data: await listLinks(c.env, deps.now(), c.req.param('id')) });
  });
  app.post('/api/inbox/:id/multi/preview', async (c) => {
    await multiOn(c.env);
    const b = multiBody.parse(await c.req.json());
    return c.json({ ok: true, data: await guard(planMulti(c.env, deps.now(), c.req.param('id'), userFields(b.selections))) });
  });
  app.post('/api/inbox/:id/multi', async (c) => {
    await multiOn(c.env);
    const b = multiBody.parse(await c.req.json());
    const r = await guard(runMulti(c.env, deps, await settingsOf(c.env), c.req.param('id'), userFields(b.selections)));
    await audit(c.env.DB, deps.now(), 'inbox.multi', c.req.param('id'), r.items.map((x) => `${x.target}:${x.status}`).join(','));
    await pokeAgenda(c.env).catch(() => undefined);
    return c.json({ ok: true, data: r });
  });
  // 반품 처리: 이 원본에서 만든 알림만 정리, 보증·가격 감시는 물어본다
  app.get('/api/life/records/:id/return', async (c) => c.json({ ok: true, data: await guard(planReturn(c.env, c.req.param('id'))) }));
  app.post('/api/life/records/:id/return', async (c) => {
    const b = z.object({ keepWarranty: z.boolean(), keepPriceWatch: z.boolean() }).parse(await c.req.json());
    const r = await guard(applyReturn(c.env, deps.now(), c.req.param('id'), { warranty: b.keepWarranty, priceWatch: b.keepPriceWatch }));
    await audit(c.env.DB, deps.now(), 'life.return', c.req.param('id'), JSON.stringify(r));
    return c.json({ ok: true, data: r });
  });

  app.post('/api/inbox/:id/archive', async (c) => c.json({ ok: true, data: await guard(updateInbox(c.env, deps.now(), c.req.param('id'), { status: 'archived' })) }));
  app.delete('/api/inbox/:id', async (c) => {
    if (!(await deleteInbox(c.env.DB, c.req.param('id')))) throw notFound();
    await audit(c.env.DB, deps.now(), 'inbox.delete', c.req.param('id'));
    return c.json({ ok: true, data: { deleted: true } });
  });

  // ---------------- 생활 장부 ----------------
  app.get('/api/life/records', async (c) => {
    const kind = c.req.query('kind');
    return c.json({ ok: true, data: await listLife(c.env, { kind: (LIFE_KINDS as readonly string[]).includes(kind ?? '') ? (kind as (typeof LIFE_KINDS)[number]) : undefined, includeEnded: c.req.query('all') === '1' }) });
  });
  app.post('/api/life/records', async (c) => {
    const b = lifeInput.parse(await c.req.json());
    const rec = await guard(
      createLife(c.env, deps.now(), {
        kind: b.kind,
        payload: { name: b.name, vendor: b.vendor ?? null, amountMinor: b.amountMinor ?? null, currency: b.currency, cycle: b.cycle ?? null, dates: b.dates, url: b.url ?? null, phone: b.phone ?? null, reference: b.reference ?? null, notes: b.notes ?? null, evidence: [] },
        sourceType: 'user',
        alertOffsets: b.alertOffsets ?? null,
      }),
    );
    await pokeAgenda(c.env).catch(() => undefined);
    return c.json({ ok: true, data: rec });
  });
  app.patch('/api/life/records/:id', async (c) => c.json({ ok: true, data: await guard(updateLife(c.env, deps.now(), c.req.param('id'), lifePatch.parse(await c.req.json()))) }));
  app.delete('/api/life/records/:id', async (c) => {
    if (!(await deleteLife(c.env.DB, c.req.param('id')))) throw notFound();
    await audit(c.env.DB, deps.now(), 'life.delete', c.req.param('id'));
    return c.json({ ok: true, data: { deleted: true } });
  });
  app.get('/api/life/upcoming', async (c) => c.json({ ok: true, data: await upcoming(c.env, deps.now(), Math.min(Number(c.req.query('days') ?? 60) || 60, 400)) }));
  app.get('/api/life/overview', async (c) => c.json({ ok: true, data: await lifeOverview(c.env, deps.now()).catch(() => ({ inboxNew: 0, inboxNeedsConfirm: 0, today: [], soon: [], priceReached: 0 })) }));

  // ---------------- 사람 · 중요한 날짜 ----------------
  app.get('/api/people', async (c) => c.json({ ok: true, data: await listPeople(c.env, deps.now()) }));
  app.post('/api/people', async (c) => c.json({ ok: true, data: await guard(createPerson(c.env, deps.now(), personInput.parse(await c.req.json()))) }));
  app.patch('/api/people/:id', async (c) => c.json({ ok: true, data: await guard(updatePerson(c.env, deps.now(), c.req.param('id'), personInput.partial().parse(await c.req.json()))) }));
  app.delete('/api/people/:id', async (c) => {
    if (!(await deletePerson(c.env.DB, c.req.param('id')))) throw notFound();
    await audit(c.env.DB, deps.now(), 'person.delete', c.req.param('id'));
    return c.json({ ok: true, data: { deleted: true } });
  });
  app.get('/api/dates', async (c) => c.json({ ok: true, data: await listDates(c.env, deps.now()) }));
  app.post('/api/dates', async (c) => {
    const d = await guard(createDate(c.env, deps.now(), dateInput.parse(await c.req.json())));
    await pokeAgenda(c.env).catch(() => undefined);
    return c.json({ ok: true, data: d });
  });
  app.patch('/api/dates/:id', async (c) => c.json({ ok: true, data: await guard(updateDate(c.env, deps.now(), c.req.param('id'), datePatch.parse(await c.req.json()))) }));
  app.delete('/api/dates/:id', async (c) => {
    if (!(await deleteDate(c.env.DB, c.req.param('id')))) throw notFound();
    return c.json({ ok: true, data: { deleted: true } });
  });

  // ---------------- 가격 감시 ----------------
  app.get('/api/price-watch', async (c) => c.json({ ok: true, data: await listPrice(c.env, deps.now()) }));
  app.post('/api/price-watch', async (c) => {
    const b = priceInput.parse(await c.req.json());
    const pw = await guard(createPrice(c.env, deps.now(), { ...b, sourceType: 'user' }));
    await pokeAgenda(c.env).catch(() => undefined);
    return c.json({ ok: true, data: pw });
  });
  app.patch('/api/price-watch/:id', async (c) => c.json({ ok: true, data: await guard(updatePrice(c.env, deps.now(), c.req.param('id'), z.object({ targetMinor: z.number().int().min(0).nullable().optional(), status: z.enum(['active', 'paused']).optional(), checkHours: z.number().int().min(24).max(720).optional(), name: z.string().min(1).max(80).optional() }).parse(await c.req.json()))) }));
  app.delete('/api/price-watch/:id', async (c) => {
    if (!(await deletePrice(c.env.DB, c.req.param('id')))) throw notFound();
    if (await featureOn(c.env.DB, 'reports')) await purgeDeleted(c.env, deps.now());
    return c.json({ ok: true, data: { deleted: true } });
  });
  // 지금 한 번 확인(하루 한 번 넘게 누르면 막는다)
  app.post('/api/price-watch/:id/check', async (c) => {
    const r = await first<PriceRow>(c.env.DB, `SELECT * FROM price_watch_items WHERE id = ?`, c.req.param('id'));
    if (!r) throw notFound();
    if (r.last_try_at && deps.now().getTime() - new Date(r.last_try_at).getTime() < 20 * 3600_000) throw conflict('이 상품은 오늘 이미 확인했어요(하루 한 번 이하).');
    let name = r.domain;
    try {
      name = (JSON.parse(await decryptSecret({ current: c.env.RANG_ENCRYPTION_KEY, previous: c.env.RANG_ENCRYPTION_KEY_PREVIOUS }, r.payload_enc, 'rang-price')) as { name: string }).name;
    } catch {
      /* 이름을 못 읽어도 확인은 한다 */
    }
    const out = await checkPriceItem(c.env, deps, r, name);
    const row = (await first<PriceRow>(c.env.DB, `SELECT * FROM price_watch_items WHERE id = ?`, r.id))!;
    return c.json({ ok: true, data: { result: out.result, item: await priceDto(c.env, row, deps.now()) } });
  });
  app.post('/api/price-watch/:id/observe', async (c) => {
    const { priceMinor } = z.object({ priceMinor: z.number().int().min(1).max(1e12) }).parse(await c.req.json());
    if (!(await first(c.env.DB, `SELECT id FROM price_watch_items WHERE id = ?`, c.req.param('id')))) throw notFound();
    await observeManual(c.env, deps.now(), c.req.param('id'), priceMinor);
    return c.json({ ok: true, data: { saved: true } });
  });

  // ---------------- 설정 · 내보내기 · 삭제 · 메일 상태 ----------------
  app.get('/api/life/prefs', async (c) => c.json({ ok: true, data: await getLifePrefs(c.env) }));
  app.put('/api/life/prefs', async (c) => {
    const p = await putLifePrefs(c.env, deps.now(), prefsInput.parse(await c.req.json()));
    await pokeAgenda(c.env).catch(() => undefined);
    return c.json({ ok: true, data: p });
  });
  app.get('/api/life/export', async (c) => {
    await audit(c.env.DB, deps.now(), 'life.export', null);
    return c.json({ ok: true, data: await exportLife(c.env, deps.now()) });
  });
  app.post('/api/life/delete', async (c) => {
    const { scope, confirm } = z.object({ scope: z.enum(['all', 'email']), confirm: z.string() }).parse(await c.req.json());
    const want = scope === 'all' ? '생활 정보 전체 삭제' : '메일 데이터 삭제';
    if (confirm !== want) throw badRequest(`확인 문구 “${want}”를 정확히 입력해 주세요.`);
    const out = await deleteAllLife(c.env.DB, scope);
    if (scope === 'all' && (await featureOn(c.env.DB, 'reports'))) await onScopeDeleted(c.env, deps.now(), 'life');
    await audit(c.env.DB, deps.now(), `life.delete_${scope}`, null, JSON.stringify(out));
    return c.json({ ok: true, data: out });
  });
  app.get('/api/mail/status', (c) => {
    const data: MailStatusDto = { gmailAvailable: false, reason: 'Gmail 연결은 기본 꺼짐이에요. 메일 내용을 붙여 넣거나 .eml 파일로 가져오면 같은 방식으로 정리돼요.', manualImport: true };
    return c.json({ ok: true, data });
  });
}
