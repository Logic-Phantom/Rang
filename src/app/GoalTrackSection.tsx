// R60-02 작업함 · 목표 추적(근거 기준 진척, 밀린 이유, 다음 주 계획)과 반복 문제.
// 수락은 작업을 만들 뿐이고, 캘린더에는 승인 카드를 승인해야 쓴다.
import { useEffect, useState } from 'react';
import { durKo, type GoalReviewDto, type GoalTrackDto, type PatternsDto, type PlanBlockDto, type TrackStepDto } from '@shared/goaltrack';
import { COPY } from '@/copy';
import { api } from '@/lib/api';
import { linkHandler } from '@/lib/router';
import { RelationPanel } from './RelationPanel';

const T = COPY.goaltrack;
const kst = (iso: string) => new Date(new Date(iso).getTime() + 9 * 3_600_000).toISOString();
const when = (iso: string) => kst(iso).slice(5, 16).replace('-', '/').replace('T', ' ');
const DOW = ['일', '월', '화', '수', '목', '금', '토'];
const blockTime = (b: PlanBlockDto) => `${kst(b.start).slice(5, 10).replace('-', '/')}(${DOW[new Date(kst(b.start)).getUTCDay()]}) ${kst(b.start).slice(11, 16)}~${kst(b.end).slice(11, 16)}`;
const keyOf = (b: PlanBlockDto) => `${b.stepId}:${b.start}`;

interface Props {
  onError: (m: string) => void;
  onAccepted: () => void;
}

function StepForm({ g, s, tasks, onSave, onCancel }: { g: GoalTrackDto; s: TrackStepDto; tasks: GoalReviewDto['taskOptions']; onSave: (path: string, body: object) => void; onCancel: () => void }) {
  const [hours, setHours] = useState(s.estimateMin ? String(s.estimateMin / 60) : '');
  const [due, setDue] = useState(s.dueDate ?? '');
  const [ev, setEv] = useState(s.evidence ?? '');
  const [task, setTask] = useState(s.taskId ?? '');
  const id = (k: string) => `gt-${s.id}-${k}`;
  const min = Math.round(Number(hours) * 60);
  const bad = hours !== '' && !(min >= 10);
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        if (!bad) onSave(`/api/goal-review/${g.id}/steps/${s.id}`, { estimateMin: hours === '' ? null : min, dueDate: due || null, evidence: ev.trim() || null, taskId: task || null });
      }}
      noValidate
    >
      <div className="field">
        <label className="mono label" htmlFor={id('h')}>
          {T.estimate}
        </label>
        <input id={id('h')} inputMode="decimal" type="number" min="0.5" step="0.5" value={hours} onChange={(e) => setHours(e.target.value)} aria-invalid={bad} />
      </div>
      <div className="field">
        <label className="mono label" htmlFor={id('d')}>
          {T.due}
        </label>
        <input id={id('d')} type="date" value={due} onChange={(e) => setDue(e.target.value)} />
      </div>
      <div className="field">
        <label className="mono label" htmlFor={id('e')}>
          {T.evidence}
        </label>
        <input id={id('e')} value={ev} maxLength={300} placeholder={T.evidencePh} onChange={(e) => setEv(e.target.value)} />
      </div>
      <div className="field">
        <label className="mono label" htmlFor={id('t')}>
          {T.task}
        </label>
        <select id={id('t')} value={task} onChange={(e) => setTask(e.target.value)}>
          <option value="">{T.noTask}</option>
          {tasks.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title} · {t.status}
            </option>
          ))}
        </select>
      </div>
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={bad}>
          {T.save}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          {T.cancel}
        </button>
      </div>
    </form>
  );
}

function StepLine({ s, onEdit }: { s: TrackStepDto; onEdit: () => void }) {
  const state = s.status === 'skipped' ? T.skipped : s.backed ? T.backed(s.proof!) : s.status === 'done' ? T.claimed : s.task ? T.linked(s.task.title, s.task.result) : T.todo;
  return (
    <div className="line line-flat">
      <div className="line-main">
        <span>
          {s.seq}. {s.title}
        </span>
        <span className="line-meta mono">
          {[state, s.status === 'todo' && (s.estimateMin ? durKo(s.estimateMin) : T.noEstimate), s.status === 'todo' && s.dueDate && (s.overdueDays ? T.overdue(s.dueDate, s.overdueDays) : T.dueAt(s.dueDate))].filter(Boolean).join(' · ')}
        </span>
      </div>
      <div className="line-actions">
        <button type="button" className="btn btn-sm" aria-label={T.editOf(s.title)} onClick={onEdit}>
          {T.edit}
        </button>
      </div>
    </div>
  );
}

export function GoalTrackSection({ onError, onAccepted }: Props) {
  const [r, setR] = useState<GoalReviewDto | null>(null);
  const [p, setP] = useState<PatternsDto | null>(null);
  const [off, setOff] = useState<string | null>(null);
  const [edit, setEdit] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [accepted, setAccepted] = useState<string[]>([]);
  const [msg, setMsg] = useState('');
  const [rel, setRel] = useState<string | null>(null);
  useEffect(() => {
    Promise.all([api<GoalReviewDto>('/api/goal-review'), api<PatternsDto>('/api/patterns')])
      .then(([a, b]) => {
        setR(a);
        setP(b);
        const h = location.hash.slice(1);
        if (h === 'goaltrack' || h === 'patterns') requestAnimationFrame(() => document.getElementById(h)?.scrollIntoView({ block: 'start' }));
      })
      .catch((e) => setOff((e as Error).message));
  }, []);
  const call = async <X,>(f: Promise<X>, then: (x: X) => void) => {
    setBusy(true);
    setMsg('');
    try {
      then(await f);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const accept = (b: PlanBlockDto) =>
    call(api<{ created: boolean }>('/api/goal-review/accept', { method: 'POST', body: { goalId: b.goalId, stepId: b.stepId, start: b.start, end: b.end } }), (x) => {
      setAccepted((xs) => [...xs, keyOf(b)]);
      setMsg(x.created ? T.accepted : T.acceptedAgain);
      onAccepted();
    });
  const refresh = () =>
    call(api<GoalReviewDto>('/api/goal-review?fresh=1'), (x) => {
      setR(x);
      setAccepted([]);
    });

  return (
    <>
      <section className="section" id="goaltrack" aria-labelledby="h-goaltrack">
        <h2 id="h-goaltrack" className="section-title mono">
          {T.title}
        </h2>
        {off && <p className="note">{off}</p>}
        {!off && !r && <p className="mono note">{T.loading}</p>}
        {r && r.goals.length === 0 && (
          <p className="note">
            {T.empty}{' '}
            <a className="line-link" href="/settings#goals" onClick={linkHandler}>
              {T.toGoals}
            </a>
          </p>
        )}
        {r && r.goals.length > 0 && <p className="note">{T.lead}</p>}
        {r && r.needs.length > 0 && (
          <ul className="lines" aria-label={T.needs}>
            {r.needs.map((n) => (
              <li key={`${n.goalId}:${n.need}`} className="line line-flat">
                <span className="line-main">{n.ask}</span>
                <div className="line-actions">
                  {n.stepId ? (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setEdit(n.stepId);
                        requestAnimationFrame(() => document.getElementById(`gt-${n.stepId}-h`)?.focus());
                      }}
                    >
                      {T.answer}
                    </button>
                  ) : (
                    <a className="btn btn-sm" href="/settings#goals" onClick={linkHandler}>
                      {T.toGoals}
                    </a>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        <ul className="lines">
          {r?.goals.map((g, i) => (
            <li key={g.id}>
              <details className="line" open={i === 0 || g.steps.some((s) => s.id === edit) || undefined}>
                <summary>
                  <span className="line-main">{g.title}</span>
                  <span className="line-meta mono">{g.verified ? T.progress(g.verified.done, g.verified.total, g.claimed) : T.noSteps}</span>
                  <span className="line-time mono">{g.targetDate ?? ''}</span>
                </summary>
                <div className="line-body">
                  {(g.remainingMin > 0 || g.unknownEstimates > 0) && (
                    <p className="note">
                      {T.remaining(durKo(g.remainingMin), g.unknownEstimates)}
                      {g.capacity && ` ${T.capacity(g.capacity.until, durKo(g.capacity.freeMin), durKo(g.capacity.needMin), g.capacity.enough, g.capacity.partial)}`}
                    </p>
                  )}
                  {g.bottlenecks.length > 0 && (
                    <>
                      <p className="mono label">{T.why}</p>
                      <ul className="lines">
                        {g.bottlenecks.map((b) => (
                          <li key={b.kind + b.text} className="line line-flat">
                            <span className="line-main">
                              {b.text}
                              <span className="line-meta">
                                {T.basis}: {b.evidence}
                              </span>
                            </span>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                  <p className="mono label">{T.steps}</p>
                  {g.steps.map((s) =>
                    edit === s.id ? (
                      <StepForm
                        key={s.id}
                        g={g}
                        s={s}
                        tasks={r.taskOptions}
                        onCancel={() => setEdit(null)}
                        onSave={(path, body) =>
                          void call(api<GoalReviewDto>(path, { method: 'PUT', body }), (x) => {
                            setR(x);
                            setEdit(null);
                          })
                        }
                      />
                    ) : (
                      <StepLine key={s.id} s={s} onEdit={() => setEdit(s.id)} />
                    ),
                  )}
                  {rel === g.id ? (
                    <RelationPanel type="goal" id={g.id} onClose={() => setRel(null)} />
                  ) : (
                    <button type="button" className="btn btn-sm" aria-label={COPY.relations.openOf(g.title)} onClick={() => setRel(g.id)}>
                      {COPY.relations.open}
                    </button>
                  )}
                </div>
              </details>
            </li>
          ))}
        </ul>
        {r?.calendarNote && <p className="note">{r.calendarNote}</p>}
        {r?.plan && (
          <div aria-label={T.plan} role="group">
            <p className="mono label">
              {T.plan} {r.plan.from}~{r.plan.to}
            </p>
            {r.plan.blocks.length === 0 ? (
              <p className="note">{T.noBlocks}</p>
            ) : (
              <>
                <ul className="lines">
                  {r.plan.blocks.map((b) => (
                    <li key={keyOf(b)} className="line line-flat">
                      <span className="line-main">
                        {blockTime(b)}
                        <span className="line-meta">
                          {b.goalTitle} · {b.stepTitle}
                        </span>
                      </span>
                      <div className="line-actions">
                        <button type="button" className="btn btn-sm" disabled={busy || accepted.includes(keyOf(b))} aria-label={T.acceptOf(blockTime(b))} onClick={() => void accept(b)}>
                          {accepted.includes(keyOf(b)) ? T.acceptedShort : T.accept}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
                <table className="report-table">
                  <thead>
                    <tr>
                      <th scope="col">{T.diffItem}</th>
                      <th scope="col">{T.before}</th>
                      <th scope="col">{T.after}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.plan.diff.map((d) => (
                      <tr key={d.goalId}>
                        <th scope="row">{T.leftOf(d.title)}</th>
                        <td data-label={T.before}>{durKo(d.remainingMin)}</td>
                        <td data-label={T.after}>{durKo(d.leftMin)}</td>
                      </tr>
                    ))}
                    <tr>
                      <th scope="row">{T.freeTime}</th>
                      <td data-label={T.before}>{durKo(r.plan.freeBeforeMin)}</td>
                      <td data-label={T.after}>{durKo(r.plan.freeAfterMin)}</td>
                    </tr>
                  </tbody>
                </table>
              </>
            )}
            <p className="note">{T.planNote}</p>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void refresh()}>
              {T.refresh}
            </button>
          </div>
        )}
        <p className="note" role="status">
          {msg}
        </p>
      </section>

      {p && (
        <section className="section" id="patterns" aria-labelledby="h-patterns">
          <h2 id="h-patterns" className="section-title mono">
            {T.patterns}
          </h2>
          <p className="note">{T.patternsLead(p.since)}</p>
          {p.conflicts.map((c) => (
            <div key={c.key} className="card" role="group" aria-label={c.title}>
              <p>{c.title}</p>
              <p className="note">
                {T.was}: {c.before}
                <br />
                {T.now}: {c.after}
              </p>
              <p>{c.ask}</p>
              <div className="actions">
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void call(api<PatternsDto>('/api/patterns/conflict', { method: 'POST', body: { key: c.key, choice: 'change' } }), setP)}>
                  {c.changeLabel}
                </button>
                <button type="button" className="btn" disabled={busy} onClick={() => void call(api<PatternsDto>('/api/patterns/conflict', { method: 'POST', body: { key: c.key, choice: 'keep' } }), setP)}>
                  {T.keep}
                </button>
              </div>
            </div>
          ))}
          {p.failures.length + p.behaviors.length + p.conflicts.length === 0 && <p className="note">{T.patternsEmpty}</p>}
          <ul className="lines">
            {p.failures.map((f) => (
              <li key={f.key} className="line line-flat">
                <span className="line-main">
                  {f.service} {f.task} · {f.stage}
                  <span className="line-meta">
                    {T.failure(f.count, when(f.firstAt), when(f.lastAt))}
                    {f.avgRecoveryMin !== null && ` · ${T.recovery(durKo(f.avgRecoveryMin))}`}
                  </span>
                </span>
                <span className="line-meta mono" data-state={f.unresolved ? 'failed' : undefined}>
                  {f.unresolved ? T.unresolved : T.resolved}
                </span>
              </li>
            ))}
            {p.behaviors.map((b) => (
              <li key={b.key} className="line line-flat">
                <span className="line-main">
                  {b.label}
                  <span className="line-meta">{T.failure(b.count, when(b.firstAt), when(b.lastAt))}</span>
                </span>
              </li>
            ))}
          </ul>
          {p.unknownRuns > 0 && <p className="note">{T.unknownRuns(p.unknownRuns)}</p>}
        </section>
      )}
    </>
  );
}
