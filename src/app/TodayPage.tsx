// R45-04 TODAY: 아침 계획 · 열린 알림(미루기·무시·끄기·중요도·처리·작업으로) · 저녁 정리(고른 것만 내일로).
// 알림 한 줄에는 묶인 원본(같은 원인 ID)과 발송 실패/무시 횟수를 그대로 적는다.
import { useCallback, useEffect, useState } from 'react';
import { ALERT_ACTION_LABEL, ALERT_PRIORITIES, ALERT_PRIORITY_LABEL, type AlertAction, type AlertDto, type AlertPriority, type EveningItemDto, type EveningPrefsDto, type EveningReviewDto } from '@shared/alerts';
import type { DailyPlanDto } from '@shared/types';
import { INSIGHT_IMPACT_LABEL, type InsightDto, type InsightListDto } from '@shared/insight';
import { handoffToConsole } from '@/lib/composeHandoff';
import { COPY } from '@/copy';
import { api } from '@/lib/api';
import { linkHandler, navigate } from '@/lib/router';
import { PageHead } from './PageHead';
import { ReplanBox } from './ReplanBox';

const T = COPY.today;
interface TodayDto {
  plan: DailyPlanDto;
  alerts: AlertDto[] | null;
  evening: EveningReviewDto | null;
  eveningPrefs: EveningPrefsDto;
  eveningOn: boolean;
  insights: InsightListDto | null;
}
const hm = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() + 9 * 3_600_000).toISOString().slice(5, 16).replace('-', '/').replace('T', ' ') : '');
const QUICK: AlertAction[] = ['snooze30', 'tomorrow', 'ignore', 'handled', 'to_task', 'mute_kind'];

export function TodayPage() {
  const [d, setD] = useState<TodayDto | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [why, setWhy] = useState<Record<string, string>>({});
  const [showMore, setShowMore] = useState(false);
  const toggleWhy = async (d: InsightDto) => {
    if (why[d.id]) return setWhy(({ [d.id]: _x, ...rest }) => rest);
    const r = await call(api<{ why: string }>(`/api/insights/${d.id}`));
    if (r) setWhy((w) => ({ ...w, [d.id]: r.why }));
  };
  const doAction = async (d: InsightDto) => {
    if (!d.action || d.action.kind === 'none') return;
    await call(api(`/api/insights/${d.id}/accept`, { method: 'POST' }));
    if (d.action.kind === 'open' && d.action.href) navigate(d.action.href);
    if (d.action.kind === 'chat' && d.action.text) {
      handoffToConsole(d.action.text);
      navigate('/');
    }
  };
  const insightLine = (d: InsightDto) => (
    <li key={d.id} className="line line-flat" data-severity={d.impact === 'high' && !d.uncertainty ? 'critical' : undefined} data-acked="false">
      <div className="line-main">
        <span>{d.title}</span>
        <span className="line-meta mono">{[d.ruleLabel, INSIGHT_IMPACT_LABEL[d.impact], d.deadline ? T.until(hm(d.deadline)) : null, d.uncertainty ? T.uncertain : null].filter(Boolean).join(' · ')}</span>
        <span className="note">{d.finding}</span>
        {why[d.id] && <span className="note pre mono">{why[d.id]}</span>}
      </div>
      <div className="line-actions">
        {d.action && d.action.kind !== 'none' && (
          <button type="button" className="btn btn-text btn-sm" onClick={() => void doAction(d)}>
            {d.action.label}
          </button>
        )}
        <button type="button" className="btn btn-text btn-sm" aria-expanded={!!why[d.id]} onClick={() => void toggleWhy(d)}>
          {T.why}
        </button>
        <button type="button" className="btn btn-text btn-sm" onClick={() => void call(api(`/api/insights/${d.id}/dismiss`, { method: 'POST' }), T.dismissed)}>
          {T.dismiss}
        </button>
      </div>
    </li>
  );
  const load = useCallback(() => {
    api<TodayDto>('/api/today')
      .then(setD)
      .catch((e) => setError((e as Error).message));
  }, []);
  useEffect(load, [load]);
  const call = async <R,>(p: Promise<R>, done?: string) => {
    setError('');
    try {
      const r = await p;
      if (done) setMsg(done);
      load();
      return r;
    } catch (e) {
      setError((e as Error).message);
      return null;
    }
  };
  const act = (a: AlertDto, action: AlertAction, priority?: AlertPriority) => call(api(`/api/alerts/${a.id}/action`, { method: 'POST', body: { action, ...(priority ? { priority } : {}) } }), T.done(ALERT_ACTION_LABEL[action]));
  const replan = async () => {
    if (!d?.evening || !pick.size) return;
    const r = await call(api<EveningReviewDto>(`/api/evening/${d.evening.day}/replan`, { method: 'POST', body: { keys: [...pick] } }));
    if (r) {
      const cards = [...pick].filter((k) => r.replanned[k]?.kind === 'card').length;
      setMsg(T.replanned(pick.size - cards, cards));
      setPick(new Set());
    }
  };

  const ev = d?.evening;
  const item = (x: EveningItemDto, selectable = false) => {
    const done = ev?.replanned[x.key];
    return (
      <li key={x.key} className="line line-flat">
        <div className="line-main">
          {selectable && x.replannable && !done ? (
            <label className="check">
              <input type="checkbox" checked={pick.has(x.key)} onChange={(e) => setPick((s) => { const n = new Set(s); if (e.target.checked) n.add(x.key); else n.delete(x.key); return n; })} />
              <span className="box" aria-hidden="true" />
              <span>
                {x.title}
                <small>{[hm(x.at), x.source, x.external ? T.needsApproval : null].filter(Boolean).join(' · ')}</small>
              </span>
            </label>
          ) : (
            <>
              <span>{x.title}</span>
              <span className="line-meta mono">{[hm(x.at), x.source, done ? (done.kind === 'card' ? T.cardMade : T.moved(hm(done.at))) : null].filter(Boolean).join(' · ')}</span>
            </>
          )}
        </div>
      </li>
    );
  };

  return (
    <main className="page">
      <div className="page-inner">
        <PageHead title={T.title} lead={T.lead} />
        {error && (
          <p className="alert-line" role="alert">
            <span className="mono">!</span> {error}
          </p>
        )}
        {msg && (
          <p className="note mono" role="status">
            {msg}
          </p>
        )}

        {d?.insights && (
          <section className="section" aria-labelledby="h-insight">
            <h2 id="h-insight" className="mono label">
              {T.insight}
            </h2>
            {d.insights.notes.map((n) => (
              <p key={n} className="note">
                {n}
              </p>
            ))}
            <ul className="lines">
              {d.insights.top.length === 0 && <li className="empty">{T.insightEmpty}</li>}
              {d.insights.top.map(insightLine)}
              {showMore && d.insights.more.map(insightLine)}
            </ul>
            {d.insights.more.length > 0 && (
              <button type="button" className="btn btn-text btn-sm" aria-expanded={showMore} onClick={() => setShowMore((v) => !v)}>
                {showMore ? T.less : T.more(d.insights.more.length)}
              </button>
            )}
          </section>
        )}

        <ReplanBox />

        <section className="section" aria-labelledby="h-plan">
          <h2 id="h-plan" className="mono label">
            {T.plan}
          </h2>
          {d && <p className="note">{d.plan.summary}</p>}
          <ul className="lines" aria-busy={!d}>
            {d && d.plan.items.length === 0 && <li className="empty">{T.planEmpty}</li>}
            {d?.plan.items.slice(0, 10).map((i) => (
              <li key={i.id} className="line line-flat">
                <div className="line-main">
                  {i.href?.startsWith('/') ? (
                    <a className="line-link" href={i.href} onClick={linkHandler}>
                      {i.title}
                    </a>
                  ) : (
                    <span>{i.title}</span>
                  )}
                  <span className="line-meta mono">{[hm(i.at), i.detail].filter(Boolean).join(' · ')}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="section" aria-labelledby="h-alerts">
          <h2 id="h-alerts" className="mono label">
            {T.alerts}
          </h2>
          {d && d.alerts === null && <p className="note">{T.alertsOff}</p>}
          <ul className="lines">
            {d?.alerts && d.alerts.length === 0 && <li className="empty">{T.alertsEmpty}</li>}
            {d?.alerts?.map((a) => (
              <li key={a.id} className="line line-flat" data-severity={a.priority === 'P0' ? 'critical' : undefined} data-acked="false">
                <div className="line-main">
                  <span>{a.title}</span>
                  <span className="line-meta mono">
                    {[`${a.priority} ${ALERT_PRIORITY_LABEL[a.priority]}`, a.kindLabel, hm(a.lastAt), a.status === 'snoozed' ? T.snoozed(hm(a.snoozeUntil)) : null, a.occurrences > 1 ? T.times(a.occurrences) : null, a.deliveryError ? T.deliveryFailed : a.deliveredAt ? T.sent : T.notSent, a.ignoredCount ? T.ignored(a.ignoredCount) : null].filter(Boolean).join(' · ')}
                  </span>
                  {a.detail && <span className="note pre">{a.detail}</span>}
                </div>
                <div className="line-actions">
                  {QUICK.map((k) => (
                    <button key={k} type="button" className="btn btn-text btn-sm" onClick={() => void act(a, k)}>
                      {ALERT_ACTION_LABEL[k]}
                    </button>
                  ))}
                  <label className="sr-only" htmlFor={`pri-${a.id}`}>
                    {ALERT_ACTION_LABEL.priority}
                  </label>
                  <select id={`pri-${a.id}`} className="mono" value={a.priority} onChange={(e) => void act(a, 'priority', e.target.value as AlertPriority)}>
                    {ALERT_PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {p} {ALERT_PRIORITY_LABEL[p]}
                      </option>
                    ))}
                  </select>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="section" aria-labelledby="h-evening">
          <h2 id="h-evening" className="mono label">
            {T.evening}
          </h2>
          {d && !d.eveningOn && <p className="note">{T.eveningOff}</p>}
          {d?.eveningOn && (
            <div className="actions">
              <label className="mono label" htmlFor="ev-time">
                {T.eveningTime}
              </label>
              <input id="ev-time" type="time" value={d.eveningPrefs.time} onChange={(e) => void call(api('/api/evening/prefs', { method: 'PUT', body: { time: e.target.value } }), T.saved)} />
              <button type="button" className="btn" onClick={() => void call(api('/api/evening/generate', { method: 'POST' }), T.generated)}>
                {ev ? T.regenerate : T.generate}
              </button>
            </div>
          )}
          {d?.eveningOn && !ev && <p className="note">{T.eveningNone(d.eveningPrefs.time)}</p>}
          {ev && (
            <>
              <p className="note mono">{T.eveningSummary(ev.done.length, ev.remaining.length, ev.tomorrow.length, hm(ev.updatedAt))}</p>
              {ev.errors.length > 0 && (
                <ul className="lines" aria-label={T.errors}>
                  {ev.errors.map((e) => (
                    <li key={e.source} className="line line-flat">
                      <div className="line-main">
                        <span>{e.source}</span>
                        <span className="line-meta mono">{e.text}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              <h3 className="mono label">{T.remaining}</h3>
              <ul className="lines">
                {ev.remaining.length === 0 && <li className="empty">{T.noneLeft}</li>}
                {ev.remaining.map((x) => item(x, true))}
              </ul>
              {ev.remaining.some((x) => x.replannable && !ev.replanned[x.key]) && (
                <div className="actions">
                  <button type="button" className="btn btn-primary" disabled={!pick.size} onClick={() => void replan()}>
                    {T.replan(pick.size)}
                  </button>
                </div>
              )}
              <h3 className="mono label">{T.doneTitle}</h3>
              <ul className="lines">
                {ev.done.length === 0 && <li className="empty">{T.noneDone}</li>}
                {ev.done.map((x) => item(x))}
              </ul>
              <h3 className="mono label">{T.tomorrow}</h3>
              <ul className="lines">
                {ev.tomorrow.length === 0 && <li className="empty">{T.noneTomorrow}</li>}
                {ev.tomorrow.map((x) => item(x))}
              </ul>
              {ev.deadlines.length > 0 && (
                <>
                  <h3 className="mono label">{T.deadlines}</h3>
                  <ul className="lines">{ev.deadlines.map((x) => item(x))}</ul>
                </>
              )}
            </>
          )}
        </section>
      </div>
    </main>
  );
}
