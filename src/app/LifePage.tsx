// 생활(랭 4.0): Inbox(확인 후 저장) · 다가오는 일 · 생활 장부 · 사람·날짜 · 가격 감시 · 설정.
// 원본 파일은 서버에 보내지 않는다: 이미지는 브라우저에서 줄여 한 장만, .eml·.txt 는 글자만 보낸다.
import { useCallback, useEffect, useState } from 'react';
import {
  DATE_KINDS,
  DATE_KIND_LABEL,
  FIELD_LABEL,
  FIELD_SOURCE_LABEL,
  INBOX_KINDS,
  INBOX_KIND_LABEL,
  LIFE_KINDS,
  LIFE_KIND_LABEL,
  RELATIONSHIP_LABEL,
  RELATIONSHIP_TYPES,
  type DateKind,
  type ExtractedField,
  type InboxItemDto,
  type InboxKind,
  type LifeKind,
  type LifePrefsDto,
  type LifeRecordDto,
  type MailStatusDto,
  type PersonDto,
  type PriceWatchDto,
  type RelationshipType,
  type UpcomingDto,
} from '@shared/life';
import { parseEml } from '@shared/eml';
import { COPY } from '@/copy';
import { api } from '@/lib/api';
import { PageHead } from './PageHead';

type Tab = keyof typeof COPY.life.tabs;
type Target = keyof typeof COPY.life.targets;
const L = COPY.life;
const won = (minor: number | null, cur = 'KRW') => (minor == null ? '-' : cur === 'KRW' ? `${minor.toLocaleString('ko-KR')}원` : `${(minor / 100).toFixed(2)} ${cur}`);
const md = (d: string | null) => (d ? d.slice(5).replace('-', '/') : '-');
const dday = (n: number | null) => (n == null ? '' : n === 0 ? '오늘' : `D-${n}`);

/** 원본 이미지 → 긴 변 1600px JPEG(1.5MB 이하) base64 */
async function shrinkImage(file: File): Promise<{ base64: string; mime: 'image/jpeg' }> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  for (const q of [0.85, 0.7, 0.55]) {
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', q));
    if (blob && blob.size <= 1_400_000) {
      const buf = new Uint8Array(await blob.arrayBuffer());
      let bin = '';
      for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      return { base64: btoa(bin), mime: 'image/jpeg' };
    }
  }
  throw new Error(L.tooBig);
}
async function sha256(buf: ArrayBuffer) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
  return [...h].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const targetsFor = (k: InboxKind): Target[] =>
  k === 'anniversary' ? ['date', 'reminder', 'memory'] : k === 'appointment' || k === 'reservation' || k === 'travel' ? ['calendar', 'reminder', 'date', 'memory'] : k === 'shopping' ? ['price', 'memory'] : k === 'restaurant' || k === 'reference' ? ['memory', 'reminder'] : k === 'reminder' ? ['reminder', 'calendar'] : ['life', 'reminder', 'memory'];

export function LifePage() {
  const [tab, setTab] = useState<Tab>(() => (location.hash === '#mail' ? 'settings' : 'inbox'));
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const fail = (e: unknown) => setError((e as Error).message);
  return (
    <main className="page">
      <div className="page-inner">
        <PageHead title={L.title} lead={L.lead} />
        {error && (
          <p className="alert-line" role="alert">
            <span className="mono">!</span> {error}
          </p>
        )}
        {note && (
          <p className="mono note" role="status">
            {note}
          </p>
        )}
        <div className="tabs mono" role="tablist" aria-label={L.title}>
          {(Object.keys(L.tabs) as Tab[]).map((k) => (
            <button
              key={k}
              role="tab"
              type="button"
              aria-selected={tab === k}
              onClick={() => {
                setTab(k);
                setError('');
                setNote('');
              }}
            >
              {L.tabs[k]}
            </button>
          ))}
        </div>
        <div role="tabpanel">
          {tab === 'inbox' && <InboxTab fail={fail} setNote={setNote} />}
          {tab === 'upcoming' && <UpcomingTab fail={fail} />}
          {tab === 'records' && <RecordsTab fail={fail} />}
          {tab === 'people' && <PeopleTab fail={fail} />}
          {tab === 'price' && <PriceTab fail={fail} setNote={setNote} />}
          {tab === 'settings' && <SettingsTab fail={fail} setNote={setNote} />}
        </div>
      </div>
    </main>
  );
}

type TabProps = { fail: (e: unknown) => void; setNote?: (s: string) => void };

// ---------------- Inbox ----------------
function InboxTab({ fail, setNote }: TabProps) {
  const [items, setItems] = useState<InboxItemDto[] | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [shared, setShared] = useState(false);
  const load = useCallback(() => {
    api<InboxItemDto[]>('/api/inbox?status=new,classified,needs_confirmation,failed')
      .then(setItems)
      .catch(fail);
  }, [fail]);
  useEffect(load, [load]);
  // 다른 앱에서 공유한 내용(서비스 워커가 잠깐 보관) → 입력칸에만 채운다. 넣기는 사용자가 누른다
  useEffect(() => {
    if (!location.search.includes('shared=1') || !('caches' in window)) return;
    void (async () => {
      const c = await caches.open('rang-share');
      const hit = await c.match('/__share');
      await c.delete('/__share');
      history.replaceState(null, '', '/life');
      if (!hit) return;
      const s = (await hit.json()) as { title: string; text: string; url: string; at: number };
      if (Date.now() - s.at > 10 * 60_000) return;
      setText([s.title, s.text, s.url].filter((x, i, a) => x && a.indexOf(x) === i).join('\n'));
      setShared(true);
    })().catch(() => undefined);
  }, []);

  const send = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const r = await api<{ item: InboxItemDto; duplicateOf: string | null }>('/api/inbox', { method: 'POST', body });
      setNote?.(r.duplicateOf ? L.duplicate : r.item.sensitiveFound.length ? L.sensitiveDropped(r.item.sensitiveFound.join('·')) : '');
      setText('');
      setOpen(r.item.id);
      load();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    const onlyUrl = /^https?:\/\/\S+$/.test(t);
    void send(onlyUrl ? { type: 'url', url: t, shared } : { type: 'text', text: t, shared });
    setShared(false);
  };
  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try {
      const buf = await f.arrayBuffer();
      const fileHash = await sha256(buf);
      if (/^image\/(jpeg|png|webp)$/.test(f.type)) {
        const img = await shrinkImage(f);
        return void send({ type: 'image', imageBase64: img.base64, imageMime: img.mime, fileHash, fileName: f.name.slice(0, 200) });
      }
      if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) return fail(new Error(L.pdfUnsupported));
      if (/\.eml$/i.test(f.name) || f.type === 'message/rfc822') {
        if (f.size > 5_000_000) return fail(new Error(L.tooBig));
        let raw = '';
        const bytes = new Uint8Array(buf);
        for (let i = 0; i < bytes.length; i += 0x8000) raw += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        const m = parseEml(raw);
        if (m.unsupportedCharset && !m.text) return fail(new Error(L.emlUnsupported(m.unsupportedCharset)));
        return void send({ type: 'email', text: m.text || m.subject, fileHash, fileName: f.name.slice(0, 200), mail: { subject: m.subject, fromDomain: m.fromDomain, date: m.date, messageId: m.messageId } });
      }
      if (f.size > 200_000) return fail(new Error(L.tooBig));
      return void send({ type: 'file', text: new TextDecoder().decode(buf), fileHash, fileName: f.name.slice(0, 200) });
    } catch (err) {
      fail(err);
    }
  };

  return (
    <>
      <form onSubmit={submit} className="section" noValidate>
        <div className="field">
          <label className="mono label" htmlFor="lt">
            {L.addText}
          </label>
          <textarea id="lt" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder={L.addPlaceholder} maxLength={50_000} />
        </div>
        <div className="actions">
          <button className="btn btn-primary" type="submit" disabled={busy || !text.trim()}>
            {busy ? L.adding : L.addSubmit}
          </button>
          <label className="btn" htmlFor="lf">
            {L.addFile}
          </label>
          <input id="lf" className="sr-only" type="file" accept="image/jpeg,image/png,image/webp,.eml,message/rfc822,.txt,text/plain,.pdf,application/pdf" onChange={(e) => void onFile(e)} />
        </div>
        <p className="note">{L.addFileHint}</p>
      </form>
      <ul className="lines">
        {items && items.length === 0 && <li className="empty">{L.inboxEmpty}</li>}
        {items?.map((it) => (
          <li key={it.id} className="line line-flat">
            <div className="line-main">
              <button className="line-link" type="button" aria-expanded={open === it.id} onClick={() => setOpen(open === it.id ? null : it.id)}>
                {it.title}
              </button>
              <span className="line-meta mono">
                {INBOX_KIND_LABEL[it.kind]} · {it.status === 'needs_confirmation' ? L.needsConfirm : it.status === 'failed' ? L.failed : L.classified}
                {it.error ? ` · ${it.error}` : ''}
              </span>
              {open === it.id && <InboxEditor item={it} fail={fail} done={(msg) => (setNote?.(msg), setOpen(null), load())} />}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

function InboxEditor({ item, fail, done }: { item: InboxItemDto; fail: (e: unknown) => void; done: (msg: string) => void }) {
  const [kind, setKind] = useState<InboxKind>(item.kind);
  const [fields, setFields] = useState<ExtractedField[]>(item.fields);
  const [target, setTarget] = useState<Target>(targetsFor(item.kind)[0]!);
  const [lifeKind, setLifeKind] = useState<LifeKind>('subscription');
  const [relationship, setRelationship] = useState<RelationshipType>('friend');
  const [confirming, setConfirming] = useState(false);
  const setVal = (i: number, v: string) => setFields((fs) => fs.map((f, j) => (j === i ? { ...f, value: f.key === 'amount' || f.key === 'targetPrice' ? (v === '' ? null : Number(v.replace(/[^\d]/g, '')) || null) : v || null, source: 'user', confidence: 'verified' } : f)));
  const convert = async () => {
    try {
      const r = await api<{ message: string }>(`/api/inbox/${item.id}/convert`, { method: 'POST', body: { target, fields, ...(target === 'life' ? { lifeKind } : {}), ...(target === 'date' ? { relationship } : {}) } });
      done(r.message);
    } catch (e) {
      fail(e);
    }
  };
  const act = async (path: string, method: string) => {
    try {
      await api(path, { method });
      done('');
    } catch (e) {
      fail(e);
    }
  };
  return (
    <div className="card" role="group" aria-label={item.title}>
      {item.summary && <p className="note">{item.summary}</p>}
      <div className="field field-kind">
        <label className="mono label" htmlFor={`k-${item.id}`}>
          {L.kind}
        </label>
        <select
          id={`k-${item.id}`}
          value={kind}
          onChange={(e) => {
            const k = e.target.value as InboxKind;
            setKind(k);
            setTarget(targetsFor(k)[0]!);
          }}
        >
          {INBOX_KINDS.map((k) => (
            <option key={k} value={k}>
              {INBOX_KIND_LABEL[k]}
            </option>
          ))}
        </select>
      </div>
      <p className="mono label">{L.fieldsTitle}</p>
      <ul className="lines">
        {fields.map((f, i) => (
          <li key={`${f.key}-${i}`} className="line line-flat" data-confirm={f.confidence !== 'verified'}>
            <div className="line-main">
              <label className="mono label" htmlFor={`f-${item.id}-${i}`}>
                {FIELD_LABEL[f.key] ?? f.key} · {FIELD_SOURCE_LABEL[f.source]}
                {f.confidence !== 'verified' ? ` · ${L.needsConfirm}` : ''}
              </label>
              <input id={`f-${item.id}-${i}`} className="line-input" value={f.value == null ? '' : String(f.value)} onChange={(e) => setVal(i, e.target.value)} />
              {f.evidence && (
                <span className="line-meta">
                  {L.evidence}: {f.evidence}
                </span>
              )}
            </div>
          </li>
        ))}
      </ul>
      <div className="add-row">
        <div className="field field-kind">
          <label className="mono label" htmlFor={`t-${item.id}`}>
            {L.saveTo}
          </label>
          <select id={`t-${item.id}`} value={target} onChange={(e) => setTarget(e.target.value as Target)}>
            {(Object.keys(L.targets) as Target[]).map((t) => (
              <option key={t} value={t}>
                {L.targets[t]}
              </option>
            ))}
          </select>
        </div>
        {target === 'life' && (
          <div className="field field-kind">
            <label className="mono label" htmlFor={`lk-${item.id}`}>
              {L.kind}
            </label>
            <select id={`lk-${item.id}`} value={lifeKind} onChange={(e) => setLifeKind(e.target.value as LifeKind)}>
              {LIFE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {LIFE_KIND_LABEL[k]}
                </option>
              ))}
            </select>
          </div>
        )}
        {target === 'date' && (
          <div className="field field-kind">
            <label className="mono label" htmlFor={`r-${item.id}`}>
              {L.relation}
            </label>
            <select id={`r-${item.id}`} value={relationship} onChange={(e) => setRelationship(e.target.value as RelationshipType)}>
              {RELATIONSHIP_TYPES.map((k) => (
                <option key={k} value={k}>
                  {RELATIONSHIP_LABEL[k]}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      {confirming ? (
        <div className="actions confirm" role="group" aria-label={L.confirmRemove}>
          <span className="mono">{L.confirmRemove}</span>
          <button className="btn btn-primary" type="button" onClick={() => void act(`/api/inbox/${item.id}`, 'DELETE')}>
            {L.yes}
          </button>
          <button className="btn" type="button" onClick={() => setConfirming(false)}>
            {L.no}
          </button>
        </div>
      ) : (
        <div className="actions">
          <button className="btn btn-primary" type="button" onClick={() => void convert()} disabled={item.status === 'failed' && !fields.length}>
            {L.convert}
          </button>
          <button className="btn" type="button" onClick={() => void act(`/api/inbox/${item.id}/archive`, 'POST')}>
            {L.archive}
          </button>
          <button className="btn" type="button" onClick={() => setConfirming(true)}>
            {L.remove}
          </button>
        </div>
      )}
    </div>
  );
}

// ---------------- 다가오는 일 ----------------
function UpcomingTab({ fail }: TabProps) {
  const [items, setItems] = useState<UpcomingDto[] | null>(null);
  useEffect(() => {
    api<UpcomingDto[]>('/api/life/upcoming?days=60').then(setItems).catch(fail);
  }, [fail]);
  return (
    <ul className="lines">
      {items && items.length === 0 && <li className="empty">{L.upcomingEmpty}</li>}
      {items?.map((u) => (
        <li key={`${u.type}-${u.ref}`} className="line line-flat">
          <div className="line-main">
            <span>
              <span className="mono">
                {md(u.date)} {dday(u.daysLeft)}
              </span>{' '}
              {u.title}
            </span>
            <span className="line-meta mono">{u.label}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

// ---------------- 생활 장부 ----------------
function RecordsTab({ fail }: TabProps) {
  const [items, setItems] = useState<LifeRecordDto[] | null>(null);
  const [kind, setKind] = useState<'' | LifeKind>('');
  const load = useCallback(() => {
    api<LifeRecordDto[]>(`/api/life/records${kind ? `?kind=${kind}` : ''}`)
      .then(setItems)
      .catch(fail);
  }, [kind, fail]);
  useEffect(load, [load]);
  const end = async (r: LifeRecordDto) => {
    try {
      await api(`/api/life/records/${r.id}`, { method: 'PATCH', body: { status: 'ended' } });
      load();
    } catch (e) {
      fail(e);
    }
  };
  return (
    <>
      <div className="filter-row">
        <div className="field field-kind">
          <label className="mono label" htmlFor="rk">
            {L.kind}
          </label>
          <select id="rk" value={kind} onChange={(e) => setKind(e.target.value as '' | LifeKind)}>
            <option value="">{COPY.memory.all}</option>
            {LIFE_KINDS.map((k) => (
              <option key={k} value={k}>
                {LIFE_KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </div>
      </div>
      <ul className="lines">
        {items && items.length === 0 && <li className="empty">{L.recordsEmpty}</li>}
        {items?.map((r) => (
          <li key={r.id} className="line line-flat">
            <div className="line-main">
              <span>
                {r.name}
                {r.vendor ? ` · ${r.vendor}` : ''}
              </span>
              <span className="line-meta mono">
                {LIFE_KIND_LABEL[r.kind]}
                {r.nextDueDate ? ` · ${md(r.nextDueDate)}` : ''}
                {r.fixedcostRef ? ` · ${L.fixedRef(r.fixedcostRef)}` : r.amountMinor != null ? ` · ${won(r.amountMinor, r.currency)}` : ''} · {L.source(r.sourceLabel)}
              </span>
            </div>
            <div className="line-actions">
              <button className="btn btn-sm" type="button" onClick={() => void end(r)}>
                {L.end}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

// ---------------- 사람·날짜 ----------------
function PeopleTab({ fail }: TabProps) {
  const [people, setPeople] = useState<PersonDto[] | null>(null);
  const [name, setName] = useState('');
  const [rel, setRel] = useState<RelationshipType>('friend');
  const [dateFor, setDateFor] = useState<string | null>(null);
  const [dk, setDk] = useState<DateKind>('birthday');
  const [month, setMonth] = useState('');
  const [day, setDay] = useState('');
  const [lunar, setLunar] = useState(false);
  const [label, setLabel] = useState('');
  const load = useCallback(() => {
    api<PersonDto[]>('/api/people').then(setPeople).catch(fail);
  }, [fail]);
  useEffect(load, [load]);
  const addPerson = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api('/api/people', { method: 'POST', body: { displayName: name.trim(), relationship: rel } });
      setName('');
      load();
    } catch (err) {
      fail(err);
    }
  };
  const addDate = async (personId: string) => {
    try {
      await api('/api/dates', { method: 'POST', body: { personId, kind: dk, calendarType: lunar ? 'lunar' : 'solar', month: Number(month), day: Number(day), label: label.trim() || DATE_KIND_LABEL[dk] } });
      setDateFor(null);
      setMonth('');
      setDay('');
      setLabel('');
      load();
    } catch (err) {
      fail(err);
    }
  };
  const setOverride = async (id: string, v: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return;
    try {
      await api(`/api/dates/${id}`, { method: 'PATCH', body: { solarOverride: v } });
      load();
    } catch (err) {
      fail(err);
    }
  };
  return (
    <>
      <form onSubmit={addPerson} className="add-row" noValidate>
        <div className="field field-grow">
          <label className="mono label" htmlFor="pn">
            {L.personName}
          </label>
          <input id="pn" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
        </div>
        <div className="field field-kind">
          <label className="mono label" htmlFor="pr">
            {L.relation}
          </label>
          <select id="pr" value={rel} onChange={(e) => setRel(e.target.value as RelationshipType)}>
            {RELATIONSHIP_TYPES.map((k) => (
              <option key={k} value={k}>
                {RELATIONSHIP_LABEL[k]}
              </option>
            ))}
          </select>
        </div>
        <div className="field-action">
          <button className="btn btn-primary" type="submit" disabled={!name.trim()}>
            {L.addPerson}
          </button>
        </div>
      </form>
      <ul className="lines">
        {people && people.length === 0 && <li className="empty">{L.peopleEmpty}</li>}
        {people?.map((p) => (
          <li key={p.id} className="line line-flat">
            <div className="line-main">
              <span>
                {p.displayName} <span className="line-meta mono">{RELATIONSHIP_LABEL[p.relationship]}</span>
              </span>
              {p.dates.map((d) => (
                <span key={d.id} className="line-meta mono">
                  {d.label || DATE_KIND_LABEL[d.kind]} · {d.calendarType === 'lunar' ? `${L.lunar} ${d.month}/${d.day}` : `${d.month}/${d.day}`}
                  {d.nextDate ? ` · ${md(d.nextDate)} ${dday(d.daysLeft)}` : d.calendarType === 'lunar' ? ` · ${L.lunarNeed}` : ''}
                  {d.calendarType === 'lunar' && <input className="line-input" type="date" aria-label={L.solarOverride} defaultValue={d.solarOverride ?? ''} onBlur={(e) => void setOverride(d.id, e.target.value)} />}
                </span>
              ))}
              {dateFor === p.id && (
                <div className="add-row">
                  <div className="field field-kind">
                    <label className="mono label" htmlFor="dk">
                      {L.dateKind}
                    </label>
                    <select id="dk" value={dk} onChange={(e) => setDk(e.target.value as DateKind)}>
                      {DATE_KINDS.map((k) => (
                        <option key={k} value={k}>
                          {DATE_KIND_LABEL[k]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field field-kind">
                    <label className="mono label" htmlFor="dm">
                      {L.month}
                    </label>
                    <input id="dm" inputMode="numeric" value={month} onChange={(e) => setMonth(e.target.value.replace(/\D/g, '').slice(0, 2))} />
                  </div>
                  <div className="field field-kind">
                    <label className="mono label" htmlFor="dd">
                      {L.day}
                    </label>
                    <input id="dd" inputMode="numeric" value={day} onChange={(e) => setDay(e.target.value.replace(/\D/g, '').slice(0, 2))} />
                  </div>
                  <div className="field field-grow">
                    <label className="mono label" htmlFor="dl">
                      {L.label}
                    </label>
                    <input id="dl" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} />
                  </div>
                  <label className="mono label">
                    <input type="checkbox" checked={lunar} onChange={(e) => setLunar(e.target.checked)} /> {L.lunar}
                  </label>
                  <button className="btn btn-primary" type="button" disabled={!month || !day} onClick={() => void addDate(p.id)}>
                    {L.addDate}
                  </button>
                </div>
              )}
            </div>
            <div className="line-actions">
              <button className="btn btn-sm" type="button" onClick={() => setDateFor(dateFor === p.id ? null : p.id)}>
                {L.addDate}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

// ---------------- 가격 감시 ----------------
function PriceTab({ fail, setNote }: TabProps) {
  const [items, setItems] = useState<PriceWatchDto[] | null>(null);
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [target, setTarget] = useState('');
  const [manual, setManual] = useState<Record<string, string>>({});
  const load = useCallback(() => {
    api<PriceWatchDto[]>('/api/price-watch').then(setItems).catch(fail);
  }, [fail]);
  useEffect(load, [load]);
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api('/api/price-watch', { method: 'POST', body: { url: url.trim(), name: name.trim() || new URL(url.trim()).hostname, targetMinor: target ? Number(target.replace(/\D/g, '')) : null } });
      setUrl('');
      setName('');
      setTarget('');
      load();
    } catch (err) {
      fail(err);
    }
  };
  const call = async (path: string, method: string, body?: unknown) => {
    try {
      await api(path, { method, body });
      load();
    } catch (err) {
      fail(err);
    }
  };
  return (
    <>
      <p className="note">{L.priceNote}</p>
      <form onSubmit={add} className="add-row" noValidate>
        <div className="field field-grow">
          <label className="mono label" htmlFor="pu">
            {L.priceUrl}
          </label>
          <input id="pu" type="url" value={url} onChange={(e) => setUrl(e.target.value)} maxLength={2000} />
        </div>
        <div className="field field-kind">
          <label className="mono label" htmlFor="pnm">
            {L.priceName}
          </label>
          <input id="pnm" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
        </div>
        <div className="field field-kind">
          <label className="mono label" htmlFor="pt">
            {L.priceTarget}
          </label>
          <input id="pt" inputMode="numeric" value={target} onChange={(e) => setTarget(e.target.value)} />
        </div>
        <div className="field-action">
          <button className="btn btn-primary" type="submit" disabled={!/^https?:\/\//.test(url.trim())}>
            {L.addPrice}
          </button>
        </div>
      </form>
      <ul className="lines">
        {items && items.length === 0 && <li className="empty">{L.priceEmpty}</li>}
        {items?.map((p) => (
          <li key={p.id} className="line line-flat">
            <div className="line-main">
              <span>{p.name}</span>
              <span className="line-meta mono">
                {p.domain} · {p.lastPriceMinor == null ? L.notChecked : `${won(p.lastPriceMinor, p.currency)}${p.lastOkAt ? ` (${md(p.lastOkAt.slice(0, 10))})` : ''}`}
                {p.stale ? ` · ${L.stale}` : ''}
                {p.targetMinor != null ? ` · ${L.priceTarget} ${won(p.targetMinor, p.currency)}` : ''}
                {p.targetReached && !p.stale ? ` · ${L.reached}` : p.lastBelowTarget ? ` · ${L.reachedStale}` : ''}
                {p.totalMinor != null ? ` · ${L.total} ${won(p.totalMinor, p.currency)}` : p.lastPriceMinor != null ? ` · ${L.shipUnknown}` : ''}
                {p.estimatedCheckDay ? ` · ${L.nextCheck(md(p.estimatedCheckDay))}` : ''}
                {p.lastResult && !['ok', 'not_modified', 'manual'].includes(p.lastResult) ? ` · ${L.blocked}` : ''}
                {p.status === 'paused' ? ` · ${L.pause}` : ''}
              </span>
            </div>
            <div className="line-actions">
              <input className="select-sm" inputMode="numeric" aria-label={L.manualPrice} value={manual[p.id] ?? ''} onChange={(e) => setManual({ ...manual, [p.id]: e.target.value.replace(/\D/g, '') })} />
              <button className="btn btn-sm" type="button" disabled={!manual[p.id]} onClick={() => void call(`/api/price-watch/${p.id}/observe`, 'POST', { priceMinor: Number(manual[p.id]) })}>
                {L.manualPrice}
              </button>
              <button
                className="btn btn-sm"
                type="button"
                onClick={() =>
                  void api<{ result: string }>(`/api/price-watch/${p.id}/check`, { method: 'POST' })
                    .then((r) => (setNote?.(r.result), load()))
                    .catch(fail)
                }
              >
                {L.checkNow}
              </button>
              <button className="btn btn-sm" type="button" onClick={() => void call(`/api/price-watch/${p.id}`, 'PATCH', { status: p.status === 'active' ? 'paused' : 'active' })}>
                {p.status === 'active' ? L.pause : L.resume}
              </button>
              <button className="btn btn-sm" type="button" onClick={() => void call(`/api/price-watch/${p.id}`, 'DELETE')}>
                {L.remove}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

// ---------------- 설정·메일·내보내기·삭제 ----------------
function SettingsTab({ fail, setNote }: TabProps) {
  const [prefs, setPrefs] = useState<LifePrefsDto | null>(null);
  const [mail, setMail] = useState<MailStatusDto | null>(null);
  const [scope, setScope] = useState<'all' | 'email' | null>(null);
  const [confirm, setConfirm] = useState('');
  useEffect(() => {
    api<LifePrefsDto>('/api/life/prefs').then(setPrefs).catch(fail);
    api<MailStatusDto>('/api/mail/status').then(setMail).catch(fail);
  }, [fail]);
  if (!prefs) return null;
  const num = (k: keyof LifePrefsDto, v: string) => setPrefs({ ...prefs, [k]: Number(v.replace(/\D/g, '')) || 0 });
  const save = async () => {
    try {
      setPrefs(await api<LifePrefsDto>('/api/life/prefs', { method: 'PUT', body: prefs }));
      setNote?.(L.saved);
    } catch (e) {
      fail(e);
    }
  };
  const exportJson = async () => {
    try {
      const data = await api<unknown>('/api/life/export');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      a.download = `rang-life-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) {
      fail(e);
    }
  };
  const word = scope === 'all' ? L.deleteAll : L.deleteMail;
  const del = async () => {
    try {
      await api('/api/life/delete', { method: 'POST', body: { scope, confirm } });
      setScope(null);
      setConfirm('');
      setNote?.(L.deleted);
    } catch (e) {
      fail(e);
    }
  };
  return (
    <>
      <section className="section">
        <label className="mono label">
          <input type="checkbox" checked={prefs.kakaoDetail} onChange={(e) => setPrefs({ ...prefs, kakaoDetail: e.target.checked })} /> {L.prefsKakao}
        </label>
        <p className="note">{L.prefsKakaoNote}</p>
        <div className="add-row">
          {(
            [
              ['scanHour', L.prefsScanHour],
              ['priceMaxItems', L.prefsPriceMax],
              ['priceDailyFetches', L.prefsPriceDaily],
              ['rawRetentionDays', L.prefsRetention],
            ] as const
          ).map(([k, lab]) => (
            <div key={k} className="field field-kind">
              <label className="mono label" htmlFor={`lp-${k}`}>
                {lab}
              </label>
              <input id={`lp-${k}`} inputMode="numeric" value={String(prefs[k])} onChange={(e) => num(k, e.target.value)} />
            </div>
          ))}
        </div>
        <div className="actions">
          <button className="btn btn-primary" type="button" onClick={() => void save()}>
            {L.prefsSave}
          </button>
        </div>
      </section>
      <section className="section" id="mail">
        <h2 className="section-title mono">{L.mailTitle}</h2>
        {mail && <p className="note">{mail.reason}</p>}
      </section>
      <section className="section">
        <div className="actions">
          <button className="btn" type="button" onClick={() => void exportJson()}>
            {L.exportBtn}
          </button>
          <button className="btn" type="button" onClick={() => setScope('email')}>
            {L.deleteMail}
          </button>
          <button className="btn" type="button" onClick={() => setScope('all')}>
            {L.deleteAll}
          </button>
        </div>
        {scope && (
          <div className="card" role="group" aria-label={word}>
            <p>{L.deleteAsk(word)}</p>
            <input className="line-input" value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-label={word} />
            <div className="actions">
              <button className="btn btn-primary" type="button" disabled={confirm !== word} onClick={() => void del()}>
                {L.yes}
              </button>
              <button className="btn" type="button" onClick={() => setScope(null)}>
                {L.no}
              </button>
            </div>
          </div>
        )}
      </section>
    </>
  );
}
