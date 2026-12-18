// R50-03 설정 · 조건부 자동화: 예제/문장 → 미리보기·모의 실행 → 저장. 켜기/끄기·쿨다운 편집·모의 실행·실행 이력·삭제.
import { useEffect, useState } from 'react';
import type { AutomationDraftDto, AutomationDto, AutomationRunDto } from '@shared/automation';
import { COPY } from '@/copy';
import { api } from '@/lib/api';
import { Section } from './controls';

const T = COPY.automation;
const when = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() + 9 * 3_600_000).toISOString().slice(5, 16).replace('-', '/').replace('T', ' ') : '-');
interface ListDto {
  items: AutomationDto[];
  templates: { id: string; label: string; text: string }[];
}

export function AutomationSection({ onMsg }: { onMsg: (m: string) => void }) {
  const [list, setList] = useState<ListDto | null>(null);
  const [off, setOff] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [draft, setDraft] = useState<{ draft: AutomationDraftDto; dry: { facts: string[]; result: string } } | null>(null);
  const [runs, setRuns] = useState<Record<string, AutomationRunDto[]>>({});
  const [confirm, setConfirm] = useState<string | null>(null);
  const load = () =>
    api<ListDto>('/api/automations')
      .then((d) => {
        setList(d);
        setOff(null);
      })
      .catch((e) => setOff((e as Error).message));
  useEffect(() => {
    void load();
  }, []);
  const call = async <R,>(p: Promise<R>, ok?: string) => {
    try {
      const r = await p;
      if (ok) onMsg(ok);
      return r;
    } catch (e) {
      onMsg((e as Error).message);
      return null;
    }
  };
  const preview = async (t: string) => {
    setText(t);
    setDraft(await call(api<{ draft: AutomationDraftDto; dry: { facts: string[]; result: string } }>('/api/automations/preview', { method: 'POST', body: { text: t } })));
  };
  const save = async () => {
    if (!draft) return;
    const { name, template, spec, cooldownMin, maxRuns } = draft.draft;
    if (await call(api('/api/automations', { method: 'POST', body: { name, template, spec, cooldownMin, maxRuns } }), T.saved)) {
      setDraft(null);
      setText('');
      void load();
    }
  };
  const patch = async (a: AutomationDto, body: Partial<Pick<AutomationDto, 'enabled' | 'cooldownMin'>>) => {
    if (await call(api(`/api/automations/${a.id}`, { method: 'PATCH', body }), COPY.settings.saved)) void load();
  };
  const showRuns = async (a: AutomationDto) => {
    if (runs[a.id]) return setRuns(({ [a.id]: _x, ...rest }) => rest);
    const r = await call(api<AutomationRunDto[]>(`/api/automations/${a.id}/runs`));
    if (r) setRuns((x) => ({ ...x, [a.id]: r }));
  };
  const dry = async (a: AutomationDto) => {
    const r = await call(api<{ result: string; facts: string[] }>(`/api/automations/${a.id}/dry-run`, { method: 'POST' }));
    if (r) onMsg(`${T.dry}: ${r.facts.join(' / ')} → ${r.result}`);
  };
  const remove = async (a: AutomationDto) => {
    if (await call(api(`/api/automations/${a.id}`, { method: 'DELETE' }), T.deleted)) {
      setConfirm(null);
      void load();
    }
  };

  return (
    <Section title={T.title} id="automations">
      <p className="note">{T.lead}</p>
      {off && <p className="mono note">{off}</p>}
      {list && (
        <>
          <div className="chips" role="group" aria-label={T.examples}>
            {list.templates.map((t) => (
              <button key={t.id} type="button" className="btn btn-sm" onClick={() => void preview(t.text)}>
                {t.label}
              </button>
            ))}
          </div>
          <form
            className="search-row"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) void preview(text.trim());
            }}
          >
            <div className="field">
              <label className="sr-only" htmlFor="auto-text">
                {T.title}
              </label>
              <input id="auto-text" value={text} onChange={(e) => setText(e.target.value)} placeholder={T.placeholder} maxLength={300} />
            </div>
            <button className="btn" type="submit" disabled={!text.trim()}>
              {T.preview}
            </button>
          </form>
          {draft && (
            <div className="card-lite" role="region" aria-label={T.preview}>
              <p className="note pre mono">{draft.draft.preview}</p>
              {draft.draft.notes.map((n) => (
                <p key={n} className="note">
                  {n}
                </p>
              ))}
              <p className="note">
                {T.dry}: {draft.dry.facts.join(' / ')} → {draft.dry.result}
              </p>
              <div className="actions">
                <button type="button" className="btn btn-primary" onClick={() => void save()}>
                  {T.save}
                </button>
                <button type="button" className="btn" onClick={() => setDraft(null)}>
                  {T.discard}
                </button>
              </div>
            </div>
          )}
          {list.items.length === 0 && <p className="mono note">{T.empty}</p>}
          <ul className="lines">
            {list.items.map((a) => (
              <li key={a.id} className="line line-flat" data-confirm={confirm === a.id}>
                <div className="line-main">
                  <span>{a.name}</span>
                  <span className="line-meta mono">{[a.enabled ? T.on : T.off, a.risk === 'A2' ? T.needsApproval : null, T.count(a.runCount, a.maxRuns), `${T.last} ${when(a.lastFiredAt)}`].filter(Boolean).join(' · ')}</span>
                  <span className="note pre">{a.preview}</span>
                  {runs[a.id] && (
                    <ul className="lines" aria-label={T.history}>
                      {runs[a.id]!.length === 0 && <li className="empty">{T.noRuns}</li>}
                      {runs[a.id]!.map((r) => (
                        <li key={r.id} className="line line-flat">
                          <span className="line-meta mono">
                            {when(r.at)} · {r.mode === 'dry' ? T.dry : T.outcome[r.outcome]} · {r.detail}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                {confirm === a.id ? (
                  <div className="line-actions confirm" role="group" aria-label={T.deleteConfirm}>
                    <span className="mono">{T.deleteConfirm}</span>
                    <button className="btn btn-primary" type="button" onClick={() => void remove(a)}>
                      {COPY.memory.confirmYes}
                    </button>
                    <button className="btn" type="button" onClick={() => setConfirm(null)}>
                      {COPY.memory.confirmNo}
                    </button>
                  </div>
                ) : (
                  <div className="line-actions">
                    <button className="btn btn-sm" type="button" onClick={() => void patch(a, { enabled: !a.enabled })}>
                      {a.enabled ? T.turnOff : T.turnOn}
                    </button>
                    <label className="sr-only" htmlFor={`cd-${a.id}`}>
                      {T.cooldown}
                    </label>
                    <select id={`cd-${a.id}`} className="mono" value={a.cooldownMin} onChange={(e) => void patch(a, { cooldownMin: Number(e.target.value) })}>
                      {[...new Set([30, 60, 360, 720, 1440, a.cooldownMin])].sort((x, y) => x - y).map((m) => (
                        <option key={m} value={m}>
                          {T.cooldownOpt(m)}
                        </option>
                      ))}
                    </select>
                    <button className="btn btn-sm" type="button" onClick={() => void dry(a)}>
                      {T.dry}
                    </button>
                    <button className="btn btn-sm" type="button" aria-expanded={!!runs[a.id]} onClick={() => void showRuns(a)}>
                      {T.history}
                    </button>
                    <button className="btn btn-sm" type="button" onClick={() => setConfirm(a.id)}>
                      {COPY.settings.remove}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </Section>
  );
}
