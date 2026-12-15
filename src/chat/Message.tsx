// 대화 한 줄 + 출처 칩 + 승인/기억/넘겨받기 카드. 모든 카드는 하나의 반전 블록 형식만 쓴다.
import { useState } from 'react';
import { MEMORY_KIND_LABEL, RISK_LABEL, type MemoryKind, type SourceChip, type TaskDto } from '@shared/types';
import { api } from '@/lib/api';
import { linkHandler } from '@/lib/router';
import { refreshSession } from '@/app/session';
import type { ChatMessage } from './useChat';

export function Message({ m, onEdit, onUpdate }: { m: ChatMessage; onEdit: (text: string) => void; onUpdate: (fn: (m: ChatMessage) => ChatMessage) => void }) {
  if (m.role === 'user') {
    return (
      <div className="msg msg-user">
        <span className="msg-who mono">나</span>
        {m.text}
      </div>
    );
  }
  return (
    <div className="msg">
      <span className="msg-who mono">랭{m.pending ? ' · 응답 중' : ''}</span>
      <div className="msg-rang">{m.text || (m.pending ? '…' : '')}</div>
      {m.sources.length > 0 && <Chips sources={m.sources} />}
      {m.approval && <ApprovalCard task={m.approval} onEdit={onEdit} onDone={(task) => onUpdate((x) => ({ ...x, approval: task }))} />}
      {m.memory && <MemoryCard kind={m.memory.kind} text={m.memory.text} onDone={() => onUpdate((x) => ({ ...x, memory: undefined }))} />}
      {m.handoff && (
        <div className="card">
          <h3>넘겨받기 — {m.handoff.title}</h3>
          <p className="mono">랭은 이 일을 직접 하지 않습니다. 아래 순서대로 직접 진행하세요.</p>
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
    <div className="chips" aria-label="근거">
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
    <div className="card" role="group" aria-label="승인 요청">
      <h3>{task.title}</h3>
      <dl>
        <dt>무엇을</dt>
        <dd>{task.what}</dd>
        <dt>어디에</dt>
        <dd>{task.where}</dd>
        <dt>되돌리기</dt>
        <dd>{task.reversible}</dd>
        <dt>등급</dt>
        <dd>
          {task.risk} {RISK_LABEL[task.risk]}
        </dd>
      </dl>
      {err && <p>{err}</p>}
      {settled ? (
        <p className="mono">{task.status === 'cancelled' ? '거절했습니다' : '승인했습니다'}</p>
      ) : (
        <div className="actions">
          <button className="btn btn-solid" type="button" disabled={busy} onClick={() => act('approve')}>
            승인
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
              수정
            </button>
          )}
          <button className="btn" type="button" disabled={busy} onClick={() => act('reject')}>
            거절
          </button>
        </div>
      )}
    </div>
  );
}

function MemoryCard({ kind, text, onDone }: { kind: MemoryKind; text: string; onDone: () => void }) {
  const [value, setValue] = useState(text);
  const [state, setState] = useState<'ask' | 'saved' | 'skipped'>('ask');
  if (state !== 'ask') return <p className="mono">{state === 'saved' ? '기억했습니다' : '기억하지 않았습니다'}</p>;
  return (
    <div className="card" role="group" aria-label="기억 확인">
      <h3>이렇게 기억할까요?</h3>
      <p className="mono">{MEMORY_KIND_LABEL[kind]}</p>
      <label className="sr-only" htmlFor="mem-edit">
        기억할 내용
      </label>
      <input id="mem-edit" className="card-input" value={value} onChange={(e) => setValue(e.target.value)} />
      <div className="actions">
        <button
          className="btn btn-solid"
          type="button"
          onClick={async () => {
            await api('/api/memory', { method: 'POST', body: { kind, text: value, source: 'user_confirmed' } });
            setState('saved');
            setTimeout(onDone, 1200);
          }}
        >
          기억
        </button>
        <button className="btn" type="button" onClick={() => setState('skipped')}>
          아니요
        </button>
      </div>
    </div>
  );
}
