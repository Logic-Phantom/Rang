// 작업함: 승인 대기(반전 띠, 맨 위) → 진행 중 → 완료. 각 작업은 한 줄 요약 + 오른쪽 모노 시각, 누르면 진행 기록이 펼쳐진다.
import { useCallback, useEffect, useState } from 'react';
import { RISK_LABEL, TASK_STATUS_LABEL, type TaskDto } from '@shared/types';
import { ApprovalCard } from '@/chat/Message';
import { COPY } from '@/copy';
import { api } from '@/lib/api';
import { PageHead } from './PageHead';
import { refreshSession } from './session';

const fmt = (iso: string) =>
  new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));

const RUNNING: TaskDto['status'][] = ['planned', 'running'];

export function TasksPage() {
  const [tasks, setTasks] = useState<TaskDto[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    api<TaskDto[]>('/api/tasks')
      .then(setTasks)
      .catch((e) => setError((e as Error).message));
  }, []);
  useEffect(load, [load]);

  const replace = (t: TaskDto) => {
    setTasks((ts) => ts?.map((x) => (x.id === t.id ? t : x)) ?? null);
    void refreshSession();
  };
  const cancel = async (id: string) => replace(await api<TaskDto>(`/api/tasks/${id}/cancel`, { method: 'POST' }));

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
        {tasks && tasks.length > 0 && (
          <>
            <TaskSection title={COPY.tasks.running} label={TASK_STATUS_LABEL.running} tasks={running} onCancel={cancel} />
            <TaskSection title={COPY.tasks.done} label={TASK_STATUS_LABEL.done} tasks={done} />
          </>
        )}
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
