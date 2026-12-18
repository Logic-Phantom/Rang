// R50-05 작업함 · 프로젝트: 목표·저장소·자동화·HQ·배포·문서·다음 행동을 연결하고, 커밋·병합·테스트·배포·운영 확인을 따로 기록한다.
import { useEffect, useState } from 'react';
import { PROJECT_EVENT_KINDS, PROJECT_EVENT_LABEL, PROJECT_STATUS_LABEL, type ProjectEventKind, type ProjectEventStatus, type ProjectOverviewDto } from '@shared/projects';
import { COPY } from '@/copy';
import { api } from '@/lib/api';
import { HandoffPanel } from './HandoffPanel';
import { RelationPanel } from './RelationPanel';

const T = COPY.projects;
const when = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() + 9 * 3_600_000).toISOString().slice(5, 16).replace('-', '/').replace('T', ' ') : '-');
interface ListDto {
  items: ProjectOverviewDto[];
  workflows: { key: string; label: string }[];
  goals: { id: string; title: string }[];
}
interface Form {
  id: string | null;
  name: string;
  aliases: string;
  goalId: string;
  repo: string;
  workflowKey: string;
  hqKey: string;
  deployUrl: string;
  docs: string;
  nextAction: string;
}
const blank: Form = { id: null, name: '', aliases: '', goalId: '', repo: '', workflowKey: '', hqKey: '', deployUrl: '', docs: '', nextAction: '' };
const toForm = (p: ProjectOverviewDto): Form => ({ id: p.id, name: p.name, aliases: p.aliases.join(', '), goalId: p.goalId ?? '', repo: p.repo ?? '', workflowKey: p.workflowKey ?? '', hqKey: p.hqKey ?? '', deployUrl: p.deployUrl ?? '', docs: p.docs.map((d) => `${d.title} ${d.url}`).join('\n'), nextAction: p.nextAction ?? '' });

export function ProjectSection({ onError }: { onError: (m: string) => void }) {
  const [d, setD] = useState<ListDto | null>(null);
  const [off, setOff] = useState<string | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [rec, setRec] = useState<{ id: string; kind: ProjectEventKind; status: ProjectEventStatus; detail: string } | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  // 채팅 링크(/tasks?handoff=ID#projects)로 오면 문서를 바로 연다
  const [deep] = useState(() => new URLSearchParams(location.search).get('handoff'));
  const [panel, setPanel] = useState<{ id: string; kind: 'handoff' | 'rel' } | null>(deep ? { id: deep, kind: 'handoff' } : null);
  const load = () =>
    api<ListDto>('/api/projects')
      .then((x) => {
        setD(x);
        setOff(null);
      })
      .catch((e) => setOff((e as Error).message));
  useEffect(() => {
    // /tasks#projects 바로가기: 지연 로드된 뒤 그 위치로
    void load().then(() => location.hash === '#projects' && requestAnimationFrame(() => (document.querySelector('#projects .rel-panel') ?? document.getElementById('projects'))?.scrollIntoView({ block: 'start' })));
  }, []);
  const call = async (p: Promise<unknown>) => {
    try {
      await p;
      await load();
      return true;
    } catch (e) {
      onError((e as Error).message);
      return false;
    }
  };
  const save = async () => {
    if (!form) return;
    const docs = form.docs
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const i = l.lastIndexOf(' ');
        return i > 0 ? { title: l.slice(0, i).trim(), url: l.slice(i + 1) } : { title: l, url: l };
      });
    const body = { name: form.name, aliases: form.aliases.split(',').map((a) => a.trim()).filter(Boolean), goalId: form.goalId || null, repo: form.repo || null, workflowKey: form.workflowKey || null, hqKey: form.hqKey || null, deployUrl: form.deployUrl || null, docs, nextAction: form.nextAction || null };
    if (await call(api(form.id ? `/api/projects/${form.id}` : '/api/projects', { method: form.id ? 'PATCH' : 'POST', body }))) setForm(null);
  };
  const field = (k: keyof Form, label: string, ph = '') => (
    <div className="field">
      <label htmlFor={`pj-${k}`}>{label}</label>
      <input id={`pj-${k}`} value={form![k] ?? ''} placeholder={ph} onChange={(e) => setForm({ ...form!, [k]: e.target.value })} />
    </div>
  );

  return (
    <section className="section" id="projects" aria-label={T.title}>
      <h2 className="section-title mono">
        {T.title} <span>{d?.items.length ?? 0}</span>
      </h2>
      <p className="note">{T.lead}</p>
      {off && <p className="mono note">{off}</p>}
      {d && !form && (
        <button type="button" className="btn btn-sm" onClick={() => setForm(blank)}>
          {T.add}
        </button>
      )}
      {d && form && (
        <form
          className="card-lite"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {field('name', T.f.name)}
          {field('aliases', T.f.aliases, '쉼표로 구분')}
          <div className="field">
            <label htmlFor="pj-goal">{T.f.goal}</label>
            <select id="pj-goal" value={form.goalId} onChange={(e) => setForm({ ...form, goalId: e.target.value })}>
              <option value="">-</option>
              {d.goals.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.title}
                </option>
              ))}
            </select>
          </div>
          {field('repo', T.f.repo, 'owner/name')}
          <div className="field">
            <label htmlFor="pj-wf">{T.f.workflow}</label>
            <select id="pj-wf" value={form.workflowKey} onChange={(e) => setForm({ ...form, workflowKey: e.target.value })}>
              <option value="">-</option>
              {d.workflows.map((w) => (
                <option key={w.key} value={w.key}>
                  {w.label}
                </option>
              ))}
            </select>
          </div>
          {field('hqKey', T.f.hq, 'HQ 프로젝트 번호나 이름')}
          {field('deployUrl', T.f.deploy, 'https://')}
          <div className="field">
            <label htmlFor="pj-docs">{T.f.docs}</label>
            <textarea id="pj-docs" rows={2} value={form.docs} placeholder="제목 https://…(한 줄에 하나)" onChange={(e) => setForm({ ...form, docs: e.target.value })} />
          </div>
          {field('nextAction', T.f.next)}
          <div className="actions">
            <button type="submit" className="btn btn-primary" disabled={!form.name.trim()}>
              {T.save}
            </button>
            <button type="button" className="btn" onClick={() => setForm(null)}>
              {T.cancel}
            </button>
          </div>
        </form>
      )}
      {d?.items.length === 0 && !form && <p className="mono note">{T.empty}</p>}
      <ul className="lines">
        {d?.items.map((p) => (
          <li key={p.id}>
            <details className="line" open={deep === p.id || undefined}>
              <summary>
                <span className="line-main">
                  {p.name}
                  {p.opsUnverified && <span className="tag">{T.opsUnverified}</span>}
                </span>
                <span className="line-meta mono">{p.recommend ? `${T.next}: ${p.recommend.action}` : T.noNext}</span>
              </summary>
              <div className="line-body">
                {p.goal && (
                  <p className="note">
                    {T.f.goal}: {p.goal.title} {p.goal.progress ?? ''}
                  </p>
                )}
                {p.recommend && <p className="note">{T.why(p.recommend.why)}</p>}
                <p className="note">{p.lastVerified ? T.lastVerified(p.lastVerified.label, when(p.lastVerified.at), p.lastVerified.detail) : T.noVerified}</p>
                <ul className="lines">
                  {[...Object.values(p.stages), ...(p.workflow ? [p.workflow] : []), ...(p.hq ? [p.hq] : [])].map((s) => (
                    <li key={s.label} className="line line-flat">
                      <span className="line-meta mono">
                        {s.label} · {s.detail} · {when(s.at)}
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="note">
                  {T.cannot}: {p.cannotVerify.join(' ')}
                </p>
                {(p.repo || p.deployUrl || p.docs.length > 0) && (
                  <p className="note">
                    {p.repo && <span className="mono">{p.repo} </span>}
                    {p.deployUrl && (
                      <a href={p.deployUrl} target="_blank" rel="noreferrer">
                        {T.f.deploy}
                      </a>
                    )}{' '}
                    {p.docs.map((doc) => (
                      <a key={doc.url} href={doc.url} target="_blank" rel="noreferrer">
                        {doc.title}{' '}
                      </a>
                    ))}
                  </p>
                )}
                {rec?.id === p.id ? (
                  <form
                    className="search-row"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void call(api(`/api/projects/${p.id}/events`, { method: 'POST', body: { kind: rec.kind, status: rec.status, detail: rec.detail || null } })).then((ok) => ok && setRec(null));
                    }}
                  >
                    <div className="field">
                      <label htmlFor={`pe-k-${p.id}`}>{T.kind}</label>
                      <select id={`pe-k-${p.id}`} value={rec.kind} onChange={(e) => setRec({ ...rec, kind: e.target.value as ProjectEventKind })}>
                        {PROJECT_EVENT_KINDS.map((k) => (
                          <option key={k} value={k}>
                            {PROJECT_EVENT_LABEL[k]}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor={`pe-s-${p.id}`}>{T.status}</label>
                      <select id={`pe-s-${p.id}`} value={rec.status} onChange={(e) => setRec({ ...rec, status: e.target.value as ProjectEventStatus })}>
                        {(['ok', 'failed', 'pending', 'unknown'] as const).map((s) => (
                          <option key={s} value={s}>
                            {PROJECT_STATUS_LABEL[s]}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor={`pe-d-${p.id}`}>{T.detail}</label>
                      <input id={`pe-d-${p.id}`} value={rec.detail} maxLength={300} onChange={(e) => setRec({ ...rec, detail: e.target.value })} />
                    </div>
                    <button className="btn" type="submit">
                      {T.record}
                    </button>
                  </form>
                ) : null}
                {p.events.length > 0 && (
                  <ul className="lines" aria-label={T.history}>
                    {p.events.slice(0, 8).map((e) => (
                      <li key={e.id} className="line line-flat">
                        <span className="line-meta mono">
                          {when(e.at)} · {PROJECT_EVENT_LABEL[e.kind]} · {PROJECT_STATUS_LABEL[e.status]}
                          {e.detail ? ` · ${e.detail}` : ''}
                        </span>
                        <button type="button" className="btn btn-sm" aria-label={T.removeEvent} onClick={() => void call(api(`/api/projects/${p.id}/events/${e.id}`, { method: 'DELETE' }))}>
                          ×
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {panel?.id === p.id && (panel.kind === 'handoff' ? <HandoffPanel projectId={p.id} onClose={() => setPanel(null)} onChanged={() => void load()} /> : <RelationPanel type="project" id={p.id} onClose={() => setPanel(null)} onChanged={() => void load()} />)}
                {confirm === p.id ? (
                  <div className="line-actions confirm" role="group" aria-label={T.deleteConfirm}>
                    <span className="mono">{T.deleteConfirm}</span>
                    <button className="btn btn-primary" type="button" onClick={() => void call(api(`/api/projects/${p.id}`, { method: 'DELETE' })).then(() => setConfirm(null))}>
                      {COPY.memory.confirmYes}
                    </button>
                    <button className="btn" type="button" onClick={() => setConfirm(null)}>
                      {COPY.memory.confirmNo}
                    </button>
                  </div>
                ) : (
                  <div className="line-actions">
                    <button type="button" className="btn btn-sm" onClick={() => setPanel({ id: p.id, kind: 'handoff' })}>
                      {COPY.devHandoff.open}
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => setPanel({ id: p.id, kind: 'rel' })}>
                      {COPY.relations.open}
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => setRec({ id: p.id, kind: 'deploy', status: 'ok', detail: '' })}>
                      {T.record}
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => setForm(toForm(p))}>
                      {T.edit}
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => setConfirm(p.id)}>
                      {COPY.settings.remove}
                    </button>
                  </div>
                )}
              </div>
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}
