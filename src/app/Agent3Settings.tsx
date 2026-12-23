// 랭 3.0 설정: 연결된 서비스(커넥터 허브·권한), 작업 알림, 목표, 선제적 제안, 시스템 상태(자기 진단·사용량).
// 기존 설정 섹션 모양(set-section · segmented · check · lines)을 그대로 쓴다.
import { useEffect, useState } from 'react';
import {
  CONNECTOR_STATUS_LABEL,
  GOAL_STATUS_LABEL,
  HEALTH_STATE_LABEL,
  PERMISSION_MODE_LABEL,
  type ConnectorActionDto,
  type ConnectorDto,
  type DiagnosticsDto,
  type GoalDto,
  type PermissionMode,
  type ProactivePrefsDto,
  type TaskNotifyPrefsDto,
} from '@shared/types';
import { COPY } from '@/copy';
import { api } from '@/lib/api';
import { Section, Segmented } from './controls';

const fmt = (iso: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));

type Msg = (m: string) => void;

// ---------------- 연결된 서비스 ----------------
export function ConnectorHubSection({ onMsg }: { onMsg: Msg }) {
  const H = COPY.hub;
  const [list, setList] = useState<ConnectorDto[] | null>(null);
  useEffect(() => {
    api<ConnectorDto[]>('/api/connectors')
      .then(setList)
      .catch(() => setList([]));
  }, []);
  const call = async (p: Promise<ConnectorDto[]>) => {
    try {
      setList(await p);
      onMsg(COPY.settings.saved);
    } catch (e) {
      onMsg((e as Error).message);
    }
  };
  const setMode = (c: ConnectorDto, a: ConnectorActionDto, mode: PermissionMode | null, extra: { once?: boolean; expiresAt?: string | null } = {}) =>
    call(api<ConnectorDto[]>(`/api/connectors/${c.id}/actions/${a.id}`, { method: 'PUT', body: { mode, ...extra } }));

  return (
    <Section title={H.title} id="connectors">
      <p className="note">{H.lead}</p>
      {list?.map((c) => (
        <div key={c.id} className="field">
          <p className="mono label">
            {c.name} · {CONNECTOR_STATUS_LABEL[c.status]}
            {c.usageLimit ? ` · ${c.usageLimit}` : ''}
          </p>
          <p className="note">{c.description}</p>
          {c.lastError && <p className="note">{H.lastError(c.lastError)}</p>}
          {!c.lastError && c.lastConnectedAt && <p className="mono note">{H.lastOk(fmt(c.lastConnectedAt))}</p>}
          <label className="check">
            <input type="checkbox" checked={c.enabled} onChange={(e) => void call(api<ConnectorDto[]>(`/api/connectors/${c.id}/enabled`, { method: 'PUT', body: { enabled: e.target.checked } }))} />
            <span className="box" aria-hidden="true" />
            {H.enabled}
          </label>
          {c.actions.length === 0 && <p className="mono note">{H.noActions}</p>}
          <ul className="lines">
            {c.actions.map((a) => (
              <li key={a.id} className="line line-flat">
                <div className="line-main">
                  <span>{a.label}</span>
                  <span className="line-meta mono">
                    {a.risk} · {PERMISSION_MODE_LABEL[a.mode]}
                    {a.custom ? ` · ${H.custom}` : ''}
                    {a.once ? ` · ${H.once}` : ''}
                    {a.expiresAt ? ` · ${H.expires(fmt(a.expiresAt))}` : ''}
                  </span>
                </div>
                <div className="line-actions">
                  {a.modes.length > 1 && <Segmented name={`perm-${c.id}-${a.id}`} label={a.label} value={a.mode} options={a.modes.map((m) => [m, PERMISSION_MODE_LABEL[m]])} onChange={(m) => void setMode(c, a, m)} />}
                  {a.modes.includes('allow') && a.mode !== 'allow' && (
                    <button className="btn btn-sm" type="button" onClick={() => void setMode(c, a, 'allow', { expiresAt: new Date(Date.now() + 3600_000).toISOString() })}>
                      {H.tempAllow}
                    </button>
                  )}
                  {a.custom && (
                    <button className="btn btn-sm" type="button" onClick={() => void setMode(c, a, null)}>
                      {H.revoke}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {c.manageHref && (
            <div className="actions">
              <a className="btn btn-sm" href={c.manageHref}>
                {H.manage}
              </a>
            </div>
          )}
        </div>
      ))}
    </Section>
  );
}

// ---------------- 작업 알림 ----------------
export function TaskNotifySection({ onMsg }: { onMsg: Msg }) {
  const T = COPY.taskNotify;
  const [p, setP] = useState<TaskNotifyPrefsDto | null>(null);
  useEffect(() => {
    api<TaskNotifyPrefsDto>('/api/agent-tasks-notify')
      .then(setP)
      .catch(() => setP(null));
  }, []);
  const save = async (patch: Partial<TaskNotifyPrefsDto>) => {
    try {
      setP(await api<TaskNotifyPrefsDto>('/api/agent-tasks-notify', { method: 'PUT', body: patch }));
      onMsg(COPY.settings.saved);
    } catch (e) {
      onMsg((e as Error).message);
    }
  };
  return (
    <Section title={T.title}>
      <p className="note">{T.lead}</p>
      {p &&
        (['waiting', 'completed', 'failed'] as const).map((k) => (
          <label key={k} className="check">
            <input type="checkbox" checked={p[k]} onChange={(e) => void save({ [k]: e.target.checked })} />
            <span className="box" aria-hidden="true" />
            {T[k]}
          </label>
        ))}
    </Section>
  );
}

// ---------------- 목표 ----------------
export function GoalsSection({ onMsg }: { onMsg: Msg }) {
  const G = COPY.goals;
  const [goals, setGoals] = useState<GoalDto[] | null>(null);
  const [title, setTitle] = useState('');
  const [target, setTarget] = useState('');
  const [stepText, setStepText] = useState<Record<string, string>>({});
  useEffect(() => {
    api<GoalDto[]>('/api/goals')
      .then(setGoals)
      .catch(() => setGoals([]));
  }, []);
  const put = (g: GoalDto) => setGoals((xs) => (xs?.some((x) => x.id === g.id) ? xs.map((x) => (x.id === g.id ? g : x)) : [g, ...(xs ?? [])]));
  const run = async <T,>(p: Promise<T>, then: (v: T) => void) => {
    try {
      then(await p);
      onMsg(COPY.settings.saved);
    } catch (e) {
      onMsg((e as Error).message);
    }
  };
  const add = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    void run(api<GoalDto>('/api/goals', { method: 'POST', body: { title: title.trim(), targetDate: target || null } }), (g) => {
      put(g);
      setTitle('');
      setTarget('');
    });
  };
  return (
    <Section title={G.title} id="goals">
      <p className="note">{G.lead}</p>
      <form className="holding-form" onSubmit={add} noValidate>
        <div className="field">
          <label className="mono label" htmlFor="goal-title">
            {G.newTitle}
          </label>
          <input id="goal-title" value={title} maxLength={60} placeholder={G.placeholder} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="field">
          <label className="mono label" htmlFor="goal-target">
            {G.target}
          </label>
          <input id="goal-target" type="date" value={target} onChange={(e) => setTarget(e.target.value)} />
        </div>
        <div className="field-action">
          <button className="btn btn-primary" type="submit" disabled={!title.trim()}>
            {G.add}
          </button>
        </div>
      </form>
      {goals?.length === 0 && <p className="mono note">{G.empty}</p>}
      <ul className="lines">
        {goals?.map((g) => (
          <li key={g.id}>
            <details className="line">
              <summary>
                <span className="line-main">{g.title}</span>
                <span className="line-meta mono">
                  {GOAL_STATUS_LABEL[g.status]} · {g.progress ? G.progress(g.progress.done, g.progress.total, g.progress.percent) : G.noSteps}
                </span>
                <span className="line-time mono">{g.targetDate ?? ''}</span>
              </summary>
              <div className="line-detail">
                <ul className="lines">
                  {g.steps.map((s) => (
                    <li key={s.id} className="line line-flat">
                      <div className="line-main">
                        <span>
                          {s.seq}. {s.title}
                        </span>
                        <span className="line-meta mono">
                          {s.status === 'done' ? `${G.stepDone}${s.doneBy === 'task' ? ` · ${G.byTask}` : ''}` : s.status === 'skipped' ? COPY.agent.filters.cancelled : ''}
                        </span>
                      </div>
                      <div className="line-actions">
                        <button className="btn btn-sm" type="button" onClick={() => void run(api<GoalDto>(`/api/goals/${g.id}/steps/${s.id}`, { method: 'PUT', body: { status: s.status === 'done' ? 'todo' : 'done' } }), put)}>
                          {s.status === 'done' ? G.stepUndo : G.stepDone}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
                <div className="field">
                  <input
                    aria-label={G.stepPlaceholder}
                    placeholder={G.stepPlaceholder}
                    maxLength={60}
                    value={stepText[g.id] ?? ''}
                    onChange={(e) => setStepText({ ...stepText, [g.id]: e.target.value })}
                  />
                </div>
                <div className="actions">
                  <button
                    className="btn btn-sm"
                    type="button"
                    disabled={!(stepText[g.id] ?? '').trim()}
                    onClick={() =>
                      void run(api<GoalDto>(`/api/goals/${g.id}/steps`, { method: 'POST', body: { title: (stepText[g.id] ?? '').trim() } }), (x) => {
                        put(x);
                        setStepText({ ...stepText, [g.id]: '' });
                      })
                    }
                  >
                    {G.addStep}
                  </button>
                  {g.status === 'active' && (
                    <button className="btn btn-sm" type="button" onClick={() => void run(api<GoalDto>(`/api/goals/${g.id}`, { method: 'PATCH', body: { status: 'paused' } }), put)}>
                      {G.pause}
                    </button>
                  )}
                  {g.status === 'paused' && (
                    <button className="btn btn-sm" type="button" onClick={() => void run(api<GoalDto>(`/api/goals/${g.id}`, { method: 'PATCH', body: { status: 'active' } }), put)}>
                      {G.resume}
                    </button>
                  )}
                  {(g.status === 'active' || g.status === 'paused') && (
                    <>
                      <button className="btn btn-sm" type="button" onClick={() => void run(api<GoalDto>(`/api/goals/${g.id}`, { method: 'PATCH', body: { status: 'done' } }), put)}>
                        {G.done}
                      </button>
                      <button className="btn btn-sm" type="button" onClick={() => void run(api<GoalDto>(`/api/goals/${g.id}`, { method: 'PATCH', body: { status: 'dropped' } }), put)}>
                        {G.drop}
                      </button>
                    </>
                  )}
                  <button className="btn btn-sm" type="button" onClick={() => void run(api(`/api/goals/${g.id}`, { method: 'DELETE' }), () => setGoals((xs) => xs?.filter((x) => x.id !== g.id) ?? null))}>
                    {G.remove}
                  </button>
                </div>
              </div>
            </details>
          </li>
        ))}
      </ul>
    </Section>
  );
}

// ---------------- 선제적 제안 ----------------
export function ProactiveSection({ onMsg }: { onMsg: Msg }) {
  const P = COPY.proactivePrefs;
  const [p, setP] = useState<ProactivePrefsDto | null>(null);
  useEffect(() => {
    api<ProactivePrefsDto>('/api/proactive/prefs')
      .then(setP)
      .catch(() => setP(null));
  }, []);
  const save = async (patch: Partial<ProactivePrefsDto>) => {
    try {
      setP(await api<ProactivePrefsDto>('/api/proactive/prefs', { method: 'PUT', body: patch }));
      onMsg(COPY.settings.saved);
    } catch (e) {
      onMsg((e as Error).message);
    }
  };
  if (!p) return null;
  const kinds = Object.keys(P.kinds) as (keyof typeof P.kinds)[];
  return (
    <Section title={P.title}>
      <p className="note">{P.lead}</p>
      <label className="check">
        <input type="checkbox" checked={p.enabled} onChange={(e) => void save({ enabled: e.target.checked })} />
        <span className="box" aria-hidden="true" />
        {P.enabled}
      </label>
      <p className="mono label">{P.perDay}</p>
      <Segmented name="proactive-max" label={P.perDay} value={String(p.maxPerDay)} options={['1', '2', '3', '5'].map((v) => [v, v])} onChange={(v) => void save({ maxPerDay: Number(v) })} />
      {kinds.map((k) => (
        <label key={k} className="check">
          <input type="checkbox" checked={p.kinds[k] !== false} disabled={!p.enabled} onChange={(e) => void save({ kinds: { ...p.kinds, [k]: e.target.checked } })} />
          <span className="box" aria-hidden="true" />
          {P.kinds[k]}
        </label>
      ))}
    </Section>
  );
}

// ---------------- 시스템 상태 ----------------
// 새 문구는 첫 화면에 실리지 않게 이 파일에 둔다(첫 화면 JS 120KB)
const basisText = (b: string, ok: string | null) => `근거: ${b}${ok ? `. 마지막 성공 ${ok}` : ''}`;
export function SystemSection() {
  const S = COPY.system;
  const [d, setD] = useState<DiagnosticsDto | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<DiagnosticsDto | null>('/api/diagnostics')
      .then(setD)
      .catch(() => setD(null));
  }, []);
  const runNow = async () => {
    setBusy(true);
    try {
      setD(await api<DiagnosticsDto>('/api/diagnostics/run', { method: 'POST', body: { mode: 'full' } }));
    } catch {
      /* 점검 실패는 아래 문구로 */
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title={S.title} id="system">
      <p className="note">{S.lead}</p>
      <p className="mono note" role="status">
        {busy ? S.running : d ? `${HEALTH_STATE_LABEL[d.overall]} · ${S.at(fmt(d.at))}` : d === null ? S.never : COPY.settings.checking}
      </p>
      {d && (
        <>
          <ul className="lines">
            {d.checks.map((c) => (
              <li key={c.key} className="line line-flat">
                <div className="line-main">
                  <span>{c.label}</span>
                  <span className="line-meta mono" data-state={c.state}>
                    {HEALTH_STATE_LABEL[c.state]}
                  </span>
                  <span className="note">{c.detail}</span>
                  {c.fix && <span className="note">{c.fix}</span>}
                  {c.basis && <span className="mono note">{basisText(c.basis, c.lastOkAt ? fmt(c.lastOkAt) : c.state === 'unknown' || c.state === 'degraded' ? '기록 없음' : null)}</span>}
                </div>
              </li>
            ))}
          </ul>
          <p className="mono label">{S.usage}</p>
          <p className="mono note">{S.neurons(d.usage.neurons, d.usage.neuronLimit)}</p>
          <p className="mono note">{S.gemini(d.usage.gemini, d.usage.geminiLimit)}</p>
          <p className="mono note">{S.fetches(d.usage.fetches, d.usage.fetchLimit)}</p>
        </>
      )}
      <div className="actions">
        <button className="btn" type="button" disabled={busy} onClick={() => void runNow()}>
          {S.run}
        </button>
      </div>
      <ScheduleHealth />
    </Section>
  );
}

// ---------------- 랭 4.1 스케줄 감시 ----------------
interface ScheduleHealthDto {
  enabled: boolean;
  reason: string | null;
  lastWatch: { source: string; ranAt: string; ok: boolean; recovered: number } | null;
  late: { kind: string; id: string; dueAt: string; lateMs: number }[];
  jobs: { job: string; lastSuccessAt: string | null; attempt: number; lastError: string | null; quarantinedUntil: string | null; retryAt: string | null; locked: boolean }[];
  external: { configured: boolean };
}
function ScheduleHealth() {
  const W = COPY.watch;
  const [h, setH] = useState<ScheduleHealthDto | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const load = () =>
    api<ScheduleHealthDto>('/api/agenda/health')
      .then(setH)
      .catch(() => setH(null));
  useEffect(() => {
    void load();
  }, []);
  const watchNow = async () => {
    setBusy(true);
    try {
      await api('/api/agenda/watch', { method: 'POST', body: {} });
      await load();
    } finally {
      setBusy(false);
    }
  };
  const release = async (job: string) => {
    await api(`/api/agenda/jobs/${encodeURIComponent(job)}/release`, { method: 'POST', body: {} }).catch(() => undefined);
    await load();
  };
  const oldest = h?.late[0];
  return (
    <>
      <p className="mono label">{W.title}</p>
      {h === null && <p className="note">{W.failed}</p>}
      {h && !h.enabled && <p className="note">{h.reason}</p>}
      {h && h.enabled && (
        <>
          <p className="mono note" role="status">
            {h.lastWatch ? W.last(fmt(h.lastWatch.ranAt), W.source[h.lastWatch.source as keyof typeof W.source] ?? h.lastWatch.source, h.lastWatch.ok, h.lastWatch.recovered) : W.never}
          </p>
          <p className="mono note">{oldest ? W.oldest(W.kind[oldest.kind as keyof typeof W.kind] ?? oldest.kind, Math.round(oldest.lateMs / 60_000)) : W.noneLate}</p>
          <p className="note">{h.external.configured ? W.externalOn : W.externalOff}</p>
          <ul className="lines">
            {h.jobs
              .filter((j) => j.attempt > 0 || j.quarantinedUntil || j.locked)
              .map((j) => (
                <li key={j.job} className="line line-flat">
                  <div className="line-main">
                    <span className="mono">{j.job}</span>
                    <span className="line-meta mono" data-state={j.quarantinedUntil ? 'failed' : 'waiting'}>
                      {j.quarantinedUntil ? W.quarantined(fmt(j.quarantinedUntil)) : j.locked ? W.locked : W.retry(j.attempt, j.retryAt ? fmt(j.retryAt) : '-')}
                    </span>
                    {j.lastError && <span className="note">{j.lastError}</span>}
                    <span className="note">{j.lastSuccessAt ? W.lastOk(fmt(j.lastSuccessAt)) : W.neverOk}</span>
                  </div>
                  {j.quarantinedUntil && (
                    <div className="line-actions">
                      <button className="btn btn-sm" type="button" onClick={() => void release(j.job)}>
                        {W.release}
                      </button>
                    </div>
                  )}
                </li>
              ))}
          </ul>
        </>
      )}
      <div className="actions">
        <button className="btn" type="button" disabled={busy} onClick={() => void watchNow()}>
          {busy ? W.running : W.run}
        </button>
      </div>
    </>
  );
}
