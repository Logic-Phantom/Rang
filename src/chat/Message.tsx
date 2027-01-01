// 대화 한 줄 + 출처 칩 + 승인/기억/넘겨받기 카드.
// 랭의 말: 카드 없이 본문만, 위에 `RANG · 07:12`. 내 말: 오른쪽, 패널 면. 승인 카드: 1px 테두리 + 반전 띠 `APPROVAL REQUIRED · A3`.
import { face } from '@/face/controller';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { COPY } from '@/copy';
import { kstHm } from '@/lib/time';
import { MEMORY_CATEGORIES, MEMORY_CATEGORY_LABEL, MEMORY_IMPORTANCE, MEMORY_IMPORTANCE_LABEL, MEMORY_KIND_LABEL, RISK_LABEL, type MemoryCategory, type MemoryImportance, type SourceChip, type TaskDto } from '@shared/types';
import { linkFor } from '@shared/openApp';
import { api, ApiError } from '@/lib/api';
import { linkHandler } from '@/lib/router';
import { refreshSession } from '@/app/session';
import type { ChatMessage } from './useChat';
import { AgentTaskCard } from '@/app/AgentTasks';
import { useTyping } from './typing';
import { messageUrls } from './urls';
import { openMacFile, type MacFile } from '@/lib/macFiles';
import { publicLabel } from '@/live/draft';

export function Message({
  m,
  latest = false,
  onEdit,
  onUpdate,
  onQr,
  onGrow,
}: {
  m: ChatMessage;
  latest?: boolean;
  onEdit: (text: string) => void;
  onUpdate: (fn: (m: ChatMessage) => ChatMessage) => void;
  /** 링크를 얼굴 QR 로 띄운다(없으면 QR 버튼을 그리지 않는다) */
  onQr?: (url: string) => void;
  /** 글자가 늘어날 때마다(대화창이 따라 내려가게) */
  onGrow?: () => void;
}) {
  const at = kstHm(new Date(m.at));
  const { shown, typing, skip } = useTyping(m.text, !!m.pending);
  useLayoutEffect(() => {
    if (m.role === 'rang') onGrow?.();
    // 보이는 글이나 카드가 바뀔 때만
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, typing, m]);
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
        {m.pending || typing ? ` · ${(!m.text && m.doing && publicLabel(m.doing)) || COPY.chat.pending}` : ''}
      </span>
      {/* 치는 중에는 화면 낭독기가 글자마다 읽지 않게 aria-busy. 누르면 바로 다 보인다 */}
      <div className="msg-body" aria-busy={typing} onClick={typing ? skip : undefined}>
        {shown}
        {(m.pending || typing) && <span className="caret" aria-hidden="true" />}
      </div>
      {!typing && m.sources.length > 0 && <Chips sources={m.sources} />}
      {onQr && !m.pending && !typing && <QrButton urls={messageUrls(m.text, m.sources)} onQr={onQr} />}
      {m.agentTask && <AgentTaskCard task={m.agentTask} />}
      {m.approval && <ApprovalCard task={m.approval} onEdit={onEdit} onDone={(task) => onUpdate((x) => ({ ...x, approval: task }))} />}
      {m.memory && <MemoryCard memory={m.memory} onDone={() => onUpdate((x) => ({ ...x, memory: undefined }))} />}
      {m.files && <FilesCard files={m.files} />}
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
                <HandoffLink key={l.label} label={l.label} href={l.href} />
              ) : null,
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** 이 맥에서 찾은 파일(D-93) */
function FilesCard({ files }: { files: NonNullable<ChatMessage['files']> }) {
  const [err, setErr] = useState('');
  const open = async (f: MacFile, reveal: boolean) => setErr((await openMacFile(f.id, reveal)) ? '' : COPY.chat.filesOpenFailed);
  return (
    <div className="card" role="group" aria-label={COPY.chat.filesTitle}>
      <div className="band band-quiet mono">{COPY.chat.filesTitle}</div>
      <ul className="file-list">
        {files.items.map((f) => (
          <li key={f.id}>
            <div className="file-name">{f.name}</div>
            <div className="mono note">
              {f.folder}
              {f.modifiedAt ? ` · ${kstDate(f.modifiedAt)}` : ''}
            </div>
            <div className="actions">
              {f.canOpen && (
                <button type="button" className="btn btn-sm" aria-label={`${f.name} ${COPY.chat.filesOpen}`} onClick={() => void open(f, false)}>
                  {COPY.chat.filesOpen}
                </button>
              )}
              <button type="button" className="btn btn-sm" aria-label={`${f.name} ${COPY.chat.filesReveal}`} onClick={() => void open(f, true)}>
                {COPY.chat.filesReveal}
              </button>
            </div>
          </li>
        ))}
      </ul>
      {err && (
        <p className="alert-line" role="alert">
          <span className="mono">!</span> {err}
        </p>
      )}
      {files.drive && (
        <div className="actions">
          <HandoffLink label={COPY.chat.filesDrive} href={files.drive} />
        </div>
      )}
    </div>
  );
}

/** 앱 열기 링크(intent:)는 새 탭으로 열면 빈 탭만 남는다 */
function HandoffLink({ label, href }: { label: string; href: string }) {
  const to = linkFor(href, navigator.userAgent);
  return (
    <a className="btn" href={to.href} target={to.newTab ? '_blank' : undefined} rel="noopener noreferrer">
      {label}
    </a>
  );
}

function QrButton({ urls, onQr }: { urls: string[]; onQr: (url: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', close);
    };
  }, [open]);
  if (urls.length === 0) return null;
  const one = urls.length === 1;
  return (
    <div className="msg-tools" ref={ref}>
      <button
        type="button"
        className="msg-qr mono"
        aria-label={one ? COPY.qr.msgButtonSr(urls[0]!) : COPY.qr.msgMenu}
        aria-haspopup={one ? undefined : 'menu'}
        aria-expanded={one ? undefined : open}
        onClick={() => (one ? onQr(urls[0]!) : setOpen((v) => !v))}
      >
        {COPY.qr.msgButton}
      </button>
      {open && (
        <div className="msg-qr-menu mono" role="menu" aria-label={COPY.qr.msgMenu}>
          <p>{COPY.qr.msgMenu}</p>
          {urls.map((u) => (
            <button
              key={u}
              type="button"
              role="menuitem"
              title={u}
              onClick={() => {
                setOpen(false);
                onQr(u);
              }}
            >
              {u.replace(/^https?:\/\//, '')}
            </button>
          ))}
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
    if (action === 'approve') face.set('verifying');
    try {
      const r = await api<TaskDto>(`/api/tasks/${task.id}/${action}`, { method: 'POST' });
      onDone(r);
      face.outcome(r); // R50-06: 성공 연출은 서버가 다시 읽어 확인한(verified) 때만
      void refreshSession();
    } catch (e) {
      setErr((e as Error).message);
      face.outcome({ status: 'failed' });
      // 랭 4.1: 승인 직전 대상이 바뀌었으면 서버가 새 카드를 만들었다 → 그 카드로 바꿔 변경 전후를 다시 보여 준다
      const newId = e instanceof ApiError ? (e.details as { newCardId?: string } | undefined)?.newCardId : undefined;
      if (newId) {
        const fresh = (await api<TaskDto[]>('/api/tasks').catch(() => [] as TaskDto[])).find((x) => x.id === newId);
        if (fresh) onDone(fresh);
      }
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
