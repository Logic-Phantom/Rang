// 생활(랭 4.0): Inbox(확인 후 저장) · 다가오는 일 · 생활 장부 · 사람·날짜 · 가격 감시 · 설정.
// 원본 파일은 서버에 보내지 않는다: 이미지는 브라우저에서 줄여 한 장만, .eml·.txt 는 글자만 보낸다.
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  DATE_KINDS,
  DATE_KIND_LABEL,
  FIELD_LABEL,
  FIELD_SOURCE_LABEL,
  INBOX_KINDS,
  INBOX_KIND_LABEL,
  LIFE_KINDS,
  LIFE_KIND_LABEL,
  RECORD_STATES,
  RECORD_STATE_LABEL,
  RELATIONSHIP_LABEL,
  INBOX_TO_LIFE,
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
  type RecordState,
  type RelationshipType,
  type UpcomingDto,
} from '@shared/life';
import { parseEml } from '@shared/eml';
import { COPY } from '@/copy';
import { api, ApiError } from '@/lib/api';
import { PageHead } from './PageHead';

const RelationPanel = lazy(() => import('./RelationPanel').then((m) => ({ default: m.RelationPanel })));
/** 장부·사람·가격 감시 줄에 붙는 관계 보기(눌러야 불러온다) */
function Rel({ type, id, name }: { type: 'life' | 'person' | 'price'; id: string; name: string }) {
  const [open, setOpen] = useState(false);
  return open ? (
    <div className="rel-slot">
      <Suspense fallback={<p className="mono note">{COPY.relations.loading}</p>}>
        <RelationPanel type={type} id={id} onClose={() => setOpen(false)} />
      </Suspense>
    </div>
  ) : (
    <button className="btn btn-sm" type="button" aria-label={COPY.relations.openOf(name)} onClick={() => setOpen(true)}>
      {COPY.relations.open}
    </button>
  );
}

type Tab = keyof typeof COPY.life.tabs;
type Target = keyof typeof COPY.life.targets;
const L = COPY.life;
interface MultiPlanItem {
  target: string;
  linkKey: string;
  existing: string | null;
  willRun: boolean;
  needsApproval: boolean;
  problem: string | null;
  effect: string;
}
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
  const [ocr, setOcr] = useState<{ state: 'running' | 'review' | 'failed'; progress: number; text: string; message?: string; file?: File; hash?: string; confidence?: number } | null>(null);
  const ocrAbort = useRef<AbortController | null>(null);
  const runOcr = async (f: File, fileHash: string) => {
    const ac = new AbortController();
    ocrAbort.current = ac;
    setOcr({ state: 'running', progress: 0, text: '', file: f, hash: fileHash });
    try {
      const { ocrImage } = await import('@/lib/ocr');
      const r = await ocrImage(f, { signal: ac.signal, onProgress: (p) => setOcr((o) => (o ? { ...o, progress: p } : o)) });
      setOcr({ state: 'review', progress: 1, text: r.text, confidence: r.confidence, file: f, hash: fileHash });
    } catch (err) {
      setOcr({ state: 'failed', progress: 0, text: '', message: (err as Error).message, file: f, hash: fileHash });
    }
  };
  const sendOcr = () => {
    if (!ocr?.text.trim()) return;
    void send({ type: 'image', text: ocr.text.trim(), fileHash: ocr.hash, fileName: ocr.file?.name.slice(0, 200) });
    setOcr(null);
  };
  // 기기 OCR 을 못 쓸 때만, 사용자가 고르면 기존 서버 AI 읽기(이미지 전송)
  const sendToServer = async () => {
    if (!ocr?.file) return;
    const img = await shrinkImage(ocr.file);
    void send({ type: 'image', imageBase64: img.base64, imageMime: img.mime, fileHash: ocr.hash, fileName: ocr.file.name.slice(0, 200) });
    setOcr(null);
  };
  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try {
      const buf = await f.arrayBuffer();
      const fileHash = await sha256(buf);
      if (/^image\/(jpeg|png|webp)$/.test(f.type)) {
        // R45-01: 기기 안에서 글자를 읽고 → 사용자가 확인·수정 → 글자만 보낸다(사진은 올리지 않음)
        return void runOcr(f, fileHash);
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
        {ocr && (
          <div className="card" role="group" aria-label={L.ocrTitle} aria-busy={ocr.state === 'running'}>
            {ocr.state === 'running' && (
              <div className="actions">
                <span className="mono" role="status">
                  {L.ocrRunning(Math.round(ocr.progress * 100))}
                </span>
                <button className="btn btn-sm" type="button" onClick={() => ocrAbort.current?.abort()}>
                  {L.ocrCancel}
                </button>
              </div>
            )}
            {ocr.state === 'review' && (
              <>
                <div className="field">
                  <label className="mono label" htmlFor="ocr-text">
                    {L.ocrReview(ocr.confidence ?? 0)}
                  </label>
                  <textarea id="ocr-text" rows={6} value={ocr.text} onChange={(e) => setOcr({ ...ocr, text: e.target.value })} maxLength={50_000} />
                </div>
                <div className="actions">
                  <button className="btn btn-primary" type="button" onClick={sendOcr} disabled={busy || !ocr.text.trim()}>
                    {L.ocrSave}
                  </button>
                  <button className="btn" type="button" onClick={() => setOcr(null)}>
                    {L.no}
                  </button>
                </div>
              </>
            )}
            {ocr.state === 'failed' && (
              <>
                <p className="note" role="alert">
                  {ocr.message}
                </p>
                <div className="actions">
                  <button className="btn" type="button" onClick={() => void sendToServer()}>
                    {L.ocrServer}
                  </button>
                  <button className="btn" type="button" onClick={() => setOcr(null)}>
                    {L.no}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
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
  const [picked, setPicked] = useState<Target[]>([targetsFor(item.kind)[0]!]);
  const [plan, setPlan] = useState<MultiPlanItem[] | null>(null);
  const [lifeKind, setLifeKind] = useState<LifeKind>(INBOX_TO_LIFE[item.kind] ?? 'subscription');
  const [relationship, setRelationship] = useState<RelationshipType>('friend');
  const [confirming, setConfirming] = useState(false);
  const setVal = (i: number, v: string) => setFields((fs) => fs.map((f, j) => (j === i ? { ...f, value: f.key === 'amount' || f.key === 'targetPrice' ? (v === '' ? null : Number(v.replace(/[^\d]/g, '')) || null) : v || null, source: 'user', confidence: 'verified' } : f)));
  // R45-01: 여러 목적지를 고르고 → 미리보기(선택별 결과·필요한 승인) → 저장. 다중 등록이 꺼져 있으면(404) 하나만 기존 방식으로
  const selections = () => picked.map((t) => ({ target: t, fields, ...(t === 'life' ? { lifeKind } : {}), ...(t === 'date' ? { relationship } : {}) }));
  const toggle = (t: Target) => {
    setPlan(null);
    setPicked((ps) => (ps.includes(t) ? ps.filter((x) => x !== t) : [...ps, t]));
  };
  const preview = async () => {
    try {
      setPlan(await api<MultiPlanItem[]>(`/api/inbox/${item.id}/multi/preview`, { method: 'POST', body: { selections: selections() } }));
    } catch (e) {
      if (e instanceof ApiError && e.status === 404 && picked.length === 1) return void convertOne(picked[0]!);
      fail(e);
    }
  };
  const convertOne = async (target: Target) => {
    try {
      const r = await api<{ message: string }>(`/api/inbox/${item.id}/convert`, { method: 'POST', body: selections().find((x) => x.target === target) });
      done(r.message);
    } catch (e) {
      fail(e);
    }
  };
  const convert = async () => {
    try {
      const r = await api<{ items: { target: Target; status: string; message: string }[] }>(`/api/inbox/${item.id}/multi`, { method: 'POST', body: { selections: selections() } });
      done(r.items.map((x) => `${L.targets[x.target]}: ${x.message}`).join(' · '));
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
            setPicked([targetsFor(k)[0]!]);
            setPlan(null);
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
        <fieldset className="field field-kind">
          <legend className="mono label">{L.saveTo}</legend>
          {(Object.keys(L.targets) as Target[]).map((t) => (
            <label key={t} className="check">
              <input type="checkbox" checked={picked.includes(t)} onChange={() => toggle(t)} />
              <span className="box" aria-hidden="true" />
              {L.targets[t]}
            </label>
          ))}
        </fieldset>
        {picked.includes('life') && (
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
        {picked.includes('date') && (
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
      {plan && (
        <ul className="lines" aria-label={L.multiPreview}>
          {plan.map((p) => (
            <li key={p.linkKey} className="line line-flat">
              <div className="line-main">
                <span>{L.targets[p.target as Target]}</span>
                <span className="line-meta mono" data-state={p.problem ? 'failed' : p.needsApproval ? 'waiting' : 'ok'}>
                  {p.problem ?? (p.existing === 'done' || p.existing === 'awaiting_approval' ? L.multiAlready : p.effect)}
                </span>
                {p.needsApproval && !p.problem && <span className="note">{L.multiApproval}</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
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
          {plan ? (
            <button className="btn btn-primary" type="button" onClick={() => void convert()} disabled={!plan.some((p) => p.willRun)}>
              {L.convert}
            </button>
          ) : (
            <button className="btn btn-primary" type="button" onClick={() => void preview()} disabled={!picked.length || (item.status === 'failed' && !fields.length)}>
              {L.multiPreview}
            </button>
          )}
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
  const [ended, setEnded] = useState(false);
  const load = useCallback(() => {
    api<LifeRecordDto[]>(`/api/life/records?all=${ended ? 1 : 0}${kind ? `&kind=${kind}` : ''}`)
      .then(setItems)
      .catch(fail);
  }, [kind, ended, fail]);
  useEffect(load, [load]);
  const end = async (r: LifeRecordDto) => {
    try {
      await api(`/api/life/records/${r.id}`, { method: 'PATCH', body: { status: 'ended' } });
      load();
    } catch (e) {
      fail(e);
    }
  };
  const setState = async (r: LifeRecordDto, recordState: RecordState) => {
    try {
      await api(`/api/life/records/${r.id}`, { method: 'PATCH', body: { recordState } });
      load();
    } catch (e) {
      fail(e);
    }
  };
  // R45-01 반품 처리: 이 원본에서 만든 알림만 정리. 보증·가격 감시는 물어본다
  const [ret, setRet] = useState<{ id: string; reminders: number; warranty: boolean; price: boolean } | null>(null);
  const [keepW, setKeepW] = useState(true);
  const [keepP, setKeepP] = useState(false);
  const [retMsg, setRetMsg] = useState<string | null>(null);
  const askReturn = async (r: LifeRecordDto) => {
    try {
      const p = await api<{ reminders: unknown[]; ask: { warranty: boolean; priceWatchId: string | null } }>(`/api/life/records/${r.id}/return`);
      setRet({ id: r.id, reminders: p.reminders.length, warranty: p.ask.warranty, price: !!p.ask.priceWatchId });
      setRetMsg(null);
    } catch (e) {
      fail(e);
    }
  };
  const doReturn = async () => {
    if (!ret) return;
    try {
      const r = await api<{ remindersCancelled: number }>(`/api/life/records/${ret.id}/return`, { method: 'POST', body: { keepWarranty: ret.warranty && keepW, keepPriceWatch: ret.price && keepP } });
      setRetMsg(L.returned(r.remindersCancelled));
      setRet(null);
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
      <label className="check">
        <input type="checkbox" checked={ended} onChange={(e) => setEnded(e.target.checked)} />
        <span className="box" aria-hidden="true" />
        {L.showEnded}
      </label>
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
              {(r.kind === 'purchase' || r.kind === 'subscription') && (
                <select className="select-sm" aria-label={L.recordState(r.name)} value={r.recordState} onChange={(e) => void setState(r, e.target.value as RecordState)}>
                  {RECORD_STATES.map((s) => (
                    <option key={s} value={s}>
                      {RECORD_STATE_LABEL[s]}
                    </option>
                  ))}
                </select>
              )}
              {r.dates.returnDeadline && (
                <button className="btn btn-sm" type="button" onClick={() => void askReturn(r)}>
                  {L.returnDone}
                </button>
              )}
              <button className="btn btn-sm" type="button" onClick={() => void end(r)}>
                {L.end}
              </button>
            </div>
            <Rel type="life" id={r.id} name={r.name} />
            {ret?.id === r.id && (
              <div className="card" role="group" aria-label={L.returnDone}>
                <p className="note">{L.returnPlan(ret.reminders)}</p>
                {ret.warranty && (
                  <label className="check">
                    <input type="checkbox" checked={keepW} onChange={(e) => setKeepW(e.target.checked)} />
                    <span className="box" aria-hidden="true" />
                    {L.keepWarranty}
                  </label>
                )}
                {ret.price && (
                  <label className="check">
                    <input type="checkbox" checked={keepP} onChange={(e) => setKeepP(e.target.checked)} />
                    <span className="box" aria-hidden="true" />
                    {L.keepPrice}
                  </label>
                )}
                <div className="actions">
                  <button className="btn btn-primary" type="button" onClick={() => void doReturn()}>
                    {L.returnDone}
                  </button>
                  <button className="btn" type="button" onClick={() => setRet(null)}>
                    {L.no}
                  </button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
      {retMsg && (
        <p className="note" role="status">
          {retMsg}
        </p>
      )}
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
            <Rel type="person" id={p.id} name={p.displayName} />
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
            <Rel type="price" id={p.id} name={p.name} />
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
