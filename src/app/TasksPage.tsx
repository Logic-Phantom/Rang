// 작업함: 승인 대기(반전 띠, 맨 위) → 진행 중 → 완료. 각 작업은 한 줄 요약 + 오른쪽 모노 시각, 누르면 진행 기록이 펼쳐진다.
// 랭 3.0: 승인 대기 바로 아래에 여러 단계 작업(AGENT TASKS)·제안, 맨 아래에 활동 기록.
// Rang 2.0: 그 아래에 실행 추적(RUNS: GitHub 실제 결과·다시 시도), 변화 감지(CHANGES: 확인), 루틴 실행 기록을 둔다.
import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { CHANGE_CATEGORY_LABEL, CLAUDE_JOB_STATUS_LABEL, EXECUTION_STATUS_LABEL, RISK_LABEL, TASK_STATUS_LABEL, type ChangeEventDto, type ClaudeJobDto, type RoutineRunDto, type TaskDto, type WorkflowExecutionDto } from '@shared/types';
import { ApprovalCard } from '@/chat/Message';
import { COPY } from '@/copy';
import { api } from '@/lib/api';
import { ClaudeCapture } from './ClaudeCapture';
import { PageHead } from './PageHead';
import { ActivitySection, AgentTaskSection, SuggestionSection } from './AgentTasks';
import { refreshSession } from './session';

const GoalTrackSection = lazy(() => import('./GoalTrackSection').then((m) => ({ default: m.GoalTrackSection })));
const ProjectSection = lazy(() => import('./ProjectSection').then((m) => ({ default: m.ProjectSection })));

const fmt = (iso: string) =>
  new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));

const RUNNING: TaskDto['status'][] = ['planned', 'running'];

export function TasksPage() {
  const [tasks, setTasks] = useState<TaskDto[] | null>(null);
  const [error, setError] = useState('');
  const [execs, setExecs] = useState<WorkflowExecutionDto[] | null>(null);
  const [changes, setChanges] = useState<ChangeEventDto[] | null>(null);
  const [runs, setRuns] = useState<RoutineRunDto[] | null>(null);
  const [jobs, setJobs] = useState<ClaudeJobDto[] | null>(null);
  const [note, setNote] = useState('');
  const [agentKey, setAgentKey] = useState(0);
  const load = useCallback(() => {
    api<TaskDto[]>('/api/tasks')
      .then(setTasks)
      .catch((e) => setError((e as Error).message));
    api<WorkflowExecutionDto[]>('/api/workflows/executions')
      .then(setExecs)
      .catch(() => setExecs([]));
    api<ChangeEventDto[]>('/api/changes?limit=30')
      .then(setChanges)
      .catch(() => setChanges([]));
    api<RoutineRunDto[]>('/api/routines/runs?limit=20')
      .then(setRuns)
      .catch(() => setRuns([]));
    api<ClaudeJobDto[]>('/api/claude/jobs')
      .then(setJobs)
      .catch(() => setJobs([]));
  }, []);
  useEffect(load, [load]);

  const replace = (t: TaskDto) => {
    setTasks((ts) => ts?.map((x) => (x.id === t.id ? t : x)) ?? null);
    void refreshSession();
  };
  const cancel = async (id: string) => replace(await api<TaskDto>(`/api/tasks/${id}/cancel`, { method: 'POST' }));
  const retry = async (id: string) => {
    try {
      const t = await api<TaskDto>(`/api/workflows/executions/${id}/retry`, { method: 'POST' });
      setTasks((ts) => (ts?.some((x) => x.id === t.id) ? ts : [t, ...(ts ?? [])]));
      setNote(COPY.tasks.retryCreated);
      void refreshSession();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const cancelJob = async (id: string) => {
    try {
      const j = await api<ClaudeJobDto>(`/api/claude/jobs/${id}/cancel`, { method: 'POST' });
      setJobs((js) => js?.map((x) => (x.id === id ? j : x)) ?? null);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const ack = async (id?: string) => {
    try {
      await api(id ? `/api/changes/${id}/ack` : '/api/changes/ack-all', { method: 'POST' });
      const at = new Date().toISOString();
      setChanges((cs) => cs?.map((c) => (!id || c.id === id ? { ...c, acknowledgedAt: c.acknowledgedAt ?? at } : c)) ?? null);
      void refreshSession();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const waiting = tasks?.filter((t) => t.status === 'awaiting_approval') ?? [];
  const running = tasks?.filter((t) => RUNNING.includes(t.status)) ?? [];
  const done = tasks?.filter((t) => t.status !== 'awaiting_approval' && !RUNNING.includes(t.status)) ?? [];

  return (
    <main className="page">
      <div className="page-inner">
        <PageHead title={COPY.tasks.title} />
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
        {tasks === null && <p className="mono note">{COPY.tasks.loading}</p>}
        {tasks?.length === 0 && <p className="empty">{COPY.tasks.empty}</p>}
        {waiting.length > 0 && (
          <section className="section section-pinned" aria-label={TASK_STATUS_LABEL.awaiting_approval}>
            <h2 className="section-title mono">
              {COPY.tasks.waiting} <span>{waiting.length}</span>
            </h2>
            <div className="approvals">
              {waiting.map((t) => (
                <ApprovalCard key={t.id} task={t} onDone={replace} />
              ))}
            </div>
          </section>
        )}
        <ClaudeCapture onAdded={(j) => setJobs((js) => [j, ...(js ?? []).filter((x) => x.id !== j.id)])} />
        <AgentTaskSection key={agentKey} onError={setError} />
        <SuggestionSection onError={setError} onAccepted={() => setAgentKey((k) => k + 1)} />
        <Suspense fallback={null}>
          <GoalTrackSection
            onError={setError}
            onAccepted={() => {
              setAgentKey((k) => k + 1);
              void load();
            }}
          />
        </Suspense>
        <Suspense fallback={null}>
          <ProjectSection onError={setError} />
        </Suspense>
        {tasks && tasks.length > 0 && (
          <>
            <TaskSection title={COPY.tasks.running} label={TASK_STATUS_LABEL.running} tasks={running} onCancel={cancel} />
            <TaskSection title={COPY.tasks.done} label={TASK_STATUS_LABEL.done} tasks={done} />
          </>
        )}
        {jobs && jobs.length > 0 && <ClaudeSection jobs={jobs} onCancel={cancelJob} />}
        {execs && <ExecutionSection execs={execs} onRetry={retry} />}
        {changes && <ChangeSection changes={changes} onAck={ack} />}
        {runs && runs.length > 0 && <RoutineRunSection runs={runs} />}
        <ActivitySection />
      </div>
    </main>
  );
}

function TaskSection({ title, label, tasks, onCancel }: { title: string; label: string; tasks: TaskDto[]; onCancel?: (id: string) => void }) {
  return (
    <section className="section" aria-label={label}>
      <h2 className="section-title mono">
        {title} <span>{tasks.length}</span>
      </h2>
      {tasks.length === 0 && <p className="mono note">{COPY.tasks.emptySection}</p>}
      <ul className="lines">
        {tasks.map((t) => (
          <li key={t.id}>
            <details className="line">
              <summary>
                <span className="line-main">{t.title}</span>
                <span className="line-meta mono">
                  {t.risk} · {TASK_STATUS_LABEL[t.status]}
                </span>
                <span className="line-time mono">{fmt(t.events.at(-1)?.at ?? t.dueAt ?? new Date().toISOString())}</span>
              </summary>
              <div className="line-detail">
                {t.dueAt && <p className="mono note">{COPY.tasks.due(fmt(t.dueAt))}</p>}
                <p className="mono note">
                  {t.risk} {RISK_LABEL[t.risk]}
                </p>
                <ol className="timeline mono" aria-label={COPY.tasks.timeline}>
                  {t.events.map((e, i) => (
                    <li key={i}>
                      <time>{fmt(e.at)}</time> {e.text}
                    </li>
                  ))}
                </ol>
                {onCancel && (
                  <button className="btn" type="button" onClick={() => onCancel(t.id)}>
                    {COPY.tasks.cancel}
                  </button>
                )}
              </div>
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ExecutionSection({ execs, onRetry }: { execs: WorkflowExecutionDto[]; onRetry: (id: string) => void }) {
  return (
    <section className="section" aria-label={COPY.tasks.executionsLead}>
      <h2 className="section-title mono">
        {COPY.tasks.executions} <span>{execs.length}</span>
      </h2>
      <p className="note">{COPY.tasks.executionsLead}</p>
      {execs.length === 0 && <p className="mono note">{COPY.tasks.executionsEmpty}</p>}
      <ul className="lines">
        {execs.map((e) => (
          <li key={e.id}>
            <details className="line">
              <summary>
                <span className="line-main">{e.workflowName}</span>
                <span className="line-meta mono" data-state={e.status}>
                  {EXECUTION_STATUS_LABEL[e.status]}
                  {e.retryCount ? ` · ${COPY.tasks.attempt(e.retryCount)}` : ''}
                </span>
                <span className="line-time mono">{fmt(e.completedAt ?? e.startedAt ?? e.requestedAt)}</span>
              </summary>
              <div className="line-detail">
                <p className="mono note">
                  {e.repository} · {e.branch}
                </p>
                <ol className="timeline mono" aria-label={COPY.tasks.timeline}>
                  <li>
                    <time>{fmt(e.requestedAt)}</time> {EXECUTION_STATUS_LABEL.dispatching}
                  </li>
                  {e.startedAt && (
                    <li>
                      <time>{fmt(e.startedAt)}</time> {EXECUTION_STATUS_LABEL.in_progress}
                    </li>
                  )}
                  {e.completedAt && (
                    <li>
                      <time>{fmt(e.completedAt)}</time> {EXECUTION_STATUS_LABEL[e.status]}
                      {e.conclusion ? ` · ${e.conclusion}` : ''}
                    </li>
                  )}
                </ol>
                {e.error && <p className="note">{e.error}</p>}
                <div className="actions">
                  {e.runUrl && (
                    <a className="btn" href={e.runUrl} target="_blank" rel="noopener noreferrer">
                      {COPY.tasks.openRun} ↗
                    </a>
                  )}
                  {e.retryable && (
                    <button className="btn" type="button" onClick={() => onRetry(e.id)} title={COPY.tasks.retryLead}>
                      {COPY.tasks.retry}
                    </button>
                  )}
                </div>
              </div>
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ChangeSection({ changes, onAck }: { changes: ChangeEventDto[]; onAck: (id?: string) => void }) {
  const open = changes.filter((c) => !c.acknowledgedAt && c.severity !== 'info').length;
  return (
    <section className="section" aria-label={COPY.tasks.changesLead}>
      <h2 className="section-title mono">
        {COPY.tasks.changes} <span>{open}</span>
      </h2>
      <p className="note">{COPY.tasks.changesLead}</p>
      {changes.length === 0 && <p className="mono note">{COPY.tasks.changesEmpty}</p>}
      {open > 0 && (
        <div className="actions">
          <button className="btn btn-sm" type="button" onClick={() => onAck()}>
            {COPY.tasks.ackAll}
          </button>
        </div>
      )}
      <ul className="lines">
        {changes.map((c) => (
          <li key={c.id} className="line line-flat" data-severity={c.severity} data-acked={!!c.acknowledgedAt}>
            <div className="line-main">
              <span>
                {c.href ? (
                  <a href={c.href} target={c.href.startsWith('/') ? undefined : '_blank'} rel="noopener noreferrer">
                    {c.title}
                  </a>
                ) : (
                  c.title
                )}
              </span>
              <span className="line-meta mono">
                {fmt(c.detectedAt)} · {CHANGE_CATEGORY_LABEL[c.category]} · {COPY.tasks.severity[c.severity]} · {c.acknowledgedAt ? COPY.tasks.acked : COPY.tasks.notifyState[c.notifyState]}
              </span>
              {c.detail && <span className="note">{c.detail}</span>}
            </div>
            {!c.acknowledgedAt && (
              <div className="line-actions">
                <button className="btn btn-sm" type="button" onClick={() => onAck(c.id)}>
                  {COPY.tasks.ack}
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Claude 에게 맡긴 조사: 결과 전문과 출처. 실패·만료면 claude.ai 에서 바로 다시 물을 수 있다 */
function ClaudeSection({ jobs, onCancel }: { jobs: ClaudeJobDto[]; onCancel: (id: string) => void }) {
  return (
    <section className="section" aria-label={COPY.tasks.claudeLead}>
      <h2 className="section-title mono">
        {COPY.tasks.claude} <span>{jobs.length}</span>
      </h2>
      <p className="note">{COPY.tasks.claudeLead}</p>
      <ul className="lines">
        {jobs.map((j) => (
          <li key={j.id}>
            <details className="line" open={j === jobs[0] && j.status === 'done'}>
              <summary>
                <span className="line-main">{j.prompt}</span>
                <span className="line-meta mono" data-state={j.status}>
                  {COPY.tasks.claudeMode[j.mode]} · {j.status === 'running' ? `${COPY.tasks.claudeExecutor[j.executor]} 중` : `${COPY.tasks.claudeExecutor[j.executor]} · ${CLAUDE_JOB_STATUS_LABEL[j.status]}`}
                </span>
                <span className="line-time mono">{fmt(j.finishedAt ?? j.createdAt)}</span>
              </summary>
              <div className="line-detail">
                {j.result && <p className="note pre">{j.result}</p>}
                {j.error && <p className="note">{j.error}</p>}
                {j.waitUntil && <p className="note">{COPY.tasks.claudeWaiting(fmt(j.waitUntil))}</p>}
                <div className="actions">
                  {j.origin === 'capture' && (j.status === 'queued' || j.status === 'running') && (
                    <button className="btn" type="button" onClick={() => onCancel(j.id)}>
                      {COPY.tasks.claudeCancel}
                    </button>
                  )}
                  {j.sources.map((s) => (
                    <a key={s.href ?? s.label} className="btn" href={s.href ?? undefined} target="_blank" rel="noopener noreferrer">
                      {s.label} ↗
                    </a>
                  ))}
                  {j.sessionUrl && (
                    <a className="btn" href={j.sessionUrl} target="_blank" rel="noopener noreferrer">
                      {COPY.tasks.claudeSession} ↗
                    </a>
                  )}
                  {j.status !== 'done' && j.status !== 'queued' && j.status !== 'running' && (
                    <a className="btn" href={j.askUrl} target="_blank" rel="noopener noreferrer">
                      {COPY.tasks.claudeAsk} ↗
                    </a>
                  )}
                </div>
              </div>
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}

function RoutineRunSection({ runs }: { runs: RoutineRunDto[] }) {
  return (
    <section className="section" aria-label={COPY.tasks.routineRuns}>
      <h2 className="section-title mono">
        {COPY.tasks.routineRuns} <span>{runs.length}</span>
      </h2>
      <ul className="lines">
        {runs.map((r) => (
          <li key={r.id}>
            <details className="line">
              <summary>
                <span className="line-main">{r.routineTitle}</span>
                <span className="line-meta mono">{COPY.tasks.runStatus[r.status]}</span>
                <span className="line-time mono">{fmt(r.scheduledFor)}</span>
              </summary>
              {r.result && (
                <div className="line-detail">
                  <p className="note pre">{r.result}</p>
                </div>
              )}
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}
