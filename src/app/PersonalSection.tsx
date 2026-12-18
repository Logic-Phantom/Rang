// R50-04 설정 · 모드와 행동 관찰. 모드는 서버 상태(새로고침해도 유지), 관찰은 기본 꺼짐·확인해야 기억.
import { useEffect, useState } from 'react';
import { ACTIVITY_MODES, MODE_DESC, MODE_LABEL, OVERLAY_MODES, type Mode, type ModeStateDto, type ObservationDto, type ObservePrefsDto } from '@shared/personal';
import { COPY } from '@/copy';
import { api } from '@/lib/api';
import { applyModes, refreshModes, useModes } from '@/lib/modes';
import { Section } from './controls';

const M = COPY.modes;
const O = COPY.observe;
const hm = (iso: string) => new Date(new Date(iso).getTime() + 9 * 3_600_000).toISOString().slice(11, 16);
const md = (iso: string) => new Date(new Date(iso).getTime() + 9 * 3_600_000).toISOString().slice(5, 10).replace('-', '/');
type M1 = Exclude<Mode, 'general'>;

export function ModeSection({ onMsg }: { onMsg: (m: string) => void }) {
  const st = useModes();
  const [mode, setMode] = useState<M1>('focus');
  const [minutes, setMinutes] = useState(120);
  useEffect(() => {
    void refreshModes();
  }, []);
  const call = async (p: Promise<{ state: ModeStateDto; ended: { text: string }[] }>) => {
    try {
      const r = await p;
      applyModes(r.state);
      onMsg(r.ended.length ? r.ended.map((e) => e.text).join(' / ') : COPY.settings.saved);
    } catch (e) {
      onMsg((e as Error).message);
    }
  };
  if (!st.on) return null;
  return (
    <Section title={M.title} id="modes">
      <p className="note">{M.lead}</p>
      <div className="search-row">
        <div className="field">
          <label htmlFor="mode-pick">{M.title}</label>
          <select id="mode-pick" value={mode} onChange={(e) => setMode(e.target.value as M1)}>
            {[...ACTIVITY_MODES, ...OVERLAY_MODES].map((m) => (
              <option key={m} value={m}>
                {MODE_LABEL[m]} — {MODE_DESC[m]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="mode-min">{M.duration}</label>
          <select id="mode-min" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
            {M.durations.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => void call(api('/api/modes', { method: 'POST', body: { mode, minutes: minutes || null } }))}>
          {M.start}
        </button>
      </div>
      <h3 className="mono note">{M.active}</h3>
      {st.active.length === 0 && <p className="mono note">{M.none}</p>}
      <ul className="lines">
        {st.active.map((a) => (
          <li key={a.mode} className="line line-flat">
            <div className="line-main">
              <span>{MODE_LABEL[a.mode]}</span>
              <span className="line-meta mono">
                {hm(a.since)} · {a.until ? M.until(hm(a.until)) : M.forever} · {MODE_DESC[a.mode]}
              </span>
            </div>
            <div className="line-actions">
              <button type="button" className="btn btn-sm" onClick={() => void call(api(`/api/modes/${a.mode}`, { method: 'DELETE' }))}>
                {M.end}
              </button>
            </div>
          </li>
        ))}
      </ul>
      {st.active.length > 1 && (
        <button type="button" className="btn btn-sm" onClick={() => void call(api('/api/modes/all', { method: 'DELETE' }))}>
          {M.endAll}
        </button>
      )}
      {st.lastSummary && (
        <p className="note pre">
          {M.lastSummary}: {st.lastSummary.text}
        </p>
      )}
    </Section>
  );
}

export function ObserveSection({ onMsg }: { onMsg: (m: string) => void }) {
  const [d, setD] = useState<{ prefs: ObservePrefsDto; items: ObservationDto[] } | null>(null);
  const [edit, setEdit] = useState<{ id: string; label: string } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const load = () =>
    api<{ prefs: ObservePrefsDto; items: ObservationDto[] }>('/api/observations')
      .then(setD)
      .catch(() => setD(null));
  useEffect(() => {
    void load();
  }, []);
  const call = async (p: Promise<unknown>, ok = COPY.settings.saved) => {
    try {
      await p;
      onMsg(ok);
      await load();
    } catch (e) {
      onMsg((e as Error).message);
    }
  };
  if (!d) return null;
  return (
    <Section title={O.title} id="observe">
      <p className="note">{O.lead}</p>
      <label className="check">
        <input type="checkbox" checked={d.prefs.on} onChange={(e) => void call(api('/api/observations/prefs', { method: 'PUT', body: { on: e.target.checked } }))} />
        {O.on}
      </label>
      <div className="field">
        <label htmlFor="obs-min">{O.minDays}</label>
        <select id="obs-min" value={d.prefs.minDays} onChange={(e) => void call(api('/api/observations/prefs', { method: 'PUT', body: { minDays: Number(e.target.value) } }))}>
          {[2, 3, 4, 5, 7].map((n) => (
            <option key={n} value={n}>
              {O.days(n)}
            </option>
          ))}
        </select>
      </div>
      {d.items.length === 0 && <p className="mono note">{O.empty}</p>}
      <ul className="lines">
        {d.items.map((o) => (
          <li key={o.id} className="line line-flat">
            <div className="line-main">
              <span>
                {o.label} <span className="mono">[{O.status[o.status]}]</span>
              </span>
              <span className="line-meta mono">{O.meta(o.count, md(o.firstAt), md(o.lastAt), md(o.expiresAt))}</span>
              <span className="note">
                {o.evidence} · {o.criterion}
              </span>
              {edit?.id === o.id && (
                <form
                  className="search-row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void call(api(`/api/observations/${o.id}/confirm`, { method: 'POST', body: { label: edit.label } }));
                    setEdit(null);
                  }}
                >
                  <div className="field">
                    <label className="sr-only" htmlFor={`obs-${o.id}`}>
                      {O.edit}
                    </label>
                    <input id={`obs-${o.id}`} value={edit.label} maxLength={120} onChange={(e) => setEdit({ id: o.id, label: e.target.value })} />
                  </div>
                  <button className="btn" type="submit" disabled={!edit.label.trim()}>
                    {O.confirm}
                  </button>
                </form>
              )}
            </div>
            <div className="line-actions">
              {(o.status === 'proposed' || o.status === 'watching') && (
                <>
                  <button type="button" className="btn btn-sm" onClick={() => void call(api(`/api/observations/${o.id}/confirm`, { method: 'POST', body: {} }))}>
                    {O.confirm}
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => setEdit({ id: o.id, label: o.label })}>
                    {O.edit}
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => void call(api(`/api/observations/${o.id}/reject`, { method: 'POST' }))}>
                    {O.reject}
                  </button>
                </>
              )}
              <button type="button" className="btn btn-sm" onClick={() => void call(api(`/api/observations/${o.id}`, { method: 'DELETE' }))}>
                {O.remove}
              </button>
            </div>
          </li>
        ))}
      </ul>
      {confirmReset ? (
        <div className="line-actions confirm" role="group" aria-label={O.resetConfirm}>
          <span className="mono">{O.resetConfirm}</span>
          <button
            className="btn btn-primary"
            type="button"
            onClick={() => {
              setConfirmReset(false);
              void call(api('/api/observations/reset', { method: 'POST' }));
            }}
          >
            {COPY.memory.confirmYes}
          </button>
          <button className="btn" type="button" onClick={() => setConfirmReset(false)}>
            {COPY.memory.confirmNo}
          </button>
        </div>
      ) : (
        <button type="button" className="btn btn-sm" onClick={() => setConfirmReset(true)}>
          {O.reset}
        </button>
      )}
    </Section>
  );
}

export function PersonalSection({ onMsg }: { onMsg: (m: string) => void }) {
  return (
    <>
      <ModeSection onMsg={onMsg} />
      <ObserveSection onMsg={onMsg} />
    </>
  );
}
