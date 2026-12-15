import { useCallback, useEffect, useState } from 'react';
import { RISK_LABEL, TASK_STATUS_LABEL, type TaskDto } from '@shared/types';
import { ApprovalCard } from '@/chat/Message';
import { api } from '@/lib/api';
import { refreshSession } from './session';

const fmt = (iso: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));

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
  const rest = tasks?.filter((t) => t.status !== 'awaiting_approval') ?? [];

  return (
    <main className="page">
      <div className="page-inner">
        <h1>작업함</h1>
        {error && <p className="error">{error}</p>}
        {waiting.length > 0 && (
          <section aria-label="승인 대기">
            <h2 className="mono">승인 대기 {waiting.length}</h2>
            {waiting.map((t) => (
              <ApprovalCard key={t.id} task={t} onDone={replace} />
            ))}
          </section>
        )}
        <section className="rows" aria-label="진행·완료 작업" style={{ marginTop: 28 }}>
          {tasks === null && <p className="mono">불러오는 중</p>}
          {tasks?.length === 0 && <p className="mono">아직 맡긴 일이 없습니다.</p>}
          {rest.map((t) => (
            <article key={t.id} className="row">
              <div className="mono">
                {TASK_STATUS_LABEL[t.status]}
                <br />
                {t.risk} {RISK_LABEL[t.risk]}
              </div>
              <div>
                <div className="title">{t.title}</div>
                {t.dueAt && <div className="mono">예정 {fmt(t.dueAt)}</div>}
                <ul className="timeline mono">
                  {t.events.map((e, i) => (
                    <li key={i}>
                      {fmt(e.at)} {e.text}
                    </li>
                  ))}
                </ul>
              </div>
              {(t.status === 'planned' || t.status === 'running') && (
                <button className="btn" type="button" onClick={() => void cancel(t.id)}>
                  취소
                </button>
              )}
            </article>
          ))}
        </section>
      </div>
    </main>
  );
}
