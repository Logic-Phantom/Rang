// 운영(D-67): 액션 인박스 · 자동화 건강검진 · 결정과 약속 · 주간 검토.
// 내용을 가리는 일은 서버가 한다. 여기서는 받은 것만 그린다. 누르지 않은 항목의 상태는 바꾸지 않는다.
import { useCallback, useEffect, useState } from 'react';
import {
  COMMITMENT_STATUS_LABEL,
  DECISION_STATUS_LABEL,
  HEALTH_LABEL,
  HEALTH_PROBLEMS,
  IMPORTANCE_LABEL,
  IMPORTANCES,
  INBOX_STATE_LABEL,
  INBOX_TABS,
  recordStatusLabel,
  type HealthRow,
  type HealthView,
  type Importance,
  type InboxAction,
  type InboxItemView,
  type InboxTab,
  type InboxView,
  type RecordDraft,
  type RecordFields,
  type RecordHistoryView,
  type RecordKind,
  type RecordStatus,
  type RecordView,
  type ReviewBucket,
} from '@shared/ops';
import { HEALTH_STATE_LABEL, type DiagnosticsDto } from '@shared/types';
import { COPY } from '@/copy';
import { api } from '@/lib/api';
import { linkHandler } from '@/lib/router';
import { Segmented } from './controls';
import { PageHead } from './PageHead';

const T = COPY.ops;
type Tab = keyof typeof T.tabs;
const TABS = Object.keys(T.tabs) as Tab[];
const tabOfHash = (hash: string): Tab => TABS.find((t) => `#${t}` === hash) ?? 'inbox';
const kst = (iso: string) => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString();
const hm = (iso: string) => kst(iso).slice(5, 16).replace('-', '/').replace('T', ' ');
const join = (...parts: (string | null | false | undefined)[]) => parts.filter(Boolean).join(' · ');

export function OpsPage() {
  const [tab, setTab] = useState<Tab>(() => tabOfHash(location.hash));
  useEffect(() => {
    const sync = () => setTab(tabOfHash(location.hash));
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  const go = (t: Tab) => {
    setTab(t);
    history.replaceState(null, '', `/ops#${t}`);
  };
  return (
    <main className="page">
      <div className="page-inner">
        <PageHead title={T.title} lead={T.lead} />
        <div className="tabs mono" role="tablist" aria-label={T.title}>
          {TABS.map((t) => (
            <button key={t} role="tab" type="button" aria-selected={tab === t} onClick={() => go(t)}>
              {T.tabs[t]}
            </button>
          ))}
        </div>
        <div role="tabpanel" aria-label={T.tabs[tab]}>
          {tab === 'inbox' && <Inbox go={go} />}
          {tab === 'health' && <Health />}
          {tab === 'records' && <Records />}
          {tab === 'review' && <Review />}
        </div>
      </div>
    </main>
  );
}

function ErrorLine({ text }: { text: string }) {
  return text ? (
    <p className="alert-line" role="alert">
      <span className="mono">!</span> {text}
    </p>
  ) : null;
}
/** 처음 불러오기: 기다리는 중이거나, 실패해서 다시 시도할 수 있는 상태 */
function Loading({ error, retry }: { error: string; retry: () => void }) {
  if (!error) return <p className="mono note">{T.loading}</p>;
  return (
    <div className="ops-gap">
      <ErrorLine text={error} />
      <button type="button" className="btn btn-sm" onClick={retry}>
        {T.retry}
      </button>
    </div>
  );
}

// ---------------- 인박스 ----------------
const SNOOZES = {
  m30: () => new Date(Date.now() + 30 * 60_000),
  // 한국 시각 다음 날 09:00
  tomorrow: () => new Date(Date.parse(`${kst(new Date(Date.now() + 86_400_000).toISOString()).slice(0, 10)}T00:00:00Z`)),
  week: () => new Date(Date.now() + 7 * 86_400_000),
};

function Inbox({ go }: { go: (t: Tab) => void }) {
  const I = T.inbox;
  const [tab, setTab] = useState<InboxTab>('action');
  const [d, setD] = useState<InboxView | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    let live = true;
    api<InboxView>(`/api/ops/inbox?tab=${tab}`)
      .then((v) => {
        if (!live) return;
        setD(v);
        setError('');
      })
      .catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
    };
  }, [tab]);
  useEffect(load, [load]);
  const act = async (id: string, body: { action: InboxAction; until?: string; importance?: Importance | null }) => {
    setError('');
    try {
      const item = await api<InboxItemView>(`/api/ops/inbox/${id}`, { method: 'POST', body });
      // 읽음 표시는 펼친 카드를 그대로 두고 그 줄만 바꾼다
      if (body.action === 'read') setD((v) => v && { ...v, items: v.items.map((x) => (x.id === id ? item : x)), counts: { ...v.counts, unread: Math.max(0, v.counts.unread - 1) } });
      else load();
    } catch (e) {
      setError((e as Error).message);
      load();
    }
  };
  if (!d) return <Loading error={error} retry={load} />;
  return (
    <>
      <div className="ops-gap">
        <Segmented name="ops-inbox" label={I.filter} value={tab} options={INBOX_TABS.map((t): [InboxTab, string] => [t, `${I.tabs[t]} ${d.counts[t]}`])} onChange={setTab} />
        <ErrorLine text={error} />
        {d.waitingCaptures > 0 && (
          <p className="note">
            {I.waiting(d.waitingCaptures)}{' '}
            <a href="/tasks" onClick={linkHandler}>
              {I.toTasks}
            </a>
          </p>
        )}
      </div>
      {d.tab === tab && !d.items.length && <p className="note ops-empty">{I.empty[tab]}</p>}
      <ul className="lines" aria-busy={d.tab !== tab}>
        {d.items.map((x) => (
          <InboxCard key={x.id} x={x} act={act} go={go} />
        ))}
      </ul>
      <section className="section" aria-label={I.sources}>
        <h2 className="section-title">{I.sources}</h2>
        <ul className="lines">
          {d.sources.map((s) => (
            <li key={s.key} className="line line-flat">
              <div className="line-main">
                <span>{s.label}</span>
                {s.detail && <span className="note">{s.detail}</span>}
              </div>
              <div className="line-actions">
                <span className="tag">{I.sourceState[s.state]}</span>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function InboxCard({ x, act, go }: { x: InboxItemView; act: (id: string, b: { action: InboxAction; until?: string; importance?: Importance | null }) => Promise<void>; go: (t: Tab) => void }) {
  const I = T.inbox;
  const [snoozing, setSnoozing] = useState(false);
  const [busy, setBusy] = useState(false);
  const closed = x.state === 'completed' || x.state === 'dismissed' || x.state === 'closed';
  const run = async (b: Parameters<typeof act>[1]) => {
    setBusy(true);
    await act(x.id, b);
    setBusy(false);
    setSnoozing(false);
  };
  const button = (label: string, b: Parameters<typeof act>[1]) => (
    <button type="button" className="btn btn-sm" disabled={busy} aria-label={`${label}: ${x.title}`} onClick={() => void run(b)}>
      {label}
    </button>
  );
  const opsTab = x.href.startsWith('/ops#') ? tabOfHash(x.href.slice(4)) : null;
  return (
    <li className="line ops-card" data-unread={x.unread}>
      <details
        onToggle={(e) => {
          if (e.currentTarget.open && x.unread) void act(x.id, { action: 'read' });
        }}
      >
        <summary>
          <span className="line-main">
            {x.unread && <span className="tag">{I.unread}</span>} {x.title}
          </span>
          <span className="line-meta mono">
            {join(IMPORTANCE_LABEL[x.importance], x.kindLabel, INBOX_STATE_LABEL[x.state], x.overdue ? I.overdue : null, x.dueAt && I.due(hm(x.dueAt)), x.state === 'snoozed' && x.snoozeUntil && I.until(hm(x.snoozeUntil)), x.occurrences > 1 && I.times(x.occurrences), x.stale === 'old' && I.old, x.stale === 'source_gone' && I.gone)}
          </span>
        </summary>
        <div className="line-detail">
          {x.summary && <p className="note pre">{x.summary}</p>}
          <p className="mono note">{join(I.detected(hm(x.detectedAt)), I.why(x.importanceWhy), x.sensitivity === 'private' && I.private)}</p>
          <label className="ops-inline">
            <span className="note">{I.importance}</span>
            <select className="line-input" value={x.importanceSet ? x.importance : ''} disabled={busy} onChange={(e) => void run({ action: 'importance', importance: (e.target.value || null) as Importance | null })}>
              <option value="">{I.auto}</option>
              {IMPORTANCES.map((v) => (
                <option key={v} value={v}>
                  {IMPORTANCE_LABEL[v]}
                </option>
              ))}
            </select>
          </label>
          {x.history.length > 0 && (
            <ul className="timeline mono">
              {x.history.map((h, i) => (
                <li key={i}>
                  <time>{hm(h.at)}</time>
                  {h.actor === 'user' ? I.user : I.system} {INBOX_STATE_LABEL[h.from]} → {INBOX_STATE_LABEL[h.to]}
                </li>
              ))}
            </ul>
          )}
        </div>
      </details>
      <div className="line-actions ops-actions">
        {snoozing ? (
          <>
            <span className="note">{I.snoozeLabel}</span>
            {(Object.keys(SNOOZES) as (keyof typeof SNOOZES)[]).map((k) => (
              <button key={k} type="button" className="btn btn-sm" disabled={busy} onClick={() => void run({ action: 'snooze', until: SNOOZES[k]().toISOString() })}>
                {I.snoozes[k]}
              </button>
            ))}
            <button type="button" className="btn btn-text btn-sm" onClick={() => setSnoozing(false)}>
              {I.cancel}
            </button>
          </>
        ) : closed ? (
          button(I.reopen, { action: 'reopen' })
        ) : (
          <>
            {button(I.complete, { action: 'complete' })}
            {x.state !== 'in_progress' && button(I.start, { action: 'start' })}
            <button type="button" className="btn btn-sm" disabled={busy} aria-label={`${I.snooze}: ${x.title}`} onClick={() => setSnoozing(true)}>
              {I.snooze}
            </button>
            {button(I.dismiss, { action: 'dismiss' })}
          </>
        )}
        {!snoozing && x.stale !== 'source_gone' && (
          <a
            className="btn btn-text btn-sm"
            href={x.href}
            onClick={(e) => {
              if (!opsTab) return linkHandler(e);
              e.preventDefault();
              go(opsTab);
            }}
          >
            {I.open}
          </a>
        )}
        {!snoozing && x.sourceUrl && (
          <a className="btn btn-text btn-sm" href={x.sourceUrl} target="_blank" rel="noreferrer noopener">
            {I.source}
          </a>
        )}
      </div>
    </li>
  );
}

// ---------------- 건강검진 ----------------
// 새 문구는 첫 화면에 실리지 않게 이 파일에 둔다(첫 화면 JS 120KB)
const SYS = {
  title: '랭의 연결 상태',
  line: (label: string, t: string, issues: number) => `${label}. ${issues ? `확인할 항목 ${issues}개. ` : ''}${t} 점검`,
  never: '아직 점검하지 않았습니다.',
  link: '설정에서 자세히 보기',
};
function Health() {
  const H = T.health;
  const [d, setD] = useState<HealthView | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const read = useCallback((check: boolean) => {
    setBusy(check);
    setError('');
    api<HealthView>(check ? '/api/ops/health/check' : '/api/ops/health', { method: check ? 'POST' : 'GET' })
      .then(setD)
      .catch((e) => setError((e as Error).message))
      .finally(() => setBusy(false));
  }, []);
  useEffect(() => read(false), [read]);
  // 연결 점검은 설정 화면에 있는 것을 그대로 쓴다. 여기에는 요약과 문제만 보인다
  const [sys, setSys] = useState<DiagnosticsDto | null>(null);
  useEffect(() => {
    api<DiagnosticsDto | null>('/api/diagnostics')
      .then(setSys)
      .catch(() => undefined);
  }, []);
  const issues = sys?.checks.filter((c) => c.state === 'error' || c.state === 'degraded' || c.state === 'disconnected') ?? [];
  if (!d) return <Loading error={error} retry={() => read(false)} />;
  const bad = (r: HealthRow) => HEALTH_PROBLEMS.includes(r.state);
  const line = (r: HealthRow) => (
    <li key={r.key} className="line line-flat">
      <div className="line-main">
        <span>{r.label}</span>
        <span className="note">{r.reason}</span>
        {r.suggestion && <span className="note">{r.suggestion}</span>}
        <span className="line-meta mono">{join(r.lastRunAt && H.lastRun(hm(r.lastRunAt)), r.outputAt && H.output(hm(r.outputAt)), r.schedule && H.schedule(r.schedule))}</span>
      </div>
      <div className="line-actions">
        {r.sourceUrl && (
          <a className="btn btn-text btn-sm" href={r.sourceUrl} target="_blank" rel="noreferrer noopener" aria-label={`${H.log}: ${r.label}`}>
            {H.log}
          </a>
        )}
        <span className="tag" data-warn={bad(r)}>
          {HEALTH_LABEL[r.state]}
        </span>
      </div>
    </li>
  );
  const problems = d.rows.filter(bad);
  return (
    <>
      <div className="ops-gap">
        <p className="note">{H.lead}</p>
        <div className="actions">
          <button type="button" className="btn" disabled={busy} onClick={() => read(true)}>
            {busy ? H.checking : H.check}
          </button>
          <span className="mono note">{d.checkedAt ? H.checked(hm(d.checkedAt)) : ''}</span>
        </div>
        <ErrorLine text={error} />
        {!d.checkedAt && <p className="note">{H.never}</p>}
      </div>
      {d.checkedAt && (
        <>
          <section className="section" aria-label={H.problems}>
            <h2 className="section-title">
              {H.problems}
              <span className="mono">{problems.length}</span>
            </h2>
            {problems.length ? <ul className="lines">{problems.map(line)}</ul> : <p className="note ops-empty">{H.none}</p>}
          </section>
          <section className="section" aria-label={H.rest}>
            <h2 className="section-title">{H.rest}</h2>
            <ul className="lines">{d.rows.filter((r) => !bad(r)).map(line)}</ul>
          </section>
        </>
      )}
      <section className="section" aria-label={SYS.title}>
        <h2 className="section-title">{SYS.title}</h2>
        <p className="note ops-empty">{sys ? SYS.line(HEALTH_STATE_LABEL[sys.overall], hm(sys.at), issues.length) : SYS.never}</p>
        {issues.length > 0 && (
          <ul className="lines">
            {issues.map((c) => (
              <li key={c.key} className="line line-flat">
                <div className="line-main">
                  <span>{c.label}</span>
                  <span className="note">{c.detail}</span>
                </div>
                <div className="line-actions">
                  <span className="tag">{HEALTH_STATE_LABEL[c.state]}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="actions">
          <a className="btn" href="/settings#system" onClick={linkHandler}>
            {SYS.link}
          </a>
        </div>
      </section>
      <section className="section" aria-label={H.summary}>
        <h2 className="section-title">{H.summary}</h2>
        <p className="note ops-empty">{d.summaryLink.reason}</p>
      </section>
    </>
  );
}

// ---------------- 결정·약속 ----------------
type FormValue = RecordFields & { kind: RecordKind; status: RecordStatus; dueDate: string; reviewDate: string; private: boolean; replaces: string };
const BLANK: RecordFields = { title: '', content: '', reason: '', project: '', reviewCondition: '', result: '' };
const FIELD_KEYS = Object.keys(BLANK) as (keyof RecordFields)[];
const LIMIT: Record<keyof RecordFields, number> = { title: 160, content: 2000, reason: 1000, project: 120, reviewCondition: 500, result: 1000 };
const CLOSED: readonly RecordStatus[] = ['done', 'cancelled', 'superseded'];
const pathOf = (r: Pick<RecordView, 'kind' | 'id'>) => `/api/ops/records/${r.kind}/${r.id}`;
const bodyOf = (v: FormValue) => ({ ...Object.fromEntries(FIELD_KEYS.map((k) => [k, v[k]])), status: v.status, ...(v.kind === 'commitment' ? { dueDate: v.dueDate || null } : {}), reviewDate: v.reviewDate || null, sensitivity: v.private ? 'private' : 'normal' });

function useRecords() {
  const [list, setList] = useState<RecordView[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    api<RecordView[]>('/api/ops/records')
      .then((v) => {
        setList(v);
        setError('');
      })
      .catch((e) => setError((e as Error).message));
  }, []);
  useEffect(load, [load]);
  return { list, error, setError, load };
}

function RecordForm({ value, set, isNew, decisions }: { value: FormValue; set: (v: FormValue) => void; isNew: boolean; decisions: RecordView[] }) {
  const R = T.records;
  const shown = FIELD_KEYS.filter((k) => (k === 'reason' || k === 'reviewCondition' ? value.kind === 'decision' : k === 'result' ? value.kind === 'commitment' && !isNew : true));
  const statuses = Object.entries(value.kind === 'decision' ? DECISION_STATUS_LABEL : COMMITMENT_STATUS_LABEL).filter(([s]) => s !== 'superseded' && !(isNew && CLOSED.includes(s as RecordStatus)));
  return (
    <div className="ops-form">
      {isNew && <Segmented name="rec-kind" label={R.kind} value={value.kind} options={Object.entries(R.kinds) as [RecordKind, string][]} onChange={(kind) => set({ ...value, kind, status: kind === 'decision' ? 'decided' : 'planned', replaces: '' })} />}
      {shown.map((k) => (
        <div className="field" key={k}>
          <label htmlFor={`rec-${k}`}>{R.fields[k]}</label>
          {k === 'title' || k === 'project' ? (
            <input id={`rec-${k}`} maxLength={LIMIT[k]} value={value[k]} onChange={(e) => set({ ...value, [k]: e.target.value })} />
          ) : (
            <textarea id={`rec-${k}`} rows={2} maxLength={LIMIT[k]} value={value[k]} onChange={(e) => set({ ...value, [k]: e.target.value })} />
          )}
        </div>
      ))}
      <div className="field">
        <label htmlFor="rec-status">{R.status}</label>
        <select id="rec-status" value={value.status} disabled={value.status === 'superseded'} onChange={(e) => set({ ...value, status: e.target.value as RecordStatus })}>
          {value.status === 'superseded' && <option value="superseded">{DECISION_STATUS_LABEL.superseded}</option>}
          {statuses.map(([s, label]) => (
            <option key={s} value={s}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {value.kind === 'commitment' && (
        <div className="field">
          <label htmlFor="rec-due">{R.dueDate}</label>
          <input id="rec-due" type="date" value={value.dueDate} onChange={(e) => set({ ...value, dueDate: e.target.value })} />
        </div>
      )}
      <div className="field">
        <label htmlFor="rec-review">{R.reviewDate}</label>
        <input id="rec-review" type="date" value={value.reviewDate} onChange={(e) => set({ ...value, reviewDate: e.target.value })} />
      </div>
      {isNew && value.kind === 'decision' && decisions.length > 0 && (
        <div className="field">
          <label htmlFor="rec-replaces">{R.replaces}</label>
          <select id="rec-replaces" value={value.replaces} onChange={(e) => set({ ...value, replaces: e.target.value })}>
            <option value="">{R.replacesNone}</option>
            {decisions.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </select>
        </div>
      )}
      <label className="check">
        <input type="checkbox" checked={value.private} onChange={(e) => set({ ...value, private: e.target.checked })} />
        <span className="box" aria-hidden="true" />
        <span>{R.private}</span>
      </label>
    </div>
  );
}

function Records() {
  const R = T.records;
  const { list, error, setError, load } = useRecords();
  const [text, setText] = useState('');
  const [draft, setDraft] = useState<RecordDraft | null>(null);
  const [form, setForm] = useState<FormValue | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    setMsg('');
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const makeDraft = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const d = await api<RecordDraft>('/api/ops/records/draft', { method: 'POST', body: { text } });
      setDraft(d);
      setForm({ ...BLANK, title: d.title, kind: d.kind, status: d.tentative ? 'candidate' : d.kind === 'decision' ? 'decided' : 'planned', dueDate: d.dueDate ?? '', reviewDate: d.reviewDate ?? '', private: d.sensitivity === 'private', replaces: '' });
    });
  };
  const save = () =>
    run(async () => {
      if (!form) return;
      await api('/api/ops/records', { method: 'POST', body: { kind: form.kind, confirmed: true, ...(form.replaces ? { replaces: form.replaces } : {}), ...bodyOf(form) } });
      setForm(null);
      setDraft(null);
      setText('');
      setMsg(R.saved);
      load();
    });
  const group = (title: string, rows: RecordView[]) =>
    rows.length > 0 && (
      <section className="section" aria-label={title}>
        <h2 className="section-title">
          {title}
          <span className="mono">{rows.length}</span>
        </h2>
        <ul className="lines">
          {rows.map((r) => (
            <RecordLine key={r.id} r={r} done={(m) => (setMsg(m), load())} />
          ))}
        </ul>
      </section>
    );
  return (
    <>
      <section className="section" aria-label={R.draftTitle}>
        <h2 className="section-title">{form ? R.confirmTitle : R.draftTitle}</h2>
        <ErrorLine text={error} />
        {msg && (
          <p className="mono note" role="status">
            {msg}
          </p>
        )}
        {!form ? (
          <form className="ops-form" onSubmit={makeDraft}>
            <div className="field">
              <label htmlFor="rec-text">{R.draftLabel}</label>
              <textarea id="rec-text" rows={2} maxLength={500} value={text} placeholder={R.draftPlaceholder} onChange={(e) => setText(e.target.value)} />
            </div>
            <div className="actions">
              <button type="submit" className="btn btn-primary" disabled={busy || text.trim().length < 2}>
                {R.draftButton}
              </button>
            </div>
          </form>
        ) : (
          <>
            <p className="note">{R.confirmLead}</p>
            {draft?.tentative && <p className="note">{R.tentative}</p>}
            {!draft?.dueDate && !draft?.reviewDate && <p className="note">{R.noDate}</p>}
            <RecordForm value={form} set={setForm} isNew decisions={(list ?? []).filter((r) => r.kind === 'decision' && r.status !== 'superseded')} />
            <div className="actions">
              <button type="button" className="btn btn-primary" disabled={busy || !form.title.trim()} onClick={() => void save()}>
                {busy ? R.saving : R.save}
              </button>
              <button type="button" className="btn" disabled={busy} onClick={() => setForm(null)}>
                {R.cancel}
              </button>
            </div>
          </>
        )}
      </section>
      {!list ? <Loading error="" retry={load} /> : !list.length && <p className="note ops-empty">{R.empty}</p>}
      {list && group(R.open, list.filter((r) => !CLOSED.includes(r.status)))}
      {list && group(R.closed, list.filter((r) => CLOSED.includes(r.status)))}
    </>
  );
}

const metaOf = (r: RecordView) => join(T.records.kinds[r.kind], recordStatusLabel(r.status), r.dueDate && T.records.due(r.dueDate), r.reviewDate && T.records.review(r.reviewDate), r.project);

function RecordLine({ r, done }: { r: RecordView; done: (msg: string) => void }) {
  const R = T.records;
  const [full, setFull] = useState<{ record: RecordView; history: RecordHistoryView[] } | null>(null);
  const [form, setForm] = useState<FormValue | null>(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const openIt = () => run(async () => setFull(full ? null : await api(pathOf(r))));
  const x = full?.record;
  const shown = (k: string, v: string | null | undefined) => (v ? (k === 'status' ? recordStatusLabel(v as RecordStatus) : k === 'sensitivity' ? R.sensitivity[v as 'normal' | 'private'] : v) : R.none);
  const label = (k: string) => ({ ...R.fields, ...R.before })[k as 'title'] ?? k;
  return (
    <li className="line">
      <div className="line-flat">
        <div className="line-main">
          <span>{x?.title ?? r.title}</span>
          <span className="line-meta mono">{metaOf(r)}</span>
        </div>
        <div className="line-actions">
          <button type="button" className="btn btn-text btn-sm" aria-expanded={!!full} aria-label={`${full ? R.close : R.view}: ${r.title}`} onClick={() => void openIt()}>
            {full ? R.close : R.view}
          </button>
        </div>
      </div>
      <ErrorLine text={error} />
      {x && !form && (
        <div className="line-detail">
          {FIELD_KEYS.filter((k) => k !== 'title' && x[k]).map((k) => (
            <p key={k} className="note pre">
              {R.fields[k]}: {x[k]}
            </p>
          ))}
          <p className="mono note">{R.history}</p>
          {full.history.length ? (
            <ul className="timeline mono">
              {full.history.map((h, i) => (
                <li key={i}>
                  <time>{hm(h.at)}</time>
                  {h.action} ({Object.entries(h.before).map(([k, v]) => `${label(k)} 이전 값: ${shown(k, v)}`).join(', ')})
                </li>
              ))}
            </ul>
          ) : (
            <p className="note">{R.noHistory}</p>
          )}
          {asking ? (
            <div className="line-actions ops-actions confirm">
              <span className="note">{R.removeConfirm}</span>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await api(pathOf(r), { method: 'DELETE' });
                    done(R.deleted);
                  })
                }
              >
                {R.removeYes}
              </button>
              <button type="button" className="btn btn-sm" onClick={() => setAsking(false)}>
                {R.cancel}
              </button>
            </div>
          ) : (
            <div className="line-actions ops-actions">
              <button type="button" className="btn btn-sm" onClick={() => setForm({ ...x, dueDate: x.dueDate ?? '', reviewDate: x.reviewDate ?? '', private: x.sensitivity === 'private', replaces: '' })}>
                {R.edit}
              </button>
              <button type="button" className="btn btn-sm" onClick={() => setAsking(true)}>
                {R.remove}
              </button>
            </div>
          )}
        </div>
      )}
      {x && form && (
        <div className="line-detail">
          <RecordForm value={form} set={setForm} isNew={false} decisions={[]} />
          <div className="actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !form.title.trim()}
              onClick={() =>
                void run(async () => {
                  const { status, ...rest } = bodyOf(form) as { status: RecordStatus };
                  await api(pathOf(r), { method: 'PATCH', body: { updatedAt: x.updatedAt, ...rest, ...(status !== x.status ? { status } : {}) } });
                  setForm(null);
                  setFull(null);
                  done(R.saved);
                })
              }
            >
              {R.save}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => setForm(null)}>
              {R.cancel}
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

// ---------------- 주간 검토 ----------------
function Review() {
  const V = T.review;
  const { list, error, setError, load } = useRecords();
  if (!list) return <Loading error={error} retry={load} />;
  // 여러 묶음에 해당하면 급한 쪽 한 곳에만 보인다
  const groups = (Object.keys(V.groups) as ReviewBucket[]).map((b, i, all) => ({ b, rows: list.filter((r) => r.buckets.includes(b) && !all.slice(0, i).some((p) => r.buckets.includes(p))) }));
  const change = async (r: RecordView, body: { status?: RecordStatus; dueDate?: string; reviewDate?: string | null }) => {
    try {
      await api(pathOf(r), { method: 'PATCH', body: { updatedAt: r.updatedAt, ...body } });
      setError('');
      load();
    } catch (e) {
      load();
      setError((e as Error).message);
    }
  };
  return (
    <>
      <div className="ops-gap">
        <p className="note">{V.lead}</p>
        <ErrorLine text={error} />
      </div>
      {groups.every((g) => !g.rows.length) && <p className="note ops-empty">{V.empty}</p>}
      {groups.map(
        ({ b, rows }) =>
          rows.length > 0 && (
            <section key={b} className="section" aria-label={V.groups[b]}>
              <h2 className="section-title">
                {V.groups[b]}
                <span className="mono">{rows.length}</span>
              </h2>
              <ul className="lines">
                {rows.map((r) => (
                  <ReviewLine key={r.id} r={r} change={change} />
                ))}
              </ul>
            </section>
          ),
      )}
    </>
  );
}

function ReviewLine({ r, change }: { r: RecordView; change: (r: RecordView, b: { status?: RecordStatus; dueDate?: string; reviewDate?: string | null }) => Promise<void> }) {
  const V = T.review;
  const [asking, setAsking] = useState<'postpone' | 'again' | null>(null);
  const [date, setDate] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (b: Parameters<typeof change>[1]) => {
    setBusy(true);
    await change(r, b);
    setBusy(false);
    setAsking(null);
  };
  const button = (label: string, onClick: () => void) => (
    <button type="button" className="btn btn-sm" disabled={busy} aria-label={`${label}: ${r.title}`} onClick={onClick}>
      {label}
    </button>
  );
  // 연기: 마감이 있으면 마감을, 없으면 확인일을 옮긴다. 다시 검토: 확인일만 새로 정한다
  const passed = !!r.reviewDate && r.reviewDate < kst(new Date().toISOString()).slice(0, 10);
  const apply = () => run(asking === 'postpone' && r.dueDate ? { dueDate: date, ...(passed ? { reviewDate: null } : {}) } : { reviewDate: date, ...(r.kind === 'decision' && asking === 'again' ? { status: 'review' as const } : {}) });
  return (
    <li className="line ops-card">
      <div className="line-flat">
        <div className="line-main">
          <span>{r.title}</span>
          <span className="line-meta mono">{metaOf(r)}</span>
        </div>
      </div>
      <div className="line-actions ops-actions">
        {asking ? (
          <>
            <label className="ops-inline">
              <span className="note">{V.newDate}</span>
              <input className="line-input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </label>
            <button type="button" className="btn btn-sm" disabled={busy || !date} onClick={() => void apply()}>
              {V.apply}
            </button>
            <button type="button" className="btn btn-text btn-sm" onClick={() => setAsking(null)}>
              {V.back}
            </button>
          </>
        ) : (
          <>
            {r.kind === 'commitment' ? button(V.done, () => void run({ status: 'done' })) : r.status !== 'decided' && button(V.keep, () => void run({ status: 'decided' }))}
            {button(V.postpone, () => setAsking('postpone'))}
            {button(V.again, () => setAsking('again'))}
            {r.kind === 'commitment' && button(V.cancelItem, () => void run({ status: 'cancelled' }))}
          </>
        )}
      </div>
    </li>
  );
}
