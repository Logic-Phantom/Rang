// 랭 3.0 작업함: 여러 단계 작업(필터·상세·제어), 선제적 제안, 활동 기록.
// 기존 작업함 줄 모양(details.line · line-main · line-meta mono · line-time)을 그대로 쓴다. 새 색·장식 없음.
import { useCallback, useEffect, useState } from 'react';
import { AGENT_STEP_STATUS_LABEL, AGENT_TASK_STATUS_LABEL, AGENT_TASK_TERMINAL, STEP_VERIFY_LABEL, TASK_OUTCOME_LABEL, type ActivityDto, type StepVerifyStatus, type AgentTaskDto, type SuggestionDto } from '@shared/types';
import { COPY } from '@/copy';
import { api } from '@/lib/api';
import { linkHandler } from '@/lib/router';
import { Segmented } from './controls';
import { refreshSession } from './session';

const A = COPY.agent;
const fmt = (iso: string) =>
  new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));

type Filter = keyof typeof A.filters;
const FILTER_KEYS = Object.keys(A.filters) as Filter[];

const doneCount = (t: AgentTaskDto) => t.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;

/** 지금 할 수 있는 제어(서버가 다시 검사한다) */
function controlsFor(t: AgentTaskDto): ('pause' | 'resume' | 'cancel' | 'retry' | 'skip' | 'advance' | 'handoff')[] {
  const c: ('pause' | 'resume' | 'cancel' | 'retry' | 'skip' | 'advance' | 'handoff')[] = [];
  if (['queued', 'running', 'pending_approval', 'waiting_user', 'planning'].includes(t.status)) c.push('pause');
  if (t.status === 'paused') c.push('resume');
  if (t.status === 'waiting_user' && t.steps.some((s) => s.status === 'waiting_user' && s.handoff)) c.push('handoff');
  if (t.status === 'queued') c.push('advance');
  if (t.status === 'failed' || t.status === 'waiting_user') c.push('retry');
  if (['waiting_user', 'pending_approval', 'failed', 'paused'].includes(t.status)) c.push('skip');
  if (!AGENT_TASK_TERMINAL.includes(t.status)) c.push('cancel');
  return c;
}

export function AgentTaskSection({ onError }: { onError: (m: string) => void }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [tasks, setTasks] = useState<AgentTaskDto[] | null>(null);
  const load = useCallback(() => {
    api<AgentTaskDto[]>(`/api/agent-tasks?filter=${filter}`)
      .then(setTasks)
      .catch(() => setTasks([]));
  }, [filter]);
  useEffect(load, [load]);

  const replace = (t: AgentTaskDto) => {
    setTasks((ts) => ts?.map((x) => (x.id === t.id ? t : x)) ?? null);
    void refreshSession();
  };

  return (
    <section className="section" aria-label={A.tasksLead}>
      <h2 className="section-title mono">
        {A.tasks} <span>{tasks?.length ?? 0}</span>
      </h2>
      <p className="note">{A.tasksLead}</p>
      <Segmented name="agent-filter" label={A.tasks} value={filter} options={FILTER_KEYS.map((k) => [k, A.filters[k]])} onChange={setFilter} />
      {tasks?.length === 0 && <p className="mono note">{filter === 'all' ? A.tasksEmpty : COPY.tasks.emptySection}</p>}
      <ul className="lines">
        {tasks?.map((t) => (
          <li key={t.id}>
            <AgentTaskLine task={t} onChange={replace} onError={onError} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function AgentTaskLine({ task: t, onChange, onError }: { task: AgentTaskDto; onChange: (t: AgentTaskDto) => void; onError: (m: string) => void }) {
  const [activity, setActivity] = useState<ActivityDto[] | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [handoff, setHandoff] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cur = t.steps.find((s) => ['running', 'waiting_approval', 'waiting_user', 'failed'].includes(s.status)) ?? t.steps.find((s) => s.status === 'pending');
  const next = cur ? t.steps.find((s) => s.seq > cur.seq && s.status === 'pending') : undefined;

  const open = (e: React.SyntheticEvent<HTMLDetailsElement>) => {
    if (e.currentTarget.open && activity === null)
      api<{ task: AgentTaskDto; activity: ActivityDto[] }>(`/api/agent-tasks/${t.id}`)
        .then((r) => {
          setActivity(r.activity);
          onChange(r.task);
        })
        .catch(() => setActivity([]));
  };
  const act = async (op: string, body?: unknown) => {
    setBusy(true);
    try {
      const r = await api<AgentTaskDto>(`/api/agent-tasks/${t.id}/${op}`, { method: 'POST', body: body ?? {} });
      onChange(r);
      setActivity(null);
      setConfirmCancel(false);
      setHandoff(null);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const ctl = controlsFor(t);
  const handStep = t.steps.find((s) => s.status === 'waiting_user' && s.handoff);
  return (
    <details className="line" onToggle={open}>
      <summary>
        <span className="line-main">{t.title}</span>
        <span className="line-meta mono" data-state={t.status}>
          {AGENT_TASK_STATUS_LABEL[t.status]} · {A.steps(doneCount(t), t.totalSteps)}
          {t.outcome && t.outcome !== 'succeeded' ? ` · ${A.outcome(TASK_OUTCOME_LABEL[t.outcome])}` : ''}
        </span>
        <span className="line-time mono">{fmt(t.lastActivityAt)}</span>
      </summary>
      <div className="line-detail">
        {t.description && (
          <p className="note">
            <span className="mono label">{A.purpose}</span> {t.description}
          </p>
        )}
        {t.waitingReason && !AGENT_TASK_TERMINAL.includes(t.status) && <p className="note">{t.waitingReason}</p>}
        {cur && !AGENT_TASK_TERMINAL.includes(t.status) && <p className="mono note">{A.current(cur.title)}</p>}
        {next && !AGENT_TASK_TERMINAL.includes(t.status) && <p className="mono note">{A.next(next.title)}</p>}
        {t.nextRunAt && t.status === 'queued' && <p className="mono note">{A.nextRun(fmt(t.nextRunAt))}</p>}
        <p className="mono label">{A.plan}</p>
        <ol className="timeline mono" aria-label={A.plan}>
          {t.steps.map((s) => (
            <li key={s.id}>
              {s.seq}. {s.title} · {s.toolLabel} · {AGENT_STEP_STATUS_LABEL[s.status]}
              {s.requiresApproval ? ` · ${A.needsApproval}` : ''}
              {s.dependsOn?.length ? ` · ${A.dependsOn(s.dependsOn)}` : ''}
              {s.required === false ? ` · ${A.optional}` : ''}
              {s.verifyStatus && STEP_VERIFY_LABEL[s.verifyStatus as StepVerifyStatus] ? ` · ${STEP_VERIFY_LABEL[s.verifyStatus as StepVerifyStatus]}` : ''}
              {s.attempts > 1 ? ` · ${A.attempts(s.attempts)}` : ''}
              {s.output && <span className="note pre"> {s.output}</span>}
              {s.error && <span className="note"> {s.error}</span>}
            </li>
          ))}
        </ol>
        {t.steps.some((s) => s.status === 'waiting_approval') && <p className="note">{A.approvalAbove}</p>}
        {handStep?.handoff && (
          <div className="actions">
            {handStep.handoff.links.map((l) => (
              <a key={l.href ?? l.label} className="btn" href={l.href ?? undefined} target="_blank" rel="noopener noreferrer">
                {l.label} ↗
              </a>
            ))}
          </div>
        )}
        {t.summary && (
          <>
            <p className="mono label">{A.result}</p>
            <p className="note pre">{t.summary}</p>
          </>
        )}
        {t.error && <p className="note">{t.error}</p>}
        {activity && activity.length > 0 && (
          <ol className="timeline mono" aria-label={A.activity}>
            {activity.map((a) => (
              <li key={a.id}>
                <time>{fmt(a.at)}</time> {a.summary}
              </li>
            ))}
          </ol>
        )}
        {handoff !== null && (
          <div className="field">
            <label className="mono label" htmlFor={`ho-${t.id}`}>
              {A.handoffNote}
            </label>
            <input id={`ho-${t.id}`} value={handoff} maxLength={300} onChange={(e) => setHandoff(e.target.value)} />
          </div>
        )}
        {confirmCancel ? (
          <div className="actions">
            <span className="note">{A.cancelConfirm}</span>
            <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void act('cancel')}>
              {A.cancel}
            </button>
            <button className="btn" type="button" onClick={() => setConfirmCancel(false)}>
              {A.keep}
            </button>
          </div>
        ) : (
          ctl.length > 0 && (
            <div className="actions">
              {ctl.includes('handoff') &&
                (handoff === null ? (
                  <button className="btn btn-primary" type="button" onClick={() => setHandoff('')}>
                    {A.handoffDone}
                  </button>
                ) : (
                  <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void act('handoff', { note: handoff })}>
                    {A.handoffSave}
                  </button>
                ))}
              {ctl.includes('resume') && (
                <button className="btn" type="button" disabled={busy} onClick={() => void act('resume')}>
                  {A.resume}
                </button>
              )}
              {ctl.includes('advance') && (
                <button className="btn" type="button" disabled={busy} onClick={() => void act('advance')}>
                  {A.advance}
                </button>
              )}
              {ctl.includes('retry') && (
                <button className="btn" type="button" disabled={busy} onClick={() => void act('retry')}>
                  {A.retry}
                </button>
              )}
              {ctl.includes('skip') && (
                <button className="btn" type="button" disabled={busy} onClick={() => void act('skip')}>
                  {A.skip}
                </button>
              )}
              {ctl.includes('pause') && (
                <button className="btn" type="button" disabled={busy} onClick={() => void act('pause')}>
                  {A.pause}
                </button>
              )}
              {ctl.includes('cancel') && (
                <button className="btn" type="button" onClick={() => setConfirmCancel(true)}>
                  {A.cancel}
                </button>
              )}
            </div>
          )
        )}
      </div>
    </details>
  );
}

export function SuggestionSection({ onError, onAccepted }: { onError: (m: string) => void; onAccepted: () => void }) {
  const [items, setItems] = useState<SuggestionDto[] | null>(null);
  const [note, setNote] = useState('');
  useEffect(() => {
    api<SuggestionDto[]>('/api/suggestions')
      .then(setItems)
      .catch(() => setItems([]));
  }, []);
  const decide = async (s: SuggestionDto, op: 'accept' | 'dismiss' | 'snooze') => {
    try {
      await api(`/api/suggestions/${s.id}/${op}`, { method: 'POST', body: {} });
      setItems((xs) => xs?.filter((x) => x.id !== s.id) ?? null);
      if (op === 'accept' && s.actionable) {
        setNote(A.accepted);
        onAccepted();
      }
    } catch (e) {
      onError((e as Error).message);
    }
  };
  if (!items) return null;
  return (
    <section className="section" aria-label={A.suggestionsLead}>
      <h2 className="section-title mono">
        {A.suggestions} <span>{items.length}</span>
      </h2>
      <p className="note">{A.suggestionsLead}</p>
      {note && (
        <p className="mono note" role="status">
          {note}
        </p>
      )}
      {items.length === 0 && <p className="mono note">{A.suggestionsEmpty}</p>}
      <ul className="lines">
        {items.map((s) => (
          <li key={s.id} className="line line-flat">
            <div className="line-main">
              <span>{s.title}</span>
              <span className="note">{s.reason}</span>
            </div>
            <div className="line-actions">
              <button className="btn btn-sm" type="button" onClick={() => void decide(s, 'accept')}>
                {s.actionable ? A.accept : A.acceptPlain}
              </button>
              <button className="btn btn-sm" type="button" onClick={() => void decide(s, 'snooze')}>
                {A.snooze}
              </button>
              <button className="btn btn-sm" type="button" onClick={() => void decide(s, 'dismiss')}>
                {A.dismiss}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ActivitySection() {
  const [rows, setRows] = useState<ActivityDto[] | null>(null);
  useEffect(() => {
    api<ActivityDto[]>('/api/activity?limit=30')
      .then(setRows)
      .catch(() => setRows([]));
  }, []);
  if (!rows) return null;
  return (
    <section className="section" aria-label={A.recentLead}>
      <h2 className="section-title mono">
        {A.recent} <span>{rows.length}</span>
      </h2>
      <p className="note">{A.recentLead}</p>
      {rows.length === 0 && <p className="mono note">{A.recentEmpty}</p>}
      <ol className="timeline mono" aria-label={A.recent}>
        {rows.map((a) => (
          <li key={a.id}>
            <time>{fmt(a.at)}</time> {a.summary}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** 대화 안의 작업 카드: 제목·상태·단계 줄. 자세한 것은 작업함에서 */
export function AgentTaskCard({ task: t }: { task: AgentTaskDto }) {
  return (
    <div className="card" role="group" aria-label={t.title}>
      <div className="band mono">
        {A.cardBand} · {AGENT_TASK_STATUS_LABEL[t.status]} · {A.steps(doneCount(t), t.totalSteps)}
        {t.outcome && t.outcome !== 'succeeded' ? ` · ${A.outcome(TASK_OUTCOME_LABEL[t.outcome])}` : ''}
      </div>
      <p>{t.title}</p>
      <ol className="timeline mono" aria-label={A.plan}>
        {t.steps.map((s) => (
          <li key={s.id}>
            {s.seq}. {s.title} · {AGENT_STEP_STATUS_LABEL[s.status]}
            {s.verifyStatus && STEP_VERIFY_LABEL[s.verifyStatus as StepVerifyStatus] ? ` · ${STEP_VERIFY_LABEL[s.verifyStatus as StepVerifyStatus]}` : ''}
          </li>
        ))}
      </ol>
      <div className="actions">
        <a className="btn" href="/tasks" onClick={linkHandler}>
          {A.openInbox}
        </a>
      </div>
    </div>
  );
}
