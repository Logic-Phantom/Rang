// 대화 한 줄 + 출처 칩 + 승인/기억/넘겨받기 카드.
// 랭의 말: 카드 없이 본문만, 위에 `RANG · 07:12`. 내 말: 오른쪽, 패널 면. 승인 카드: 1px 테두리 + 반전 띠 `APPROVAL REQUIRED · A3`.
import { useState } from 'react';
import { COPY } from '@/copy';
import { kstHm } from '@/lib/time';
import { MEMORY_CATEGORIES, MEMORY_CATEGORY_LABEL, MEMORY_IMPORTANCE, MEMORY_IMPORTANCE_LABEL, MEMORY_KIND_LABEL, RISK_LABEL, type MemoryCategory, type MemoryImportance, type SourceChip, type TaskDto } from '@shared/types';
import { api } from '@/lib/api';
import { linkHandler } from '@/lib/router';
import { refreshSession } from '@/app/session';
import type { ChatMessage } from './useChat';
import { AgentTaskCard } from '@/app/AgentTasks';

export function Message({
  m,
  latest = false,
  onEdit,
  onUpdate,
}: {
  m: ChatMessage;
  latest?: boolean;
  onEdit: (text: string) => void;
  onUpdate: (fn: (m: ChatMessage) => ChatMessage) => void;
}) {
  const at = kstHm(new Date(m.at));
  if (m.role === 'user') {
    return (
      <div className="msg msg-user" data-latest={latest}>
        <span className="msg-who mono">
          {COPY.chat.me} · {at}
        </span>
        <div className="msg-body">{m.text}</div>
      </div>
    );
  }
  return (
    <div className="msg msg-rang" data-latest={latest}>
      <span className="msg-who mono">
        {COPY.chat.rang} · {at}
        {m.pending ? ` · ${COPY.chat.pending}` : ''}
      </span>
      <div className="msg-body">{m.text || (m.pending ? <span className="caret" aria-hidden="true" /> : '')}</div>
      {m.sources.length > 0 && <Chips sources={m.sources} />}
      {m.agentTask && <AgentTaskCard task={m.agentTask} />}
      {m.approval && <ApprovalCard task={m.approval} onEdit={onEdit} onDone={(task) => onUpdate((x) => ({ ...x, approval: task }))} />}
      {m.memory && <MemoryCard memory={m.memory} onDone={() => onUpdate((x) => ({ ...x, memory: undefined }))} />}
      {m.handoff && (
        <div className="card">
          <div className="band mono">{COPY.handoff.title(m.handoff.title)}</div>
          <p>{m.handoff.lead ?? COPY.handoff.body}</p>
          {m.handoff.checklist.length > 0 && (
            <ol>
              {m.handoff.checklist.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ol>
          )}
          <div className="actions">
            {m.handoff.links.map((l) =>
              l.href ? (
                <a key={l.label} className="btn" href={l.href} target="_blank" rel="noopener noreferrer">
                  {l.label}
                </a>
              ) : null,
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function Chips({ sources }: { sources: SourceChip[] }) {
  return (
    <div className="chips" aria-label={COPY.chat.sources}>
      {sources.map((s) =>
        s.href ? (
          <a
            key={s.label}
            className="chip mono"
            href={s.href}
            onClick={s.href.startsWith('/') ? linkHandler : undefined}
            target={s.href.startsWith('/') ? undefined : '_blank'}
            rel="noopener noreferrer"
          >
            {s.label} ↗
          </a>
        ) : (
          <span key={s.label} className="chip mono">
            {s.label}
          </span>
        ),
      )}
    </div>
  );
}

export function ApprovalCard({ task, onDone, onEdit }: { task: TaskDto; onDone: (t: TaskDto) => void; onEdit?: (text: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const act = async (action: 'approve' | 'reject') => {
    setBusy(true);
    setErr('');
    try {
      onDone(await api<TaskDto>(`/api/tasks/${task.id}/${action}`, { method: 'POST' }));
      void refreshSession();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const settled = task.status !== 'awaiting_approval';
  return (
    <div className="card card-approval" role="group" aria-label={COPY.approval.label}>
      <div className="band mono" title={RISK_LABEL[task.risk]}>
        {settled ? (task.status === 'cancelled' ? COPY.approval.rejected : COPY.approval.approved) : COPY.approval.band(task.risk)}
      </div>
      <h3>{task.title}</h3>
      <dl>
        <dt className="mono">{COPY.approval.what}</dt>
        <dd>{task.what}</dd>
        <dt className="mono">{COPY.approval.where}</dt>
        <dd>{task.where}</dd>
        <dt className="mono">{COPY.approval.undo}</dt>
        <dd>{task.reversible}</dd>
      </dl>
      {err && (
        <p className="alert-line" role="alert">
          <span className="mono">!</span> {err}
        </p>
      )}
      {!settled && (
        <div className="actions">
          <button className="btn btn-primary" type="button" disabled={busy} onClick={() => act('approve')}>
            {COPY.approval.approve}
          </button>
          {onEdit && (
            <button
              className="btn"
              type="button"
              disabled={busy}
              onClick={() => {
                void act('reject');
                onEdit(task.what);
              }}
            >
              {COPY.approval.edit}
            </button>
          )}
          <button className="btn" type="button" disabled={busy} onClick={() => act('reject')}>
            {COPY.approval.reject}
          </button>
        </div>
      )}
    </div>
  );
}

function MemoryCard({ memory, onDone }: { memory: NonNullable<ChatMessage['memory']>; onDone: () => void }) {
  const [value, setValue] = useState(memory.text);
  const [category, setCategory] = useState<MemoryCategory>(memory.category ?? 'profile');
  const [importance, setImportance] = useState<MemoryImportance>(memory.importance ?? 'normal');
  const [state, setState] = useState<'ask' | 'saved' | 'skipped' | 'duplicate'>('ask');
  const [err, setErr] = useState('');
  if (state !== 'ask') return <p className="mono note">{state === 'saved' ? COPY.memoryCard.saved : state === 'duplicate' ? COPY.memoryCard.duplicate : COPY.memoryCard.skipped}</p>;
  const save = async (replaceId?: string) => {
    setErr('');
    try {
      const res = await api<{ id: string }>('/api/memory', { method: 'POST', body: { kind: memory.kind, text: value, source: 'user_confirmed', category, importance, expiresAt: memory.expiresAt ?? null, ...(replaceId ? { replaceId } : {}) } });
      setState(res ? 'saved' : 'duplicate');
      setTimeout(onDone, 1200);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <div className="card" role="group" aria-label={COPY.memoryCard.label}>
      <div className="band band-quiet mono">MEMORY · {MEMORY_KIND_LABEL[memory.kind]}</div>
      <h3>{memory.conflict ? COPY.memoryCard.conflictTitle : COPY.memoryCard.title}</h3>
      {memory.conflict && <p className="mono note">{COPY.memoryCard.before(memory.conflict.text)}</p>}
      <label className="sr-only" htmlFor="mem-edit">
        {COPY.memoryCard.input}
      </label>
      <input id="mem-edit" className="line-input" value={value} onChange={(e) => setValue(e.target.value)} />
      <div className="card-fields">
        <label className="mono label">
          {COPY.memoryCard.category}
          <select value={category} onChange={(e) => setCategory(e.target.value as MemoryCategory)}>
            {MEMORY_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {MEMORY_CATEGORY_LABEL[c]}
              </option>
            ))}
          </select>
        </label>
        <label className="mono label">
          {COPY.memoryCard.importance}
          <select value={importance} onChange={(e) => setImportance(e.target.value as MemoryImportance)}>
            {MEMORY_IMPORTANCE.map((c) => (
              <option key={c} value={c}>
                {MEMORY_IMPORTANCE_LABEL[c]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {memory.expiresAt && <p className="mono note">{COPY.memoryCard.expires(kstDate(memory.expiresAt))}</p>}
      {err && (
        <p className="alert-line" role="alert">
          <span className="mono">!</span> {err}
        </p>
      )}
      <div className="actions">
        {memory.conflict ? (
          <>
            <button className="btn btn-primary" type="button" onClick={() => void save(memory.conflict!.id)}>
              {COPY.memoryCard.replace}
            </button>
            <button className="btn" type="button" onClick={() => void save()}>
              {COPY.memoryCard.keepBoth}
            </button>
          </>
        ) : (
          <button className="btn btn-primary" type="button" onClick={() => void save()}>
            {COPY.memoryCard.save}
          </button>
        )}
        <button className="btn" type="button" onClick={() => setState('skipped')}>
          {COPY.memoryCard.skip}
        </button>
      </div>
    </div>
  );
}

const kstDate = (iso: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric' }).format(new Date(iso));
