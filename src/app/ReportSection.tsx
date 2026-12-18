// R60-01 기록 › 보고서: 월·연 선택, 이전 기간과 나란히, 근거로 이동, 내보내기, 월별 집계 보관·끄기·지우기.
import { useCallback, useEffect, useState } from 'react';
import { coverageText, reportMarkdown, type ReportDto, type ReportPrefs, type ReportSectionDto } from '@shared/report';
import { COPY } from '@/copy';
import { api } from '@/lib/api';
import { linkHandler } from '@/lib/router';

const T = COPY.report;
const kst = () => new Date(Date.now() + 9 * 3_600_000).toISOString();
interface StatusDto {
  prefs: ReportPrefs;
  start: string;
  stored: { month: string; sections: number; updated_at: string }[];
}

export function saveFile(name: string, text: string, type: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function Section({ s, r, onTimeline }: { s: ReportSectionDto; r: ReportDto; onTimeline: (from: string, to: string, cat: string) => void }) {
  return (
    <details className="line report-sec" open={s.coverage.state !== 'none' && s.rows.length > 0 && ['fixedcost', 'tasks'].includes(s.id)}>
      <summary>
        <span className="line-main">{s.title}</span>
        <span className="line-meta mono">{s.coverage.state === 'none' ? s.coverage.note : s.rows[0] ? `${s.rows[0].value}${s.coverage.state === 'partial' ? ` · ${T.partial}` : ''}` : T.empty}</span>
      </summary>
      <div className="line-body">
        {s.rows.length > 0 && (
          <table className="report-table">
            <thead>
              <tr>
                <th scope="col">{T.item}</th>
                <th scope="col">{r.label}</th>
                <th scope="col">{r.prevLabel}</th>
                <th scope="col">{T.delta}</th>
              </tr>
            </thead>
            <tbody>
              {s.rows.map((x) => (
                <tr key={x.label}>
                  <th scope="row">{x.label}</th>
                  <td>{x.value}</td>
                  <td data-label={r.prevLabel}>{x.prev ?? '-'}</td>
                  <td data-label={T.delta}>{x.delta ?? '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="note">
          {T.coverage}: {coverageText(s.coverage)}
          <br />
          {T.prevCoverage}: {coverageText(s.prevCoverage)}
        </p>
        {s.notes.map((n) => (
          <p key={n} className="note">
            {n}
          </p>
        ))}
        {s.evidence.length > 0 && (
          <>
            <p className="mono label">{T.evidence}</p>
            <ul className="lines">
              {s.evidence.map((e, i) => (
                <li key={i} className="line line-flat">
                  <span className="line-main">
                    {e.href?.startsWith('/') ? (
                      <a className="line-link" href={e.href} onClick={linkHandler}>
                        {e.label}
                      </a>
                    ) : e.href ? (
                      <a className="line-link" href={e.href} target="_blank" rel="noreferrer noopener">
                        {e.label}
                      </a>
                    ) : (
                      e.label
                    )}
                    {e.at && <span className="line-meta mono">{e.at}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
        {s.timeline && s.coverage.state !== 'none' && (
          <button type="button" className="btn btn-sm" onClick={() => onTimeline(r.from, r.to, s.timeline!)}>
            {T.timeline}
          </button>
        )}
      </div>
    </details>
  );
}

export function ReportSection({ onTimeline, onError }: { onTimeline: (from: string, to: string, cat: string) => void; onError: (m: string) => void }) {
  const now = kst();
  const q = new URLSearchParams(location.search).get('report') ?? '';
  const [kind, setKind] = useState<'month' | 'year'>(/^\d{4}$/.test(q) ? 'year' : 'month');
  const [month, setMonth] = useState(/^\d{4}-\d{2}$/.test(q) ? q : now.slice(0, 7));
  const [year, setYear] = useState(/^\d{4}$/.test(q) ? q : now.slice(0, 4));
  const [r, setR] = useState<ReportDto | null>(null);
  const [off, setOff] = useState<string | null>(null);
  const [st, setSt] = useState<StatusDto | null>(null);
  const [confirm, setConfirm] = useState(false);
  const period = kind === 'month' ? month : year;
  const load = useCallback(() => {
    if (!/^\d{4}(-\d{2})?$/.test(period)) return;
    let live = true;
    setR(null);
    setOff(null);
    api<ReportDto>(`/api/reports?kind=${kind}&period=${period}`)
      .then((x) => live && setR(x))
      .catch((e) => live && setOff((e as Error).message));
    return () => {
      live = false;
    };
  }, [kind, period]);
  useEffect(load, [load]);
  useEffect(() => {
    api<StatusDto>('/api/reports/status')
      .then(setSt)
      .catch(() => setSt(null));
  }, []);
  const manage = async (p: Promise<StatusDto>) => {
    try {
      setSt(await p);
      setConfirm(false);
      load();
    } catch (e) {
      onError((e as Error).message);
    }
  };
  const firstYear = Number((st?.start ?? now).slice(0, 4));
  const years = Array.from({ length: Number(now.slice(0, 4)) - firstYear + 2 }, (_, i) => String(Number(now.slice(0, 4)) - i));

  return (
    <section className="section" id="report" aria-labelledby="h-report">
      <h2 id="h-report" className="mono label">
        {T.title}
      </h2>
      <p className="note">{T.lead}</p>
      <div className="filter-row">
        <div className="field field-kind">
          <label className="mono label" htmlFor="rp-kind">
            {T.kind}
          </label>
          <select id="rp-kind" value={kind} onChange={(e) => setKind(e.target.value as 'month' | 'year')}>
            <option value="month">{T.month}</option>
            <option value="year">{T.year}</option>
          </select>
        </div>
        <div className="field field-kind">
          <label className="mono label" htmlFor="rp-period">
            {T.period}
          </label>
          {kind === 'month' ? (
            <input id="rp-period" type="month" value={month} max={now.slice(0, 7)} onChange={(e) => setMonth(e.target.value)} />
          ) : (
            <select id="rp-period" value={year} onChange={(e) => setYear(e.target.value)}>
              {years.map((y) => (
                <option key={y}>{y}</option>
              ))}
            </select>
          )}
        </div>
      </div>
      {off && (
        <p className="note" role="status">
          {off}
        </p>
      )}
      {!r && !off && <p className="mono note">{T.loading}</p>}
      {r && (
        <>
          {r.notes.map((n) => (
            <p key={n} className="note">
              {n}
            </p>
          ))}
          <div className="lines">
            {r.sections.map((s) => (
              <Section key={`${r.period}:${s.id}`} s={s} r={r} onTimeline={onTimeline} />
            ))}
          </div>
          <div className="actions">
            <button type="button" className="btn" onClick={() => saveFile(`rang-report-${r.period}.md`, reportMarkdown(r), 'text/markdown')}>
              {T.exportMd}
            </button>
            <button type="button" className="btn" onClick={() => saveFile(`rang-report-${r.period}.json`, JSON.stringify(r, null, 2), 'application/json')}>
              {T.exportJson}
            </button>
          </div>
          <p className="note">{T.exportNote}</p>
        </>
      )}
      {st && (
        <details className="line">
          <summary>
            <span className="line-main">{T.store}</span>
            <span className="line-meta mono">{st.prefs.on ? T.storedOn(st.stored.length) : T.storedOff(st.stored.length)}</span>
          </summary>
          <div className="line-body">
            <p className="note">{T.storeLead}</p>
            <div className="filter-row">
              <div className="field field-kind">
                <label className="mono label" htmlFor="rp-keep">
                  {T.keep}
                </label>
                <select id="rp-keep" value={st.prefs.keepMonths} onChange={(e) => void manage(api('/api/reports/prefs', { method: 'PUT', body: { keepMonths: Number(e.target.value) } }))}>
                  {[13, 24, 36, 60].map((n) => (
                    <option key={n} value={n}>
                      {T.months(n)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="actions">
              <button type="button" className="btn btn-sm" onClick={() => void manage(api('/api/reports/prefs', { method: 'PUT', body: { on: !st.prefs.on } }))}>
                {st.prefs.on ? T.turnOff : T.turnOn}
              </button>
              {st.prefs.on && (
                <button type="button" className="btn btn-sm" onClick={() => void manage(api('/api/reports/rebuild', { method: 'POST' }))}>
                  {T.rebuild}
                </button>
              )}
              {st.stored.length > 0 && !confirm && (
                <button type="button" className="btn btn-sm" onClick={() => setConfirm(true)}>
                  {T.remove}
                </button>
              )}
            </div>
            {confirm && (
              <div className="card" role="group" aria-label={T.remove}>
                <p className="note">{T.removeConfirm}</p>
                <div className="actions">
                  <button type="button" className="btn btn-primary" onClick={() => void manage(api('/api/reports/stored', { method: 'DELETE' }))}>
                    {T.remove}
                  </button>
                  <button type="button" className="btn" onClick={() => setConfirm(false)}>
                    {T.cancel}
                  </button>
                </div>
              </div>
            )}
          </div>
        </details>
      )}
    </section>
  );
}
