// 생활 정보 저장소(랭 4.0). 업체·이름·금액·메모·근거는 행 단위 AES-GCM 암호문(payload_enc)에만 둔다.
// 키는 기존 RANG_ENCRYPTION_KEY(+ _PREVIOUS)를 쓴다. 용도별 AAD: rang-inbox / rang-life / rang-person / rang-date / rang-price.
import { FRESH_POLICY, freshnessOf } from '../../../shared/freshness';
import { estimateCheckDays, priceUsedToday } from './price';
import {
  DEFAULT_LIFE_PREFS,
  FIELD_SOURCE_LABEL,
  type DateKind,
  type ExtractedField,
  type FieldSource,
  type ImportantDateDto,
  type InboxItemDto,
  type InboxKind,
  type InboxSourceType,
  type InboxStatus,
  type LifeKind,
  type LifePrefsDto,
  type LifeRecordDto,
  type PersonDto,
  type PriceWatchDto,
  type RecordState,
  type RelationshipType,
} from '../../../shared/life';
import type { Env } from '../env';
import { all, first, run, type Db } from '../lib/db';
import { getSetting, putSetting } from '../lib/kv';
import { newId } from '../lib/time';
import { decryptSecret, encryptSecret, sha256Hex } from '../security/crypto';
import { diffDays, nextAnnual, nextCycleDate, todayKst } from './dates';
import { safeForStorage } from './sensitive';

export class LifeError extends Error {
  constructor(
    public readonly code: 'not_found' | 'invalid' | 'conflict' | 'no_key',
    message: string,
  ) {
    super(message);
  }
}

const ring = (env: Env) => ({ current: env.RANG_ENCRYPTION_KEY, previous: env.RANG_ENCRYPTION_KEY_PREVIOUS });
async function seal(env: Env, data: unknown, aad: string): Promise<string> {
  if (!env.RANG_ENCRYPTION_KEY) throw new LifeError('no_key', '암호화 키(RANG_ENCRYPTION_KEY)가 없어 생활 정보를 저장할 수 없어요.');
  return encryptSecret(ring(env), JSON.stringify(data), aad);
}
async function open<T>(env: Env, payload: string, aad: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await decryptSecret(ring(env), payload, aad)) as T;
  } catch {
    return fallback;
  }
}

// ---------------- 설정 ----------------
export const LIFE_PREFS_KEY = 'life.prefs';
export async function getLifePrefs(env: Env): Promise<LifePrefsDto> {
  return { ...DEFAULT_LIFE_PREFS, ...(await getSetting<Partial<LifePrefsDto>>(env.DB, LIFE_PREFS_KEY, {})) };
}
export async function putLifePrefs(env: Env, now: Date, patch: Partial<LifePrefsDto>): Promise<LifePrefsDto> {
  const next = { ...(await getLifePrefs(env)), ...patch };
  await putSetting(env.DB, LIFE_PREFS_KEY, next, now);
  return next;
}

// ---------------- Inbox ----------------
export interface InboxPayload {
  title: string;
  summary: string;
  /** 민감 번호를 지운 원문(보관 기간이 지나면 지운다) */
  raw: string | null;
  fields: ExtractedField[];
  sensitiveFound: string[];
}
interface InboxRow {
  id: string;
  status: InboxStatus;
  source_type: InboxSourceType;
  source_reference: string | null;
  kind: InboxKind;
  dedupe_key: string | null;
  payload_enc: string;
  raw_expires_at: string | null;
  linked_type: string | null;
  linked_id: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

async function inboxDto(env: Env, r: InboxRow, duplicateOf: string | null = null): Promise<InboxItemDto> {
  const p = await open<InboxPayload>(env, r.payload_enc, 'rang-inbox', { title: '읽을 수 없는 항목', summary: '', raw: null, fields: [], sensitiveFound: [] });
  return {
    id: r.id,
    status: r.status,
    sourceType: r.source_type,
    sourceReference: r.source_reference,
    kind: r.kind,
    title: p.title,
    summary: p.summary,
    fields: p.fields,
    sensitiveFound: p.sensitiveFound,
    hasRaw: !!p.raw,
    linkedType: r.linked_type,
    linkedId: r.linked_id,
    error: r.error,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    duplicateOf,
  };
}

export async function dedupeKeyOf(parts: { url?: string | null; fileHash?: string | null; text?: string | null }): Promise<string | null> {
  if (parts.fileHash) return `file:${parts.fileHash}`;
  if (parts.url) return `url:${await sha256Hex(parts.url)}`;
  const t = (parts.text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (t.length < 8) return null;
  return `text:${await sha256Hex(t.slice(0, 2000))}`;
}

export async function findDuplicate(db: Db, key: string | null): Promise<string | null> {
  if (!key) return null;
  return (await first<{ id: string }>(db, `SELECT id FROM inbox_items WHERE dedupe_key = ? AND status != 'failed' ORDER BY created_at DESC LIMIT 1`, key))?.id ?? null;
}

export async function createInbox(
  env: Env,
  now: Date,
  input: { status: InboxStatus; sourceType: InboxSourceType; sourceReference: string | null; kind: InboxKind; dedupeKey: string | null; payload: InboxPayload; error?: string | null },
): Promise<InboxItemDto> {
  const prefs = await getLifePrefs(env);
  const id = newId('inb');
  const at = now.toISOString();
  const payload: InboxPayload = { ...input.payload, title: safeForStorage(input.payload.title, 120) ?? '', summary: safeForStorage(input.payload.summary, 300) ?? '', raw: input.payload.raw ? safeForStorage(input.payload.raw, 20_000) : null };
  await run(
    env.DB,
    `INSERT INTO inbox_items (id, status, source_type, source_reference, kind, dedupe_key, payload_enc, raw_expires_at, error, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    input.status,
    input.sourceType,
    input.sourceReference,
    input.kind,
    input.dedupeKey,
    await seal(env, payload, 'rang-inbox'),
    payload.raw ? new Date(now.getTime() + prefs.rawRetentionDays * 86400_000).toISOString() : null,
    input.error ?? null,
    at,
    at,
  );
  return (await getInbox(env, id))!;
}

export async function getInbox(env: Env, id: string): Promise<InboxItemDto | null> {
  const r = await first<InboxRow>(env.DB, `SELECT * FROM inbox_items WHERE id = ?`, id);
  return r ? inboxDto(env, r) : null;
}
export async function getInboxPayload(env: Env, id: string): Promise<{ row: InboxRow; payload: InboxPayload } | null> {
  const r = await first<InboxRow>(env.DB, `SELECT * FROM inbox_items WHERE id = ?`, id);
  if (!r) return null;
  return { row: r, payload: await open<InboxPayload>(env, r.payload_enc, 'rang-inbox', { title: '', summary: '', raw: null, fields: [], sensitiveFound: [] }) };
}

export async function listInbox(env: Env, opts: { statuses?: InboxStatus[]; limit?: number } = {}): Promise<InboxItemDto[]> {
  const st = opts.statuses?.length ? opts.statuses : null;
  const rows = await all<InboxRow>(env.DB, `SELECT * FROM inbox_items ${st ? `WHERE status IN (${st.map(() => '?').join(',')})` : ''} ORDER BY created_at DESC LIMIT ?`, ...(st ?? []), opts.limit ?? 100);
  const out: InboxItemDto[] = [];
  for (const r of rows) out.push(await inboxDto(env, r));
  return out;
}

export async function updateInbox(env: Env, now: Date, id: string, patch: { kind?: InboxKind; status?: InboxStatus; fields?: ExtractedField[]; title?: string; linked?: { type: string; id: string } | null; error?: string | null }): Promise<InboxItemDto> {
  const cur = await getInboxPayload(env, id);
  if (!cur) throw new LifeError('not_found', 'Inbox 항목을 찾지 못했어요.');
  const payload: InboxPayload = {
    ...cur.payload,
    ...(patch.title !== undefined ? { title: safeForStorage(patch.title, 120) ?? '' } : {}),
    ...(patch.fields ? { fields: patch.fields.map((f) => ({ ...f, value: typeof f.value === 'string' ? safeForStorage(f.value, 300) : f.value, evidence: safeForStorage(f.evidence, 200) })) } : {}),
  };
  await run(
    env.DB,
    `UPDATE inbox_items SET kind = ?, status = ?, payload_enc = ?, linked_type = ?, linked_id = ?, error = ?, updated_at = ? WHERE id = ?`,
    patch.kind ?? cur.row.kind,
    patch.status ?? cur.row.status,
    await seal(env, payload, 'rang-inbox'),
    patch.linked === undefined ? cur.row.linked_type : (patch.linked?.type ?? null),
    patch.linked === undefined ? cur.row.linked_id : (patch.linked?.id ?? null),
    patch.error === undefined ? cur.row.error : patch.error,
    now.toISOString(),
    id,
  );
  return (await getInbox(env, id))!;
}

export async function deleteInbox(db: Db, id: string): Promise<boolean> {
  return (await run(db, `DELETE FROM inbox_items WHERE id = ?`, id)).meta.changes > 0;
}

/** 보관 기간: 원문 텍스트는 raw_expires_at 뒤 지우고, archived·failed 는 30일 뒤 삭제(D-45) */
export async function pruneInbox(env: Env, now: Date): Promise<{ rawCleared: number; deleted: number }> {
  const at = now.toISOString();
  const rows = await all<InboxRow>(env.DB, `SELECT * FROM inbox_items WHERE raw_expires_at IS NOT NULL AND raw_expires_at < ? LIMIT 100`, at);
  for (const r of rows) {
    const p = await open<InboxPayload | null>(env, r.payload_enc, 'rang-inbox', null);
    if (p) await run(env.DB, `UPDATE inbox_items SET payload_enc = ?, raw_expires_at = NULL WHERE id = ?`, await seal(env, { ...p, raw: null }, 'rang-inbox'), r.id);
    else await run(env.DB, `UPDATE inbox_items SET raw_expires_at = NULL WHERE id = ?`, r.id);
  }
  const del = await run(env.DB, `DELETE FROM inbox_items WHERE status IN ('archived','failed') AND updated_at < ?`, new Date(now.getTime() - 30 * 86400_000).toISOString());
  return { rawCleared: rows.length, deleted: del.meta.changes };
}

// ---------------- 생활 장부 ----------------
export interface LifePayload {
  name: string;
  vendor: string | null;
  amountMinor: number | null;
  currency: string;
  cycle: LifeRecordDto['cycle'];
  dates: Record<string, string>;
  url: string | null;
  phone: string | null;
  reference: string | null;
  notes: string | null;
  /** 환불·반품·취소·중복(없으면 정상) */
  recordState?: RecordState;
  evidence: { key: string; text: string; source: FieldSource }[];
}
interface LifeRow {
  id: string;
  life_kind: LifeKind;
  status: LifeRecordDto['status'];
  next_due_date: string | null;
  next_due_label: string | null;
  alert_offsets: string | null;
  source_type: string;
  source_reference: string | null;
  fixedcost_ref: string | null;
  inbox_id: string | null;
  payload_enc: string;
  created_at: string;
  updated_at: string;
}

/** 종류별로 "다음 중요 날짜"를 고른다(오늘 이후 가장 이른 것). 결제 주기는 앞으로 민다 */
export function nextDueOf(kind: LifeKind, p: Pick<LifePayload, 'dates' | 'cycle'>, today: string): { date: string; label: string } | null {
  const cands: { date: string; label: string }[] = [];
  const d = p.dates;
  const add = (date: string | null | undefined, label: string) => {
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date) && diffDays(today, date) >= 0) cands.push({ date, label });
  };
  if (kind === 'subscription') {
    add(d.trialEndDate, 'trial_end');
    add(d.nextPaymentDate ? nextCycleDate(d.nextPaymentDate, p.cycle ?? 'monthly', today) : null, 'payment');
    // 구독의 “갱신일”은 결제일이다. 연 단위면 갱신(30·7일 전), 아니면 결제(1일 전)로 알린다
    if (!d.nextPaymentDate) add(d.renewalDate ? nextCycleDate(d.renewalDate, p.cycle ?? 'once', today) : null, p.cycle === 'yearly' ? 'renewal' : 'payment');
  } else if (kind === 'insurance' || kind === 'contract') {
    add(d.renewalDate, 'renewal');
    add(d.endDate, 'contract_end');
    add(d.nextPaymentDate ? nextCycleDate(d.nextPaymentDate, p.cycle, today) : null, 'payment');
  } else if (kind === 'purchase') {
    add(d.returnDeadline, 'return_deadline');
    add(d.warrantyEndDate, 'warranty_end');
  } else if (kind === 'delivery') {
    add(d.deliveryDate, 'delivery');
    add(d.returnDeadline, 'return_deadline');
  } else if (kind === 'vehicle') {
    add(d.inspectionDate, 'inspection');
    add(d.renewalDate, 'renewal');
  } else if (kind === 'document') {
    add(d.expiryDate, 'expiry');
    add(d.renewalDate, 'renewal');
  }
  cands.sort((a, b) => a.date.localeCompare(b.date));
  return cands[0] ?? null;
}

async function lifeDto(env: Env, r: LifeRow): Promise<LifeRecordDto> {
  const p = await open<LifePayload>(env, r.payload_enc, 'rang-life', { name: '읽을 수 없는 항목', vendor: null, amountMinor: null, currency: 'KRW', cycle: null, dates: {}, url: null, phone: null, reference: null, notes: null, evidence: [] });
  return {
    id: r.id,
    kind: r.life_kind,
    status: r.status,
    name: p.name,
    vendor: p.vendor,
    amountMinor: p.amountMinor,
    currency: p.currency,
    recordState: p.recordState ?? 'normal',
    cycle: p.cycle,
    dates: p.dates,
    url: p.url,
    phone: p.phone,
    reference: p.reference,
    notes: p.notes,
    nextDueDate: r.next_due_date,
    nextDueLabel: r.next_due_label,
    alertOffsets: r.alert_offsets ? (JSON.parse(r.alert_offsets) as number[]) : null,
    fixedcostRef: r.fixedcost_ref,
    sourceType: r.source_type,
    sourceLabel: FIELD_SOURCE_LABEL[r.source_type as FieldSource] ?? r.source_type,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function cleanPayload(p: LifePayload): LifePayload {
  return {
    ...p,
    name: safeForStorage(p.name, 80) ?? '이름 없음',
    vendor: safeForStorage(p.vendor, 60),
    url: p.url && /^https?:\/\//.test(p.url) ? p.url.slice(0, 500) : null,
    phone: p.phone && !/^01[016789]/.test(p.phone) ? p.phone.slice(0, 20) : null,
    reference: safeForStorage(p.reference, 20),
    notes: safeForStorage(p.notes, 500),
    evidence: p.evidence.slice(0, 12).map((e) => ({ ...e, text: safeForStorage(e.text, 200) ?? '' })),
  };
}

export async function createLife(env: Env, now: Date, input: { kind: LifeKind; payload: LifePayload; sourceType: string; sourceReference?: string | null; inboxId?: string | null; alertOffsets?: number[] | null; fixedcostRef?: string | null }): Promise<LifeRecordDto> {
  const id = newId('life');
  const at = now.toISOString();
  const p = cleanPayload(input.payload);
  const due = nextDueOf(input.kind, p, todayKst(now));
  await run(
    env.DB,
    `INSERT INTO life_records (id, life_kind, status, next_due_date, next_due_label, alert_offsets, source_type, source_reference, fixedcost_ref, inbox_id, payload_enc, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    input.kind,
    'active',
    due?.date ?? null,
    due?.label ?? null,
    input.alertOffsets ? JSON.stringify(input.alertOffsets) : null,
    input.sourceType,
    input.sourceReference ?? null,
    input.fixedcostRef ?? null,
    input.inboxId ?? null,
    await seal(env, p, 'rang-life'),
    at,
    at,
  );
  return (await getLife(env, id))!;
}

export async function getLife(env: Env, id: string): Promise<LifeRecordDto | null> {
  const r = await first<LifeRow>(env.DB, `SELECT * FROM life_records WHERE id = ?`, id);
  return r ? lifeDto(env, r) : null;
}

export async function listLife(env: Env, opts: { kind?: LifeKind; includeEnded?: boolean } = {}): Promise<LifeRecordDto[]> {
  const where = [opts.kind ? 'life_kind = ?' : '1=1', opts.includeEnded ? '1=1' : "status = 'active'"].join(' AND ');
  const rows = await all<LifeRow>(env.DB, `SELECT * FROM life_records WHERE ${where} ORDER BY next_due_date IS NULL, next_due_date, created_at DESC LIMIT 500`, ...(opts.kind ? [opts.kind] : []));
  const out: LifeRecordDto[] = [];
  for (const r of rows) out.push(await lifeDto(env, r));
  return out;
}

export async function updateLife(env: Env, now: Date, id: string, patch: Partial<LifePayload> & { status?: LifeRecordDto['status']; alertOffsets?: number[] | null; fixedcostRef?: string | null }): Promise<LifeRecordDto> {
  const r = await first<LifeRow>(env.DB, `SELECT * FROM life_records WHERE id = ?`, id);
  if (!r) throw new LifeError('not_found', '생활 장부 항목을 찾지 못했어요.');
  const cur = await open<LifePayload | null>(env, r.payload_enc, 'rang-life', null);
  if (!cur) throw new LifeError('no_key', '이 항목을 복호화하지 못했어요(암호화 키 확인).');
  const { status, alertOffsets, fixedcostRef, ...rest } = patch;
  const p = cleanPayload({ ...cur, ...rest, dates: rest.dates ?? cur.dates });
  const due = nextDueOf(r.life_kind, p, todayKst(now));
  await run(
    env.DB,
    `UPDATE life_records SET status = ?, next_due_date = ?, next_due_label = ?, alert_offsets = ?, fixedcost_ref = ?, payload_enc = ?, updated_at = ? WHERE id = ?`,
    status ?? r.status,
    due?.date ?? null,
    due?.label ?? null,
    alertOffsets === undefined ? r.alert_offsets : alertOffsets ? JSON.stringify(alertOffsets) : null,
    fixedcostRef === undefined ? r.fixedcost_ref : fixedcostRef,
    await seal(env, p, 'rang-life'),
    now.toISOString(),
    id,
  );
  return (await getLife(env, id))!;
}

export async function deleteLife(db: Db, id: string): Promise<boolean> {
  return (await run(db, `DELETE FROM life_records WHERE id = ?`, id)).meta.changes > 0;
}

/** 지난 날짜를 앞으로 민다(결제 주기 등). 매일 점검 때 부른다 */
export async function refreshDueDates(env: Env, now: Date): Promise<number> {
  const today = todayKst(now);
  const rows = await all<LifeRow>(env.DB, `SELECT * FROM life_records WHERE status = 'active' AND (next_due_date IS NULL OR next_due_date < ?) LIMIT 200`, today);
  let n = 0;
  for (const r of rows) {
    const p = await open<LifePayload | null>(env, r.payload_enc, 'rang-life', null);
    if (!p) continue;
    const due = nextDueOf(r.life_kind, p, today);
    if ((due?.date ?? null) !== r.next_due_date) {
      await run(env.DB, `UPDATE life_records SET next_due_date = ?, next_due_label = ? WHERE id = ?`, due?.date ?? null, due?.label ?? null, r.id);
      n++;
    }
  }
  return n;
}

// ---------------- 사람 · 중요한 날짜 ----------------
interface PersonRow {
  id: string;
  relationship_type: RelationshipType;
  payload_enc: string;
  created_at: string;
  updated_at: string;
}
interface DateRow {
  id: string;
  person_id: string | null;
  kind: DateKind;
  calendar_type: 'solar' | 'lunar';
  month: number;
  day: number;
  year: number | null;
  repeat_yearly: number;
  solar_override: string | null;
  alert_offsets: string | null;
  payload_enc: string;
}

/** 다음 날짜: 양력 반복은 nextAnnual, 한 번뿐이면 그 날짜, 음력은 사용자가 알려 준 올해 양력 날짜만 쓴다 */
export function nextDateOf(d: Pick<DateRow, 'calendar_type' | 'month' | 'day' | 'year' | 'repeat_yearly' | 'solar_override'>, today: string): string | null {
  if (d.calendar_type === 'lunar') return d.solar_override && diffDays(today, d.solar_override) >= 0 ? d.solar_override : null;
  if (!d.repeat_yearly && d.year) {
    const one = `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
    return diffDays(today, one) >= 0 ? one : null;
  }
  return nextAnnual(d.month, d.day, today);
}

async function dateDto(env: Env, r: DateRow, today: string): Promise<ImportantDateDto> {
  const p = await open<{ label: string }>(env, r.payload_enc, 'rang-date', { label: '' });
  const next = nextDateOf(r, today);
  return {
    id: r.id,
    personId: r.person_id,
    kind: r.kind,
    calendarType: r.calendar_type,
    month: r.month,
    day: r.day,
    year: r.year,
    repeatYearly: !!r.repeat_yearly,
    solarOverride: r.solar_override,
    label: p.label,
    nextDate: next,
    daysLeft: next ? diffDays(today, next) : null,
    alertOffsets: r.alert_offsets ? (JSON.parse(r.alert_offsets) as number[]) : null,
  };
}

export async function listPeople(env: Env, now: Date): Promise<PersonDto[]> {
  const today = todayKst(now);
  const people = await all<PersonRow>(env.DB, `SELECT * FROM people ORDER BY created_at`);
  const dates = await all<DateRow>(env.DB, `SELECT * FROM important_dates ORDER BY month, day`);
  const out: PersonDto[] = [];
  for (const r of people) {
    const p = await open<{ displayName: string; notes: string | null }>(env, r.payload_enc, 'rang-person', { displayName: '읽을 수 없음', notes: null });
    const ds: ImportantDateDto[] = [];
    for (const d of dates.filter((x) => x.person_id === r.id)) ds.push(await dateDto(env, d, today));
    out.push({ id: r.id, displayName: p.displayName, relationship: r.relationship_type, notes: p.notes, dates: ds, createdAt: r.created_at, updatedAt: r.updated_at });
  }
  return out;
}

export async function listDates(env: Env, now: Date): Promise<(ImportantDateDto & { personName: string | null })[]> {
  const today = todayKst(now);
  const people = new Map((await listPeople(env, now)).map((p) => [p.id, p.displayName]));
  const rows = await all<DateRow>(env.DB, `SELECT * FROM important_dates`);
  const out: (ImportantDateDto & { personName: string | null })[] = [];
  for (const r of rows) out.push({ ...(await dateDto(env, r, today)), personName: r.person_id ? (people.get(r.person_id) ?? null) : null });
  return out.sort((a, b) => (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999));
}

/** 같은 이름(공백·호칭 무시)의 사람이 있으면 그 id */
export async function findPersonByName(env: Env, now: Date, name: string): Promise<PersonDto | null> {
  const norm = (s: string) => s.replace(/\s+/g, '').replace(/(님|씨|이)$/, '').toLowerCase();
  return (await listPeople(env, now)).find((p) => norm(p.displayName) === norm(name)) ?? null;
}

export async function createPerson(env: Env, now: Date, input: { displayName: string; relationship: RelationshipType; notes?: string | null; allowDuplicate?: boolean }): Promise<PersonDto> {
  const name = safeForStorage(input.displayName.trim(), 40) ?? '';
  if (!name) throw new LifeError('invalid', '이름(별칭)이 필요해요.');
  if (!input.allowDuplicate) {
    const dup = await findPersonByName(env, now, name);
    if (dup) throw new LifeError('conflict', `이미 “${dup.displayName}”이(가) 있어요. 같은 사람이면 그 사람에 날짜를 더해 주세요.`);
  }
  const id = newId('per');
  const at = now.toISOString();
  await run(env.DB, `INSERT INTO people (id, relationship_type, payload_enc, created_at, updated_at) VALUES (?,?,?,?,?)`, id, input.relationship, await seal(env, { displayName: name, notes: safeForStorage(input.notes, 300) }, 'rang-person'), at, at);
  return (await listPeople(env, now)).find((p) => p.id === id)!;
}

export async function updatePerson(env: Env, now: Date, id: string, patch: { displayName?: string; relationship?: RelationshipType; notes?: string | null }): Promise<PersonDto> {
  const r = await first<PersonRow>(env.DB, `SELECT * FROM people WHERE id = ?`, id);
  if (!r) throw new LifeError('not_found', '사람을 찾지 못했어요.');
  const cur = await open<{ displayName: string; notes: string | null }>(env, r.payload_enc, 'rang-person', { displayName: '', notes: null });
  const next = { displayName: safeForStorage(patch.displayName ?? cur.displayName, 40) ?? cur.displayName, notes: patch.notes === undefined ? cur.notes : safeForStorage(patch.notes, 300) };
  await run(env.DB, `UPDATE people SET relationship_type = ?, payload_enc = ?, updated_at = ? WHERE id = ?`, patch.relationship ?? r.relationship_type, await seal(env, next, 'rang-person'), now.toISOString(), id);
  return (await listPeople(env, now)).find((p) => p.id === id)!;
}

/** 사람을 지우면 연결된 날짜도 같이 지운다(ON DELETE CASCADE + 명시 삭제: D1 의 외래 키 설정과 무관하게) */
export async function deletePerson(db: Db, id: string): Promise<boolean> {
  await run(db, `DELETE FROM important_dates WHERE person_id = ?`, id);
  return (await run(db, `DELETE FROM people WHERE id = ?`, id)).meta.changes > 0;
}

export async function createDate(
  env: Env,
  now: Date,
  input: { personId: string | null; kind: DateKind; calendarType: 'solar' | 'lunar'; month: number; day: number; year?: number | null; repeatYearly: boolean; solarOverride?: string | null; label: string; alertOffsets?: number[] | null },
): Promise<ImportantDateDto> {
  if (input.personId && !(await first(env.DB, `SELECT id FROM people WHERE id = ?`, input.personId))) throw new LifeError('not_found', '사람을 찾지 못했어요.');
  const dupe = await first<{ id: string }>(env.DB, `SELECT id FROM important_dates WHERE COALESCE(person_id,'') = ? AND kind = ? AND month = ? AND day = ?`, input.personId ?? '', input.kind, input.month, input.day);
  if (dupe) throw new LifeError('conflict', '같은 날짜가 이미 있어요.');
  const id = newId('dt');
  const at = now.toISOString();
  await run(
    env.DB,
    `INSERT INTO important_dates (id, person_id, kind, calendar_type, month, day, year, repeat_yearly, solar_override, alert_offsets, payload_enc, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    input.personId,
    input.kind,
    input.calendarType,
    input.month,
    input.day,
    input.year ?? null,
    input.repeatYearly ? 1 : 0,
    input.solarOverride ?? null,
    input.alertOffsets ? JSON.stringify(input.alertOffsets) : null,
    await seal(env, { label: safeForStorage(input.label, 80) ?? '' }, 'rang-date'),
    at,
    at,
  );
  const r = (await first<DateRow>(env.DB, `SELECT * FROM important_dates WHERE id = ?`, id))!;
  return dateDto(env, r, todayKst(now));
}

export async function updateDate(env: Env, now: Date, id: string, patch: { solarOverride?: string | null; alertOffsets?: number[] | null; label?: string; month?: number; day?: number; repeatYearly?: boolean }): Promise<ImportantDateDto> {
  const r = await first<DateRow>(env.DB, `SELECT * FROM important_dates WHERE id = ?`, id);
  if (!r) throw new LifeError('not_found', '날짜를 찾지 못했어요.');
  const cur = await open<{ label: string }>(env, r.payload_enc, 'rang-date', { label: '' });
  await run(
    env.DB,
    `UPDATE important_dates SET month = ?, day = ?, repeat_yearly = ?, solar_override = ?, alert_offsets = ?, payload_enc = ?, updated_at = ? WHERE id = ?`,
    patch.month ?? r.month,
    patch.day ?? r.day,
    patch.repeatYearly === undefined ? r.repeat_yearly : patch.repeatYearly ? 1 : 0,
    patch.solarOverride === undefined ? r.solar_override : patch.solarOverride,
    patch.alertOffsets === undefined ? r.alert_offsets : patch.alertOffsets ? JSON.stringify(patch.alertOffsets) : null,
    await seal(env, { label: patch.label !== undefined ? (safeForStorage(patch.label, 80) ?? '') : cur.label }, 'rang-date'),
    now.toISOString(),
    id,
  );
  return dateDto(env, (await first<DateRow>(env.DB, `SELECT * FROM important_dates WHERE id = ?`, id))!, todayKst(now));
}

export async function deleteDate(db: Db, id: string): Promise<boolean> {
  return (await run(db, `DELETE FROM important_dates WHERE id = ?`, id)).meta.changes > 0;
}

// ---------------- 가격 감시 ----------------
export interface PriceRow {
  id: string;
  status: 'active' | 'paused';
  url: string;
  domain: string;
  check_hours: number;
  currency: string;
  target_minor: number | null;
  last_price_minor: number | null;
  last_ship_minor: number | null;
  last_in_stock: number | null;
  last_ok_at: string | null;
  last_try_at: string | null;
  last_result: string | null;
  fail_count: number;
  etag: string | null;
  last_modified: string | null;
  next_check_at: string | null;
  source_type: string;
  source_reference: string | null;
  payload_enc: string;
  created_at: string;
  updated_at: string;
}
export const PRICE_STALE_MS = 7 * 86400_000;

export async function priceDto(env: Env, r: PriceRow, now: Date, est?: Map<string, string>): Promise<PriceWatchDto> {
  const p = await open<{ name: string }>(env, r.payload_enc, 'rang-price', { name: r.domain });
  const hist = await all<{ observed_at: string; price_minor: number; method: string }>(env.DB, `SELECT observed_at, price_minor, method FROM price_observations WHERE item_id = ? ORDER BY observed_at DESC LIMIT 10`, r.id);
  const fresh = freshnessOf(r.domain, r.last_ok_at, now, FRESH_POLICY.price!, { fetchedAt: r.last_try_at, error: r.last_result && !['ok', 'not_modified', 'manual'].includes(r.last_result) ? r.last_result : null });
  return {
    id: r.id,
    status: r.status,
    name: p.name,
    url: r.url,
    domain: r.domain,
    currency: r.currency,
    targetMinor: r.target_minor,
    lastPriceMinor: r.last_price_minor,
    lastShipMinor: r.last_ship_minor,
    lastInStock: r.last_in_stock == null ? null : !!r.last_in_stock,
    lastOkAt: r.last_ok_at,
    lastTryAt: r.last_try_at,
    lastResult: r.last_result,
    stale: !r.last_ok_at || now.getTime() - new Date(r.last_ok_at).getTime() > PRICE_STALE_MS,
    // 랭 4.1: 오래된 가격으로 "지금 도달"이라고 하지 않는다(최신일 때만)
    targetReached: r.target_minor != null && r.last_price_minor != null && r.last_price_minor <= r.target_minor && fresh.state === 'fresh',
    lastBelowTarget: r.target_minor != null && r.last_price_minor != null && r.last_price_minor <= r.target_minor,
    checkHours: r.check_hours,
    nextCheckAt: r.next_check_at,
    estimatedCheckDay: r.status === 'active' ? (est?.get(r.id) ?? null) : null,
    freshness: fresh,
    // 총액은 배송비를 알 때만(모르면 확정하지 않음)
    totalMinor: r.last_price_minor != null && r.last_ship_minor != null ? r.last_price_minor + r.last_ship_minor : null,
    history: hist.map((h) => ({ at: h.observed_at, priceMinor: h.price_minor, method: h.method })),
  };
}

export async function listPrice(env: Env, now: Date): Promise<PriceWatchDto[]> {
  const rows = await all<PriceRow>(env.DB, `SELECT * FROM price_watch_items ORDER BY created_at DESC`);
  const prefs = await getLifePrefs(env);
  const est = estimateCheckDays(rows.filter((r) => r.status === 'active'), prefs.priceDailyFetches, await priceUsedToday(env, now), now);
  const out: PriceWatchDto[] = [];
  for (const r of rows) out.push(await priceDto(env, r, now, est));
  return out;
}

export async function createPrice(env: Env, now: Date, input: { url: string; name: string; targetMinor: number | null; currency?: string; checkHours?: number; sourceType: string; sourceReference?: string | null }): Promise<PriceWatchDto> {
  const prefs = await getLifePrefs(env);
  const count = (await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM price_watch_items`))?.n ?? 0;
  if (count >= prefs.priceMaxItems) throw new LifeError('invalid', `가격 감시는 ${prefs.priceMaxItems}개까지예요(설정에서 바꿀 수 있어요).`);
  let u: URL;
  try {
    u = new URL(input.url);
  } catch {
    throw new LifeError('invalid', '올바른 상품 주소가 아니에요.');
  }
  if (!/^https?:$/.test(u.protocol)) throw new LifeError('invalid', 'http·https 주소만 감시할 수 있어요.');
  const dup = await first<{ id: string }>(env.DB, `SELECT id FROM price_watch_items WHERE url = ?`, u.toString());
  if (dup) throw new LifeError('conflict', '이미 감시 중인 상품이에요.');
  const id = newId('pw');
  const at = now.toISOString();
  await run(
    env.DB,
    `INSERT INTO price_watch_items (id, status, url, domain, check_hours, currency, target_minor, next_check_at, source_type, source_reference, payload_enc, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    'active',
    u.toString(),
    u.hostname.replace(/^www\./, ''),
    Math.max(24, input.checkHours ?? 24),
    input.currency ?? 'KRW',
    input.targetMinor,
    at,
    input.sourceType,
    input.sourceReference ?? null,
    await seal(env, { name: safeForStorage(input.name, 80) ?? u.hostname }, 'rang-price'),
    at,
    at,
  );
  return priceDto(env, (await first<PriceRow>(env.DB, `SELECT * FROM price_watch_items WHERE id = ?`, id))!, now);
}

export async function updatePrice(env: Env, now: Date, id: string, patch: { targetMinor?: number | null; status?: 'active' | 'paused'; checkHours?: number; name?: string }): Promise<PriceWatchDto> {
  const r = await first<PriceRow>(env.DB, `SELECT * FROM price_watch_items WHERE id = ?`, id);
  if (!r) throw new LifeError('not_found', '가격 감시 항목을 찾지 못했어요.');
  const name = patch.name !== undefined ? await seal(env, { name: safeForStorage(patch.name, 80) ?? r.domain }, 'rang-price') : r.payload_enc;
  await run(
    env.DB,
    `UPDATE price_watch_items SET target_minor = ?, status = ?, check_hours = ?, payload_enc = ?, fail_count = CASE WHEN ? = 'active' THEN 0 ELSE fail_count END, updated_at = ? WHERE id = ?`,
    patch.targetMinor === undefined ? r.target_minor : patch.targetMinor,
    patch.status ?? r.status,
    Math.max(24, patch.checkHours ?? r.check_hours),
    name,
    patch.status ?? '',
    now.toISOString(),
    id,
  );
  return priceDto(env, (await first<PriceRow>(env.DB, `SELECT * FROM price_watch_items WHERE id = ?`, id))!, now);
}

export async function deletePrice(db: Db, id: string): Promise<boolean> {
  await run(db, `DELETE FROM price_observations WHERE item_id = ?`, id);
  return (await run(db, `DELETE FROM price_watch_items WHERE id = ?`, id)).meta.changes > 0;
}

// ---------------- 알림 지문 ----------------
/** 새 지문이면 true(이미 보냈거나 기록했으면 false) */
export async function claimAlert(db: Db, now: Date, a: { fingerprint: string; kind: string; refId: string | null; dueDate: string | null }): Promise<boolean> {
  const r = await run(db, `INSERT INTO life_alerts (fingerprint, kind, ref_id, due_date, created_at) VALUES (?,?,?,?,?) ON CONFLICT(fingerprint) DO NOTHING`, a.fingerprint.slice(0, 200), a.kind, a.refId, a.dueDate, now.toISOString());
  return r.meta.changes > 0;
}
export async function markAlertsSent(db: Db, now: Date, fps: string[]): Promise<void> {
  for (const f of fps) await run(db, `UPDATE life_alerts SET sent_at = ? WHERE fingerprint = ?`, now.toISOString(), f);
}
export async function pruneAlerts(db: Db, now: Date): Promise<void> {
  await run(db, `DELETE FROM life_alerts WHERE created_at < ?`, new Date(now.getTime() - 400 * 86400_000).toISOString());
  await run(db, `DELETE FROM price_observations WHERE observed_at < ?`, new Date(now.getTime() - 90 * 86400_000).toISOString());
  await run(db, `DELETE FROM settings WHERE key LIKE 'price.fetches.%' AND updated_at < ?`, new Date(now.getTime() - 3 * 86400_000).toISOString());
}

// ---------------- 내보내기 · 전체 삭제 ----------------
export async function exportLife(env: Env, now: Date) {
  return {
    exportedAt: now.toISOString(),
    note: '랭 생활 정보 내보내기. 민감 번호는 처음부터 저장하지 않았습니다.',
    inbox: await listInbox(env, { limit: 1000 }),
    lifeRecords: await listLife(env, { includeEnded: true }),
    people: await listPeople(env, now),
    dates: await listDates(env, now),
    priceWatch: await listPrice(env, now),
    prefs: await getLifePrefs(env),
  };
}

export async function deleteAllLife(db: Db, scope: 'all' | 'email'): Promise<Record<string, number>> {
  if (scope === 'email') {
    const linked = await all<{ linked_type: string | null; linked_id: string | null }>(db, `SELECT linked_type, linked_id FROM inbox_items WHERE source_type = 'email'`);
    let life = 0;
    for (const l of linked) if (l.linked_type === 'life' && l.linked_id) life += (await run(db, `DELETE FROM life_records WHERE id = ? AND source_type = 'email'`, l.linked_id)).meta.changes;
    const inbox = (await run(db, `DELETE FROM inbox_items WHERE source_type = 'email'`)).meta.changes;
    life += (await run(db, `DELETE FROM life_records WHERE source_type = 'email'`)).meta.changes;
    return { inbox, life };
  }
  const out: Record<string, number> = {};
  for (const t of ['price_observations', 'price_watch_items', 'important_dates', 'people', 'life_records', 'inbox_items', 'life_alerts']) out[t] = (await run(db, `DELETE FROM ${t}`)).meta.changes;
  return out;
}
