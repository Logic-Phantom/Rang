// 결정과 약속(D-67). 사용자가 확인한 것만 저장하고, 바뀌기 전 값을 남긴다.
// - 제목·내용은 모두 암호화한다. MCP·외부 AI·보고서로 내보내지 않는다.
// - 기한·확인일이 되면 인박스 카드만 만든다. 기록의 상태는 사용자가 누를 때만 바뀐다.
import {
  COMMITMENT_STATUS_LABEL,
  DECISION_STATUS_LABEL,
  type RecordDraft,
  type RecordFields,
  type RecordHistoryView,
  type RecordKind,
  type RecordStatus,
  type RecordView,
  type ReviewBucket,
} from '../../../shared/ops';
import { kindPref, logTransition, raiseAlert } from '../alerts/store';
import type { Env } from '../env';
import { all, first, run, stmt } from '../lib/db';
import { fromKst, newId } from '../lib/time';
import { addDays, diffDays, findDates, isValidDate, todayKst } from '../life/dates';
import { scrubSensitive } from '../life/sensitive';
import { classifyText, CONTACT } from '../privacy/policy';
import { decryptSecret, encryptSecret } from '../security/crypto';

export class RecordError extends Error {
  constructor(
    public readonly code: 'not_found' | 'invalid' | 'conflict',
    message: string,
  ) {
    super(message);
  }
}

const AAD = 'rang-record';
export const LONG_HOLD_DAYS = 30;
const TABLE = { decision: 'decisions', commitment: 'commitments' } as const;
const CAUSE = { decision: 'dec', commitment: 'cmt' } as const;
const EMPTY: RecordFields = { title: '', content: '', reason: '', project: '', reviewCondition: '', result: '' };
const FIELDS = Object.keys(EMPTY) as (keyof RecordFields)[];
/** 끝난 상태. 다시 열려면 상태를 직접 되돌린다 */
const CLOSED: readonly RecordStatus[] = ['done', 'cancelled', 'superseded'];

interface Row {
  id: string;
  status: RecordStatus;
  payload_enc: string;
  sensitivity: 'normal' | 'private';
  due_date?: string | null;
  review_date: string | null;
  decided_at?: string | null;
  done_at?: string | null;
  superseded_by?: string | null;
  notice_key: string | null;
  created_at: string;
  updated_at: string;
  status_at: string;
}

const ring = (env: Env) => ({ current: env.RANG_ENCRYPTION_KEY, previous: env.RANG_ENCRYPTION_KEY_PREVIOUS });
const seal = (env: Env, v: unknown) => {
  if (!env.RANG_ENCRYPTION_KEY) throw new RecordError('conflict', '암호화 키가 없어 저장할 수 없어요.');
  return encryptSecret(ring(env), JSON.stringify(v), AAD);
};
const open = async <T>(env: Env, payload: string): Promise<T> => JSON.parse(await decryptSecret(ring(env), payload, AAD)) as T;

/** 생활·돈·건강·연락처처럼 보이면 비공개로 올린다. 사용자가 비공개로 고른 것은 낮추지 않는다 */
const HEALTH_WORD = /건강|병원|진료|수술|약\s*복용|검진|임신|출산|장애|질병|질환|우울|상담\s*치료/;
export function sensitivityOf(text: string, asked: 'normal' | 'private' = 'normal'): 'normal' | 'private' {
  return asked === 'private' || HEALTH_WORD.test(text) || CONTACT.test(text) || classifyText(text).some((c) => c === 'financial' || c === 'life' || c === 'identifier') ? 'private' : 'normal';
}

const TENTATIVE = /생각\s*중|아마|할까|볼까|고민|모르겠|일지도|수도\s*있/;
/** 적은 글을 확인 화면용 초안으로 바꾼다. 저장하지 않고, 글에 없는 날짜를 만들지 않는다 */
export function draftRecord(text: string, now: Date): RecordDraft {
  const t = scrubSensitive(text).text.replace(/\s+/g, ' ').trim();
  const tentative = TENTATIVE.test(t);
  const kind: RecordKind = tentative || /결정|정했|정함|선택했|선택함/.test(t) ? 'decision' : 'commitment';
  const date = findDates(t, now)[0]?.date ?? null;
  const review = kind === 'decision' || /다시|재확인|재검토|확인|검토|점검/.test(t);
  return { kind, tentative, title: t.slice(0, 120), dueDate: review ? null : date, reviewDate: review ? date : null, sensitivity: sensitivityOf(t) };
}

/** 주간 검토에서 어디에 보일지 */
export function bucketsOf(kind: RecordKind, r: Pick<Row, 'status' | 'due_date' | 'review_date' | 'status_at'>, now: Date): ReviewBucket[] {
  if (CLOSED.includes(r.status)) return [];
  const today = todayKst(now);
  const out: ReviewBucket[] = [];
  if (r.due_date && r.due_date < today) out.push('overdue');
  // 확인일이 지난 것도 아직 확인 전이므로 이번 주에 보인다
  const week = addDays(today, 7);
  if ((!out.length && r.due_date && r.due_date <= week) || (r.review_date && r.review_date <= week)) out.push('week');
  const stuck = kind === 'commitment' ? r.status === 'hold' || r.status === 'waiting' : r.status === 'candidate' || r.status === 'review';
  if (stuck && diffDays(todayKst(new Date(r.status_at)), today) > LONG_HOLD_DAYS) out.push('long_hold');
  return out;
}

async function toView(env: Env, kind: RecordKind, r: Row, now: Date, full: boolean): Promise<RecordView> {
  const withheld = r.sensitivity === 'private' && !full;
  const fields = withheld ? { ...EMPTY, title: '비공개 기록' } : { ...EMPTY, ...(await open<RecordFields>(env, r.payload_enc).catch(() => ({ title: '내용을 풀지 못했어요' }))) };
  return {
    ...fields,
    id: r.id,
    kind,
    status: r.status,
    sensitivity: r.sensitivity,
    withheld,
    dueDate: r.due_date ?? null,
    reviewDate: r.review_date,
    decidedAt: r.decided_at ?? null,
    doneAt: r.done_at ?? null,
    supersededBy: r.superseded_by ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    buckets: bucketsOf(kind, r, now),
  };
}

export async function listRecords(env: Env, now: Date): Promise<RecordView[]> {
  const out: RecordView[] = [];
  for (const kind of ['commitment', 'decision'] as const) {
    const rows = await all<Row>(env.DB, `SELECT * FROM ${TABLE[kind]} ORDER BY updated_at DESC LIMIT 300`);
    out.push(...(await Promise.all(rows.map((r) => toView(env, kind, r, now, false)))));
  }
  return out;
}

async function getRow(env: Env, kind: RecordKind, id: string): Promise<Row> {
  const r = await first<Row>(env.DB, `SELECT * FROM ${TABLE[kind]} WHERE id = ?`, id);
  if (!r) throw new RecordError('not_found', '기록을 찾지 못했어요.');
  return r;
}

export async function getRecord(env: Env, now: Date, kind: RecordKind, id: string): Promise<{ record: RecordView; history: RecordHistoryView[] }> {
  const r = await getRow(env, kind, id);
  const rows = await all<{ at: string; action: string; payload_enc: string }>(env.DB, `SELECT at, action, payload_enc FROM record_history WHERE record_id = ? ORDER BY at DESC, rowid DESC LIMIT 100`, id);
  const history = await Promise.all(rows.map(async (h) => ({ at: h.at, action: h.action, before: await open<RecordHistoryView['before']>(env, h.payload_enc).catch(() => ({})) })));
  return { record: await toView(env, kind, r, now, true), history };
}

export interface RecordInput extends Partial<RecordFields> {
  status?: RecordStatus;
  dueDate?: string | null;
  reviewDate?: string | null;
  sensitivity?: 'normal' | 'private';
}

function checked(kind: RecordKind, i: RecordInput): void {
  for (const d of [i.dueDate, i.reviewDate]) if (d && !isValidDate(d)) throw new RecordError('invalid', '날짜를 확인해 주세요.');
  if (i.status && !(i.status in (kind === 'decision' ? DECISION_STATUS_LABEL : COMMITMENT_STATUS_LABEL))) throw new RecordError('invalid', '이 종류에 없는 상태예요.');
  if (kind === 'decision' && i.dueDate) throw new RecordError('invalid', '결정에는 마감일 대신 다음 검토일을 적어 주세요.');
}
const fieldsOf = (i: Partial<RecordFields>): Partial<RecordFields> => Object.fromEntries(FIELDS.filter((k) => i[k] !== undefined).map((k) => [k, scrubSensitive(i[k]!).text.trim()]));
const textOf = (f: RecordFields) => FIELDS.map((k) => f[k]).join('\n');

/** 사용자가 확인 화면에서 저장을 누른 것만 온다(라우트가 confirmed 를 검사). replaces: 이 결정으로 바뀌는 이전 결정 */
export async function createRecord(env: Env, now: Date, kind: RecordKind, i: RecordInput, replaces?: string): Promise<RecordView> {
  checked(kind, i);
  const f: RecordFields = { ...EMPTY, ...fieldsOf(i) };
  if (!f.title) throw new RecordError('invalid', '제목을 적어 주세요.');
  const old = replaces ? await getRow(env, 'decision', replaces) : null;
  if (old && (kind !== 'decision' || old.status === 'superseded')) throw new RecordError('conflict', '이미 대체된 결정이에요.');
  const id = newId(CAUSE[kind]);
  const iso = now.toISOString();
  const status = i.status ?? (kind === 'decision' ? 'decided' : 'planned');
  const enc = await seal(env, f);
  const sens = sensitivityOf(textOf(f), i.sensitivity);
  const statements = [
    kind === 'decision'
      ? stmt(env.DB, `INSERT INTO decisions (id, status, payload_enc, sensitivity, review_date, decided_at, created_at, updated_at, status_at) VALUES (?,?,?,?,?,?,?,?,?)`, id, status, enc, sens, i.reviewDate ?? null, status === 'decided' ? iso : null, iso, iso, iso)
      : stmt(env.DB, `INSERT INTO commitments (id, status, payload_enc, sensitivity, due_date, review_date, done_at, created_at, updated_at, status_at) VALUES (?,?,?,?,?,?,?,?,?,?)`, id, status, enc, sens, i.dueDate ?? null, i.reviewDate ?? null, status === 'done' ? iso : null, iso, iso, iso),
  ];
  if (old) {
    statements.push(
      stmt(env.DB, `UPDATE decisions SET status = 'superseded', superseded_by = ?, updated_at = ?, status_at = ? WHERE id = ?`, id, iso, iso, old.id),
      stmt(env.DB, `INSERT INTO record_history (id, record_kind, record_id, at, action, payload_enc) VALUES (?, 'decision', ?, ?, '새 결정으로 대체', ?)`, newId('rh'), old.id, iso, await seal(env, { status: old.status })),
    );
  }
  await env.DB.batch(statements);
  if (old) await closeCard(env, now, 'decision', old.id);
  await scanRecords(env, now);
  return toView(env, kind, await getRow(env, kind, id), now, true);
}

/** 고친 것만 바꾼다. updatedAt 이 다르면 다른 기기에서 먼저 바꾼 것이라 거절한다 */
export async function updateRecord(env: Env, now: Date, kind: RecordKind, id: string, updatedAt: string, i: RecordInput): Promise<RecordView> {
  checked(kind, i);
  const r = await getRow(env, kind, id);
  const cur: RecordFields = { ...EMPTY, ...(await open<RecordFields>(env, r.payload_enc)) };
  const next = { ...cur, ...fieldsOf(i) };
  if (!next.title) throw new RecordError('invalid', '제목을 적어 주세요.');
  if (r.status === 'superseded' && i.status) throw new RecordError('conflict', '대체된 결정의 상태는 바꾸지 않아요. 새 결정을 등록해 주세요.');
  if (i.status === 'superseded') throw new RecordError('invalid', '새 결정을 등록하면서 대체할 결정을 골라 주세요.');
  const status = i.status ?? r.status;
  const due = i.dueDate === undefined ? (r.due_date ?? null) : i.dueDate;
  const review = i.reviewDate === undefined ? r.review_date : i.reviewDate;
  const sens = sensitivityOf(textOf(next), i.sensitivity ?? r.sensitivity);
  const before: RecordHistoryView['before'] = {};
  for (const k of FIELDS) if (next[k] !== cur[k]) before[k] = cur[k];
  if (status !== r.status) before.status = r.status;
  if (due !== (r.due_date ?? null)) before.dueDate = r.due_date ?? null;
  if (review !== r.review_date) before.reviewDate = r.review_date;
  if (sens !== r.sensitivity) before.sensitivity = r.sensitivity;
  if (!Object.keys(before).length) return toView(env, kind, r, now, true);

  const moved = 'dueDate' in before || 'reviewDate' in before;
  const action = before.status !== undefined ? { ...DECISION_STATUS_LABEL, ...COMMITMENT_STATUS_LABEL }[status] : moved ? '날짜 변경' : '내용 수정';
  // 같은 시각에 두 번 바꿔도 앞 버전과 구분되게 한다
  const iso = new Date(Math.max(now.getTime(), Date.parse(r.updated_at) + 1)).toISOString();
  const statusAt = status === r.status ? r.status_at : iso;
  // 하나만 미뤘으면 손대지 않은 날짜는 이미 본 것으로 둔다(미루자마자 같은 카드가 또 생기지 않게)
  const notice = moved ? noticeKey('dueDate' in before ? null : due, 'reviewDate' in before ? null : review, todayKst(now)) : r.notice_key;
  const enc = await seal(env, next);
  const done =
    kind === 'decision'
      ? stmt(env.DB, `UPDATE decisions SET status=?, payload_enc=?, sensitivity=?, review_date=?, decided_at=?, notice_key=?, updated_at=?, status_at=? WHERE id=? AND updated_at=?`, status, enc, sens, review, status === 'decided' ? (r.decided_at ?? iso) : r.decided_at, notice, iso, statusAt, id, updatedAt)
      : stmt(env.DB, `UPDATE commitments SET status=?, payload_enc=?, sensitivity=?, due_date=?, review_date=?, done_at=?, notice_key=?, updated_at=?, status_at=? WHERE id=? AND updated_at=?`, status, enc, sens, due, review, status === 'done' ? (r.done_at ?? iso) : null, notice, iso, statusAt, id, updatedAt);
  // 이력은 위 변경이 실제로 들어갔을 때만 남는다(한 batch)
  await env.DB.batch([done, stmt(env.DB, `INSERT INTO record_history (id, record_kind, record_id, at, action, payload_enc) SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM ${TABLE[kind]} WHERE id = ? AND updated_at = ?)`, newId('rh'), kind, id, iso, action, await seal(env, before), id, iso)]);
  const after = await getRow(env, kind, id);
  if (after.updated_at !== iso) throw new RecordError('conflict', '그사이 내용이 바뀌었어요. 새로 고친 뒤 다시 해 주세요.');
  // 날짜나 상태를 정했으면 확인을 마친 것이라 열린 카드를 닫는다. 비공개로 바꾸면 제목이 남지 않게 지운다
  if (sens === 'private' && r.sensitivity === 'normal') {
    await dropCards(env, kind, id);
    await run(env.DB, `UPDATE ${TABLE[kind]} SET notice_key = NULL WHERE id = ?`, id);
  } else if (moved || before.status !== undefined) await closeCard(env, now, kind, id);
  await scanRecords(env, now);
  return toView(env, kind, after, now, true);
}

/** 기록·이력·카드를 함께 지운다(되돌릴 수 없음) */
export async function deleteRecord(env: Env, kind: RecordKind, id: string): Promise<void> {
  await getRow(env, kind, id);
  await env.DB.batch([stmt(env.DB, `DELETE FROM record_history WHERE record_id = ?`, id), stmt(env.DB, `DELETE FROM ${TABLE[kind]} WHERE id = ?`, id)]);
  await dropCards(env, kind, id);
}
async function dropCards(env: Env, kind: RecordKind, id: string): Promise<void> {
  const cause = `${CAUSE[kind]}:${id}`;
  await run(env.DB, `DELETE FROM alert_history WHERE alert_id IN (SELECT id FROM alert_items WHERE cause_key = ?)`, cause);
  await run(env.DB, `DELETE FROM alert_items WHERE cause_key = ?`, cause);
}
async function closeCard(env: Env, now: Date, kind: RecordKind, id: string): Promise<void> {
  const c = await first<{ id: string; status: 'open' | 'snoozed' }>(env.DB, `SELECT id, status FROM alert_items WHERE cause_key = ? AND status IN ('open','snoozed')`, `${CAUSE[kind]}:${id}`);
  if (!c) return;
  await run(env.DB, `UPDATE alert_items SET status = 'handled', last_at = ? WHERE id = ?`, now.toISOString(), c.id);
  await logTransition(env, now, c.id, c.status, 'handled', 'user', '기록에서 처리함');
}

/** 이미 된 기한과 확인일("기한|확인일"). 이 값이 그대로면 같은 카드를 다시 만들지 않는다 */
const noticeKey = (due: string | null | undefined, review: string | null, today: string) => `${due && due <= today ? due : ''}|${review && review <= today ? review : ''}`;

/** 기한·확인일이 된 것을 인박스에 올린다. 같은 날짜로는 한 번만 */
export async function scanRecords(env: Env, now: Date): Promise<number> {
  const today = todayKst(now);
  let n = 0;
  const queries: [RecordKind, string][] = [
    ['commitment', `SELECT * FROM commitments WHERE status NOT IN ('done','cancelled') AND (due_date <= ?1 OR review_date <= ?1)`],
    ['decision', `SELECT * FROM decisions WHERE status != 'superseded' AND review_date <= ?1`],
  ];
  for (const [kind, sql] of queries) {
    if ((await kindPref(env, kind)).muted) continue;
    for (const r of await all<Row>(env.DB, sql, today)) {
      const due = r.due_date && r.due_date <= today ? r.due_date : null;
      const key = noticeKey(r.due_date, r.review_date, today);
      if (r.notice_key === key) continue;
      const word = kind === 'decision' ? '결정 재검토' : '약속 확인';
      const title = r.sensitivity === 'private' ? null : (await open<RecordFields>(env, r.payload_enc).catch(() => null))?.title;
      const [y, m, d] = (due ?? today).split('-').map(Number) as [number, number, number];
      const { id } = await raiseAlert(env, now, {
        kind,
        causeKey: `${CAUSE[kind]}:${r.id}`,
        title: title ? `${word}: ${title}` : `${word}: 비공개 기록`,
        detail: due ? `마감일 ${due}` : `확인일 ${r.review_date}`,
        ref: key,
        dueAt: due ? new Date(fromKst(y, m, d + 1).getTime() - 1000).toISOString() : null,
      });
      await run(env.DB, `UPDATE alert_items SET sensitivity = ? WHERE id = ?`, r.sensitivity, id);
      await run(env.DB, `UPDATE ${TABLE[kind]} SET notice_key = ? WHERE id = ?`, key, r.id);
      n++;
    }
  }
  return n;
}
