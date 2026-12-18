// Inbox → 저장 목적지(하나만). 이 함수를 부르는 것 자체가 사용자 확인이다(생활 화면의 버튼).
// 캘린더는 바로 만들지 않고 기존 A3 승인 카드(calendar_create)를 만든다. 리마인더는 기존 reminder 도구·Agenda 를 쓴다.
import { INBOX_TO_LIFE, type ExtractedField, type FieldSource, type LifeKind, type RelationshipType } from '../../../shared/life';
import type { SettingsDto } from '../../../shared/types';
import { createMemory, createTask, getTask } from '../agent/repo';
import { scheduleReminderIfNeeded } from '../agent/loop';
import { getTool } from '../agent/tools/registry';
import { loadBrief } from '../connectors/morningbrief';
import type { AppDeps, Env } from '../env';
import { upcomingOf } from '../watch/detect';
import { isValidDate } from './dates';
import { createDate, createLife, createPerson, createPrice, findPersonByName, getInboxPayload, LifeError, updateInbox, type LifePayload } from './store';

export type ConvertTarget = 'life' | 'memory' | 'reminder' | 'price' | 'date' | 'calendar';

const val = (fields: ExtractedField[], key: string) => fields.find((f) => f.key === key)?.value ?? null;
const str = (fields: ExtractedField[], key: string) => {
  const v = val(fields, key);
  return v == null ? null : String(v);
};

/** 오늘(KST) 이후 가장 가까운 날짜 필드 */
export function nextDateOf(fields: ExtractedField[], now: Date): string | null {
  const today = new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
  const ds = fields
    .filter((f) => typeof f.value === 'string' && isValidDate(f.value) && f.key !== 'receivedAt' && (f.value as string) >= today)
    .map((f) => f.value as string)
    .sort();
  return ds[0] ?? null;
}

/**
 * 알림을 걸 날짜. 지정한 날(dueDate)이 먼저, 없으면 그 시각이 아직 오지 않은 가장 가까운 날짜.
 * 반품 기한·보증처럼 따로 챙길 마감이 있으면 구매일(date)은 후보가 아니다(오늘 산 물건의 알림이 오늘 아침으로 잡히지 않게).
 */
export function reminderDateOf(fields: ExtractedField[], now: Date): string | null {
  const due = str(fields, 'dueDate');
  if (due) return due;
  const time = str(fields, 'time') ?? '09:00';
  const today = new Date(now.getTime() + 9 * 3_600_000).toISOString();
  const deadline = fields.some((f) => /^(return|warranty)/.test(f.key) && typeof f.value === 'string' && isValidDate(f.value));
  return nextDateOf(
    fields.filter((f) => !(deadline && f.key === 'date') && !(f.value === today.slice(0, 10) && time <= today.slice(11, 16))),
    now,
  );
}

/** 필드 → 생활 장부 payload. 날짜 키는 그대로 dates 에 */
export function payloadFromFields(fields: ExtractedField[], title: string): LifePayload {
  const dates: Record<string, string> = {};
  for (const f of fields) if (typeof f.value === 'string' && isValidDate(f.value) && f.key !== 'receivedAt') dates[f.key] = f.value;
  const amount = val(fields, 'amount');
  const cycle = str(fields, 'cycle');
  return {
    name: str(fields, 'title') ?? title,
    vendor: str(fields, 'vendor'),
    amountMinor: typeof amount === 'number' ? amount : amount ? Number(amount) || null : null,
    currency: str(fields, 'currency') ?? 'KRW',
    cycle: cycle === 'monthly' || cycle === 'yearly' || cycle === 'weekly' || cycle === 'once' ? cycle : null,
    dates,
    url: str(fields, 'url'),
    phone: str(fields, 'phone'),
    reference: str(fields, 'reference'),
    notes: null,
    evidence: fields.filter((f) => f.evidence).map((f) => ({ key: f.key, text: f.evidence!, source: f.source as FieldSource })),
  };
}

/** 고정비(MorningBrief, 읽기 전용)에 같은 이름이 있으면 참조 키. 금액은 복사하지 않는다 */
export async function fixedcostMatch(env: Env, deps: AppDeps, name: string): Promise<string | null> {
  const brief = await loadBrief(env, deps).catch(() => null);
  if (!brief?.available) return null;
  const norm = (s: string) => s.replace(/[\s()[\]·._-]/g, '').toLowerCase();
  const n = norm(name);
  if (n.length < 2) return null;
  const hit = upcomingOf(brief).find((u) => {
    const m = norm(u.name);
    return m.length >= 2 && (m.includes(n) || n.includes(m));
  });
  return hit ? hit.name : null;
}

/** timeparse 가 읽는 형식("1월 15일 9시 30분"). 연도는 timeparse 가 가장 가까운 미래로 고른다 */
export function whenPhrase(date: string, time: string): string {
  const [, mo, d] = date.split('-').map(Number) as [number, number, number];
  const [h, mi] = time.split(':').map(Number) as [number, number];
  return `${mo}월 ${d}일 ${h}시${mi ? ` ${mi}분` : ''}`;
}

export interface ConvertResult {
  target: ConvertTarget;
  id: string;
  /** 캘린더는 승인 카드 id */
  approvalTaskId?: string;
  message: string;
}

export async function convertInbox(env: Env, deps: AppDeps, settings: SettingsDto, id: string, target: ConvertTarget, opts: { lifeKind?: LifeKind; fields?: ExtractedField[]; relationship?: RelationshipType; personId?: string | null; /** R45-01 다중 등록: 이미 옮긴 원본에 다른 목적지를 더한다(중복은 inbox_links 가 막음) */ multi?: boolean } = {}): Promise<ConvertResult> {
  const now = deps.now();
  const cur = await getInboxPayload(env, id);
  if (!cur) throw new LifeError('not_found', 'Inbox 항목을 찾지 못했어요.');
  if (cur.row.status === 'linked' && !opts.multi) throw new LifeError('conflict', '이미 옮긴 항목이에요.');
  // 화면에서 고친 값이 있으면 그것을 사용자 확인 값(source user, verified)으로 쓴다
  const fields: ExtractedField[] = opts.fields ? opts.fields.map((f) => ({ ...f, confidence: 'verified' as const, source: f.source === 'ai' ? 'user' : f.source })) : cur.payload.fields;
  const title = str(fields, 'title') ?? cur.payload.title;
  const src = (cur.row.source_type === 'share' ? 'text' : cur.row.source_type === 'chat' ? 'text' : cur.row.source_type) as FieldSource;
  let result: ConvertResult;

  if (target === 'life') {
    const kind = opts.lifeKind ?? INBOX_TO_LIFE[cur.row.kind];
    if (!kind) throw new LifeError('invalid', '생활 장부 종류를 골라 주세요.');
    const payload = payloadFromFields(fields, title);
    const fixedcostRef = kind === 'subscription' || kind === 'insurance' ? await fixedcostMatch(env, deps, payload.name) : null;
    const rec = await createLife(env, now, { kind, payload, sourceType: src, sourceReference: cur.row.source_reference, inboxId: id, fixedcostRef });
    result = { target, id: rec.id, message: fixedcostRef ? `생활 장부에 저장했어요. 고정비의 “${fixedcostRef}”와 같은 항목으로 보여 금액은 고정비 값을 참조해요.` : '생활 장부에 저장했어요.' };
  } else if (target === 'memory') {
    const text = [title, cur.payload.summary].filter(Boolean).join(' — ').slice(0, 300);
    const m = await createMemory(env.DB, now, 'fact', text, 'user_confirmed');
    result = { target, id: m.id, message: '기억으로 저장했어요.' };
  } else if (target === 'reminder') {
    // 랭 4.5: 지정한 날(dueDate)이 없으면 다가오는 가장 가까운 날짜(반품 기한·만료 등). 지난 주문일로 알림을 만들지 않는다
    const date = reminderDateOf(fields, now);
    if (!date) throw new LifeError('invalid', '알림 날짜를 찾지 못했어요. 날짜를 넣어 주세요.');
    // 연도까지 적힌 날짜가 이미 지났으면 내년으로 옮기지 않는다(조용히 다른 날에 알리지 않음)
    if (date < new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10)) throw new LifeError('invalid', `${date}은(는) 지난 날짜예요. 알림 날짜를 고쳐 주세요.`);
    const time = str(fields, 'time') ?? '09:00';
    const when = whenPhrase(date, time);
    const tool = getTool('reminder')!;
    const ctx = { env, deps, settings, userText: '' };
    const out = await tool.run(ctx, { when, message: title.slice(0, 60) });
    if (!(out.facts as { scheduled?: boolean }).scheduled) throw new LifeError('invalid', out.text);
    const taskId = await scheduleReminderIfNeeded(ctx, 'reminder', out);
    result = { target, id: taskId ?? id, message: out.text };
  } else if (target === 'price') {
    const url = str(fields, 'url') ?? (cur.row.source_reference?.startsWith('http') ? cur.row.source_reference : null);
    if (!url) throw new LifeError('invalid', '상품 주소(URL)가 있어야 가격을 감시할 수 있어요.');
    const tp = val(fields, 'targetPrice');
    const pw = await createPrice(env, now, { url, name: title, targetMinor: typeof tp === 'number' ? tp : null, sourceType: src, sourceReference: id });
    result = { target, id: pw.id, message: '가격 감시에 등록했어요. 하루 한 번 이하로 확인해요.' };
  } else if (target === 'date') {
    const date = str(fields, 'date') ?? str(fields, 'dueDate');
    if (!date || !isValidDate(date)) throw new LifeError('invalid', '날짜를 확인해 주세요.');
    const personName = str(fields, 'personName');
    let personId = opts.personId ?? null;
    if (!personId && personName) {
      const existing = await findPersonByName(env, now, personName);
      personId = existing ? existing.id : (await createPerson(env, now, { displayName: personName, relationship: opts.relationship ?? ((str(fields, 'relationship') as RelationshipType | null) ?? 'custom') })).id;
    }
    const label = /결혼/.test(title) ? '결혼기념일' : /생일|생신/.test(title) ? '생일' : cur.row.kind === 'appointment' ? title.slice(0, 40) : '기념일';
    const kind = label === '생일' ? 'birthday' : label.includes('기념') ? 'anniversary' : cur.row.kind === 'appointment' ? 'appointment' : 'custom';
    const [y, mo, d] = date.split('-').map(Number) as [number, number, number];
    const dt = await createDate(env, now, { personId, kind, calendarType: 'solar', month: mo, day: d, year: kind === 'appointment' ? y : null, repeatYearly: kind !== 'appointment', label });
    result = { target, id: dt.id, message: kind === 'appointment' ? '약속 날짜를 저장했어요.' : '매년 미리 알려 드릴게요.' };
  } else {
    // 캘린더: 기존 calendar_create 의 승인 카드(A3)만 만든다
    const date = str(fields, 'date') ?? str(fields, 'dueDate');
    if (!date) throw new LifeError('invalid', '일정 날짜를 찾지 못했어요.');
    const time = str(fields, 'time');
    const when = whenPhrase(date, time ?? '09:00');
    const tool = getTool('calendar_create')!;
    const ctx = { env, deps, settings, userText: `${when} ${title}` };
    const args = tool.input.parse({ title: title.slice(0, 80), when });
    const plan = await tool.plan!(ctx, args);
    if (plan.refuse) throw new LifeError('invalid', plan.refuse);
    const stored = plan.resolvedArgs ? tool.input.parse(plan.resolvedArgs) : args;
    const taskId = await createTask(env.DB, now, { title: plan.title, status: 'awaiting_approval', risk: tool.risk, tool: tool.name, args: stored, what: plan.what, where: plan.where, reversible: plan.reversible, dueAt: plan.dueAt ?? null });
    await getTask(env.DB, taskId);
    result = { target, id: taskId, approvalTaskId: taskId, message: '캘린더 등록 승인 카드를 만들었어요. 작업함에서 승인하면 등록돼요.' };
  }
  if (!opts.multi) await updateInbox(env, now, id, { status: 'linked', linked: { type: target, id: result.id }, fields });
  return result;
}
