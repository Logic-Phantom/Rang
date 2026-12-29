import { lazy, Suspense, useEffect, useState } from 'react';
import { CHANGE_CATEGORIES, CHANGE_CATEGORY_LABEL, type CalendarStatusDto, type ClaudeRunnerStatusDto, type KnowledgeStatusDto, type NotifyPrefsDto, type RoutineDto, type SettingsDto } from '@shared/types';
import { COPY } from '@/copy';
import { face } from '@/face/controller';
import { api } from '@/lib/api';
import { navigate } from '@/lib/router';
import { kstDate } from '@/lib/time';
import { pushState, subscribePush, unsubscribePush } from '@/pwa/push';
import { PageHead } from './PageHead';
import { McpSection } from './McpSection';
import { Section, Segmented } from './controls';
import { ConnectorHubSection, GoalsSection, ProactiveSection, SystemSection, TaskNotifySection } from './Agent3Settings';
import { patchSettings, refreshSession, type SessionDto } from './session';
const AutomationSection = lazy(() => import('./AutomationSection').then((m) => ({ default: m.AutomationSection })));
const PersonalSection = lazy(() => import('./PersonalSection').then((m) => ({ default: m.PersonalSection })));
const EvalSection = lazy(() => import('./EvalSection').then((m) => ({ default: m.EvalSection })));
const BackupSection = lazy(() => import('./BackupSection').then((m) => ({ default: m.BackupSection })));

interface Holding {
  id: string;
  code: string;
  name: string;
  qty: number;
  avg: number;
}

export function SettingsPage({ session }: { session: SessionDto }) {
  const s = session.settings;
  const [msg, setMsg] = useState('');
  const [holdings, setHoldings] = useState<Holding[] | null>(null);
  const [h, setH] = useState({ code: '', name: '', qty: '', avg: '' });
  const [push, setPush] = useState<string>(COPY.settings.checking);
  const [confirmAll, setConfirmAll] = useState(false);
  const [kakao, setKakao] = useState<KakaoStatus | null>(null);

  useEffect(() => {
    api<Holding[]>('/api/holdings')
      .then(setHoldings)
      .catch(() => setHoldings([]));
    void pushState().then(setPush);
    api<KakaoStatus>('/api/kakao/status')
      .then(setKakao)
      .catch(() => setKakao({ connected: false, refreshExp: null, lastError: null }));
  }, []);

  // /settings#goals 같은 바로가기: 섹션이 그려진 뒤 그 위치로
  useEffect(() => {
    const id = location.hash.slice(1);
    if (!id) return;
    const t = setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }), 400);
    return () => clearTimeout(t);
  }, []);

  const save = async (patch: Partial<SettingsDto>) => {
    patchSettings(patch);
    if (patch.renderMode) face.mode(patch.renderMode);
    if (patch.glyphSet) face.glyphs(patch.glyphSet);
    try {
      await api('/api/settings', { method: 'PUT', body: patch });
      setMsg(COPY.settings.saved);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const holdingReady = !!(h.code && h.name && h.qty && h.avg);
  const addHolding = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!holdingReady) return;
    const created = await api<Holding>('/api/holdings', { method: 'POST', body: { code: h.code, name: h.name, qty: Number(h.qty), avg: Number(h.avg) } });
    setHoldings((xs) => [...(xs ?? []), created]);
    setH({ code: '', name: '', qty: '', avg: '' });
  };

  const logout = async (all: boolean) => {
    await api(all ? '/api/auth/logout-all' : '/api/auth/logout', { method: 'POST' });
    await refreshSession();
    navigate('/login', true);
  };
  const T = COPY.settings;

  return (
    <main className="page">
      <div className="page-inner">
        <PageHead title={T.title} />
        <p className="mono note status-line" role="status">
          {msg}
        </p>

        <Section title={T.sections.voice}>
          <div className="field">
            <label className="mono label" htmlFor="hon">
              {T.honorific}
            </label>
            <input id="hon" defaultValue={s.honorific} placeholder={T.honorificHint} maxLength={20} onBlur={(e) => void save({ honorific: e.target.value })} />
          </div>
          <Segmented name="speech" value={s.speech} options={[['formal', T.formal], ['casual', T.casual]]} onChange={(v) => void save({ speech: v })} />
        </Section>

        <Section title={T.sections.sound}>
          <label className="check">
            <input type="checkbox" checked={s.wakeWord} onChange={(e) => void save({ wakeWord: e.target.checked })} />
            <span className="box" aria-hidden="true" />
            <span>
              {T.wake}
              <small>{T.wakeHint}</small>
            </span>
          </label>
          <label className="check">
            <input type="checkbox" checked={s.tts} onChange={(e) => void save({ tts: e.target.checked })} />
            <span className="box" aria-hidden="true" />
            {T.tts}
          </label>
        </Section>

        <Section title={T.sections.face}>
          <p className="mono label">{T.thinkingStyle}</p>
          <Segmented name="mode" value={s.renderMode} options={[['mixed', T.modes.mixed], ['ascii', T.modes.ascii], ['dither', T.modes.dither]]} onChange={(v) => void save({ renderMode: v })} />
          <Segmented name="glyph" value={s.glyphSet} options={[['latin', T.glyphs.latin], ['hangul', T.glyphs.hangul]]} onChange={(v) => void save({ glyphSet: v })} />
        </Section>

        <Section title={T.sections.push}>
          <p className="mono">{T.pushState(push)}</p>
          <p className="note">{T.pushIos}</p>
          <div className="actions">
            <button className="btn" type="button" onClick={async () => setPush(await subscribePush())}>
              {T.pushOn}
            </button>
            <button className="btn" type="button" onClick={async () => setPush(await unsubscribePush())}>
              {T.pushOff}
            </button>
          </div>

          <div className="kakao">
            <p className="mono">{T.kakaoState(kakao ? (kakao.connected ? T.kakaoOn : T.kakaoOff) : T.checking)}</p>
            <p className="note">{kakao?.connected && kakao.refreshExp ? T.kakaoUntil(kstDate(kakao.refreshExp)) : T.kakaoLead}</p>
            {kakao?.lastError && (
              <>
                <p className="alert-line" role="status">
                  <span className="mono">!</span>
                  {T.kakaoError(kstDate(kakao.lastError.at, true), kakaoCode(kakao.lastError.detail, kakao.lastError.status))}
                </p>
                {kakaoCode(kakao.lastError.detail, kakao.lastError.status).startsWith('-402') && <p className="note">{T.kakaoScope}</p>}
              </>
            )}
            {kakao && (
              <div className="actions">
                <a className="btn" href="/api/kakao/connect">
                  {kakao.connected ? T.kakaoReconnect : T.kakaoConnect}
                </a>
              </div>
            )}
          </div>
        </Section>

        <CalendarSection onMsg={setMsg} />
        <ClaudeSection />
        <McpSection onMsg={setMsg} />
        <KnowledgeSection onMsg={setMsg} />
        <RoutineSection onMsg={setMsg} />
        <Suspense fallback={null}>
          <PersonalSection onMsg={setMsg} />
        </Suspense>
        <Suspense fallback={null}>
          <AutomationSection onMsg={setMsg} />
        </Suspense>
        <NotifySection onMsg={setMsg} />
        <TaskNotifySection onMsg={setMsg} />
        <ConnectorHubSection onMsg={setMsg} />
        <GoalsSection onMsg={setMsg} />
        <ProactiveSection onMsg={setMsg} />
        <SystemSection />
        <Suspense fallback={null}>
          <EvalSection />
        </Suspense>
        <Suspense fallback={null}>
          <BackupSection />
        </Suspense>

        <Section title={T.sections.holdings}>
          <p className="note">{T.holdingsLead}</p>
          <form className="holding-form" onSubmit={addHolding} noValidate>
            {(['code', 'name', 'qty', 'avg'] as const).map((k) => (
              <div key={k} className="field">
                <label className="mono label" htmlFor={`h-${k}`}>
                  {T.holdingFields[k]}
                </label>
                <input
                  id={`h-${k}`}
                  value={h[k]}
                  onChange={(e) => setH({ ...h, [k]: e.target.value })}
                  inputMode={k === 'qty' || k === 'avg' ? 'decimal' : undefined}
                  pattern={k === 'code' ? '[0-9A-Za-z.]{1,12}' : undefined}
                />
              </div>
            ))}
            <div className="field-action">
              <button className="btn btn-primary" type="submit" disabled={!holdingReady}>
                {T.holdingAdd}
              </button>
              <p className="reason mono">{holdingReady ? '' : T.holdingNeed}</p>
            </div>
          </form>
          <ul className="lines">
            {holdings?.map((x) => (
              <li key={x.id} className="line line-flat">
                <div className="line-main">
                  <span>{x.name}</span>
                  <span className="line-meta mono">
                    {x.code} · {T.holdingLine(x.qty.toLocaleString('ko-KR'), x.avg.toLocaleString('ko-KR'))}
                  </span>
                </div>
                <div className="line-actions">
                  <button
                    className="btn btn-sm"
                    type="button"
                    onClick={async () => {
                      await api(`/api/holdings/${x.id}`, { method: 'DELETE' });
                      setHoldings((xs) => xs?.filter((y) => y.id !== x.id) ?? null);
                    }}
                  >
                    {T.remove}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </Section>

        <Section title={T.sections.account}>
          <div className="actions">
            <button className="btn" type="button" onClick={() => void logout(false)}>
              {T.logout}
            </button>
            {confirmAll ? (
              <>
                <span className="mono note">{T.logoutAllConfirm}</span>
                <button className="btn btn-primary" type="button" onClick={() => void logout(true)}>
                  {T.logoutAll}
                </button>
                <button className="btn" type="button" onClick={() => setConfirmAll(false)}>
                  {COPY.memory.confirmNo}
                </button>
              </>
            ) : (
              <button className="btn" type="button" onClick={() => setConfirmAll(true)}>
                {T.logoutAll}
              </button>
            )}
          </div>
        </Section>

        <Section title={T.sections.credits}>
          <dl className="credits">
            {T.credits.map((c) => (
              <div key={c.what}>
                <dt className="mono label">{c.what}</dt>
                <dd>
                  {c.who} ·{' '}
                  <a href={c.href} target="_blank" rel="noopener noreferrer">
                    {c.license} ↗
                  </a>
                </dd>
              </div>
            ))}
          </dl>
        </Section>
      </div>
    </main>
  );
}

interface KakaoStatus {
  connected: boolean;
  refreshExp: string | null;
  lastError: { at: string; status: number; detail: string } | null;
}

/** ISO → "2월 13일"(KST). withTime 이면 "12월 15일 17:25" */
/** 카카오 오류 본문({"msg","code"})에서 "-402 insufficient scopes." 만 꺼낸다 */
function kakaoCode(detail: string, status: number): string {
  try {
    const j = JSON.parse(detail) as { code?: number; msg?: string };
    if (j.code !== undefined) return `${j.code} ${j.msg ?? ''}`.trim();
  } catch {
    /* 본문이 JSON 이 아니면 HTTP 상태만 */
  }
  return `HTTP ${status}`;
}

// ---------------- Rang 2.0 설정 ----------------
/** 내 정보 출처: 주소 목록 편집, 모은 자료 수, 지금 동기화 */
function KnowledgeSection({ onMsg }: { onMsg: (m: string) => void }) {
  const T = COPY.settings;
  const [st, setSt] = useState<KnowledgeStatusDto | null>(null);
  const [form, setForm] = useState({ portfolio: '', blog: '', github: '' });
  const [busy, setBusy] = useState(false);
  const apply = (s: KnowledgeStatusDto) => {
    setSt(s);
    setForm({ portfolio: s.sources.portfolio.join('\n'), blog: s.sources.blog.join('\n'), github: s.sources.github.join('\n') });
  };
  useEffect(() => {
    api<KnowledgeStatusDto>('/api/knowledge')
      .then(apply)
      .catch(() => setSt(null));
  }, []);
  const lines = (s: string) => s.split(/\n+/).map((x) => x.trim()).filter(Boolean);
  const run = async (fn: () => Promise<KnowledgeStatusDto>) => {
    setBusy(true);
    try {
      apply(await fn());
      onMsg(COPY.settings.saved);
    } catch (e) {
      onMsg((e as Error).message);
    }
    setBusy(false);
  };
  const counts = st
    ? (Object.keys(T.knowledgeLabel) as (keyof typeof T.knowledgeLabel)[])
        .filter((k) => st.counts[k])
        .map((k) => `${T.knowledgeLabel[k]} ${st.counts[k]}`)
        .join(' · ') || T.knowledgeNone
    : T.checking;
  return (
    <Section title={T.sections.knowledge}>
      <p className="note">{T.knowledgeLead}</p>
      <p className="mono">{T.knowledgeCounts(counts)}</p>
      {st && <p className="note">{st.drive ? T.knowledgeDriveOn : T.knowledgeDriveOff}</p>}
      {st?.lastSyncAt && <p className="mono note">{T.knowledgeLast(kstDate(st.lastSyncAt, true))}</p>}
      {!!st?.pending && <p className="note">{T.knowledgePending(st.pending)}</p>}
      {st &&
        Object.entries(st.errors).map(([k, m]) => (
          <p key={k} className="alert-line" role="status">
            <span className="mono">!</span>
            {T.knowledgeError(k, m)}
          </p>
        ))}
      {(['portfolio', 'blog', 'github'] as const).map((k) => (
        <div key={k} className="field">
          <label className="mono label" htmlFor={`kn-${k}`}>
            {k === 'portfolio' ? T.knowledgePortfolio : k === 'blog' ? T.knowledgeBlog : T.knowledgeGithub}
          </label>
          <textarea id={`kn-${k}`} className="mono" rows={2} value={form[k]} spellCheck={false} onChange={(e) => setForm((f) => ({ ...f, [k]: e.target.value }))} />
        </div>
      ))}
      <div className="actions">
        <button className="btn" type="button" disabled={busy} onClick={() => run(() => api<KnowledgeStatusDto>('/api/knowledge/sources', { method: 'PUT', body: { portfolio: lines(form.portfolio), blog: lines(form.blog), github: lines(form.github) } }))}>
          {T.knowledgeSave}
        </button>
        <button className="btn btn-primary" type="button" disabled={busy} onClick={() => run(() => api<KnowledgeStatusDto>('/api/knowledge/sync', { method: 'POST' }))}>
          {busy ? T.knowledgeSyncing : T.knowledgeSync}
        </button>
      </div>
    </Section>
  );
}

/** PC 러너 상태(읽기만). 켜고 끄는 것은 PC 쪽에서 한다 */
function ClaudeSection() {
  const T = COPY.settings;
  const [st, setSt] = useState<ClaudeRunnerStatusDto | null>(null);
  useEffect(() => {
    api<ClaudeRunnerStatusDto>('/api/claude/status')
      .then(setSt)
      .catch(() => setSt(null));
  }, []);
  const label = !st ? T.checking : !st.enabled ? T.claudeNotSetup : st.online ? T.claudeOn : T.claudeOff;
  return (
    <Section title={T.sections.claude}>
      <p className="mono">{T.claudeState(label)}</p>
      <p className="note">{T.claudeLead}</p>
      {st?.seenAt && <p className="mono note">{T.claudeSeen(kstDate(st.seenAt, true))}</p>}
      {st && !st.online && <p className="note">{st.problem === 'login' ? T.claudeLogin : T.claudeHowTo}</p>}
      {st && <p className="note">{st.cloud.enabled ? T.claudeCloudOn(st.cloud.left, st.cloud.limit) : T.claudeCloudOff}</p>}
    </Section>
  );
}

function CalendarSection({ onMsg }: { onMsg: (m: string) => void }) {
  const T = COPY.settings;
  const [st, setSt] = useState<CalendarStatusDto | null>(null);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    api<CalendarStatusDto>('/api/calendar/status')
      .then(setSt)
      .catch(() => setSt(null));
  }, []);
  const label = !st ? T.checking : st.connected ? T.calendarOn : st.needsReauth ? T.calendarReauth : st.configured ? T.calendarOff : T.calendarNotConfigured;
  return (
    <Section title={T.sections.calendar}>
      <p className="mono">{T.calendarState(label)}</p>
      <p className="note">{st?.demo ? T.calendarDemo : T.calendarLead}</p>
      {st && !st.configured && <p className="note">{T.calendarSetup}</p>}
      {st?.redirectUri && !st.connected && <p className="mono note break">{T.calendarRedirect(st.redirectUri)}</p>}
      {st?.lastError && (
        <p className="alert-line" role="status">
          <span className="mono">!</span>
          {T.calendarError(kstDate(st.lastError.at, true), st.lastError.detail)}
        </p>
      )}
      {st && st.configured && !st.demo && (
        <div className="actions">
          <a className="btn" href="/api/calendar/connect">
            {st.connected ? T.kakaoReconnect : T.calendarConnect}
          </a>
          {(st.connected || st.needsReauth) &&
            (confirm ? (
              <>
                <span className="mono note">{T.calendarDisconnectConfirm}</span>
                <button
                  className="btn btn-primary"
                  type="button"
                  onClick={async () => {
                    try {
                      setSt(await api<CalendarStatusDto>('/api/calendar/disconnect', { method: 'POST' }));
                      onMsg(COPY.settings.saved);
                    } catch (e) {
                      onMsg((e as Error).message);
                    }
                    setConfirm(false);
                  }}
                >
                  {T.calendarDisconnect}
                </button>
                <button className="btn" type="button" onClick={() => setConfirm(false)}>
                  {COPY.memory.confirmNo}
                </button>
              </>
            ) : (
              <button className="btn" type="button" onClick={() => setConfirm(true)}>
                {T.calendarDisconnect}
              </button>
            ))}
        </div>
      )}
    </Section>
  );
}

function RoutineSection({ onMsg }: { onMsg: (m: string) => void }) {
  const T = COPY.settings;
  const [list, setList] = useState<RoutineDto[] | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  useEffect(() => {
    api<RoutineDto[]>('/api/routines')
      .then(setList)
      .catch(() => setList([]));
  }, []);
  const patch = async (r: RoutineDto, body: Partial<Pick<RoutineDto, 'paused' | 'skipNext'>>) => {
    try {
      const next = await api<RoutineDto>(`/api/routines/${r.id}`, { method: 'PATCH', body });
      setList((xs) => xs?.map((x) => (x.id === r.id ? next : x)) ?? null);
      onMsg(COPY.settings.saved);
    } catch (e) {
      onMsg((e as Error).message);
    }
  };
  const remove = async (r: RoutineDto) => {
    try {
      await api(`/api/routines/${r.id}`, { method: 'DELETE' });
      setList((xs) => xs?.filter((x) => x.id !== r.id) ?? null);
      setConfirm(null);
    } catch (e) {
      onMsg((e as Error).message);
    }
  };
  return (
    <Section title={T.sections.routines}>
      <p className="note">{T.routinesLead}</p>
      {list?.length === 0 && <p className="mono note">{T.routinesEmpty}</p>}
      <ul className="lines">
        {list?.map((r) => (
          <li key={r.id} className="line line-flat" data-confirm={confirm === r.id}>
            <div className="line-main">
              <span>{r.title}</span>
              <span className="line-meta mono">
                {r.scheduleText} · {r.paused ? T.routinePaused : r.nextRunAt ? T.routineNext(kstDate(r.nextRunAt, true)) : '-'}
                {r.skipNext ? ` · ${T.routineSkipNext}` : ''}
              </span>
            </div>
            {confirm === r.id ? (
              <div className="line-actions confirm" role="group" aria-label={T.routineDeleteConfirm}>
                <span className="mono">{T.routineDeleteConfirm}</span>
                <button className="btn btn-primary" type="button" onClick={() => void remove(r)}>
                  {COPY.memory.confirmYes}
                </button>
                <button className="btn" type="button" onClick={() => setConfirm(null)}>
                  {COPY.memory.confirmNo}
                </button>
              </div>
            ) : (
              <div className="line-actions">
                <button className="btn btn-sm" type="button" onClick={() => void patch(r, { paused: !r.paused })}>
                  {r.paused ? T.routineResume : T.routinePause}
                </button>
                {!r.paused && (
                  <button className="btn btn-sm" type="button" onClick={() => void patch(r, { skipNext: !r.skipNext })}>
                    {r.skipNext ? T.routineUnskip : T.routineSkip}
                  </button>
                )}
                <button className="btn btn-sm" type="button" onClick={() => setConfirm(r.id)}>
                  {T.remove}
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}

function NotifySection({ onMsg }: { onMsg: (m: string) => void }) {
  const T = COPY.settings;
  const [p, setP] = useState<NotifyPrefsDto | null>(null);
  useEffect(() => {
    api<NotifyPrefsDto>('/api/notify/prefs')
      .then(setP)
      .catch(() => setP(null));
  }, []);
  const put = async (patch: Partial<NotifyPrefsDto>) => {
    try {
      setP(await api<NotifyPrefsDto>('/api/notify/prefs', { method: 'PUT', body: patch }));
      onMsg(COPY.settings.saved);
    } catch (e) {
      onMsg((e as Error).message);
    }
  };
  if (!p) return null;
  const hours = Array.from({ length: 24 }, (_, i) => i);
  return (
    <Section title={T.sections.notify}>
      <p className="note">{T.notifyLead}</p>
      <p className="mono label">{T.notifyCategories}</p>
      {CHANGE_CATEGORIES.map((c) => (
        <label key={c} className="check">
          <input type="checkbox" checked={p.categories[c]} onChange={(e) => void put({ categories: { ...p.categories, [c]: e.target.checked } })} />
          <span className="box" aria-hidden="true" />
          {CHANGE_CATEGORY_LABEL[c]}
        </label>
      ))}
      <label className="check">
        <input type="checkbox" checked={p.quietEnabled} onChange={(e) => void put({ quietEnabled: e.target.checked })} />
        <span className="box" aria-hidden="true" />
        <span>
          {T.quiet}
          <small>{T.quietHint}</small>
        </span>
      </label>
      {p.quietEnabled && (
        <div className="holding-form">
          <div className="field">
            <label className="mono label" htmlFor="q-from">
              {T.quietFrom}
            </label>
            <select id="q-from" value={p.quietStart} onChange={(e) => void put({ quietStart: Number(e.target.value) })}>
              {hours.map((h) => (
                <option key={h} value={h}>
                  {T.hour(h)}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="mono label" htmlFor="q-to">
              {T.quietTo}
            </label>
            <select id="q-to" value={p.quietEnd} onChange={(e) => void put({ quietEnd: Number(e.target.value) })}>
              {hours.map((h) => (
                <option key={h} value={h}>
                  {T.hour(h)}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
      <label className="check">
        <input type="checkbox" checked={p.criticalAtNight} onChange={(e) => void put({ criticalAtNight: e.target.checked })} />
        <span className="box" aria-hidden="true" />
        {T.criticalAtNight}
      </label>
      <div className="holding-form">
        <div className="field">
          <label className="mono label" htmlFor="n-market">
            {T.marketThreshold}
          </label>
          <input id="n-market" type="number" min={0.5} max={30} step={0.5} defaultValue={p.marketThreshold} onBlur={(e) => void put({ marketThreshold: Number(e.target.value) })} />
        </div>
        <div className="field">
          <label className="mono label" htmlFor="n-fixed">
            {T.fixedcostThreshold}
          </label>
          <input id="n-fixed" type="number" min={1} max={100} step={1} defaultValue={p.fixedcostThreshold} onBlur={(e) => void put({ fixedcostThreshold: Number(e.target.value) })} />
        </div>
      </div>
      <div className="field">
        <label className="mono label" htmlFor="n-kw">
          {T.keywords}
        </label>
        <input
          id="n-kw"
          defaultValue={p.cheongyakKeywords.join(', ')}
          placeholder={T.keywordsHint}
          maxLength={200}
          onBlur={(e) =>
            void put({
              cheongyakKeywords: e.target.value
                .split(/[,，]/)
                .map((x) => x.trim())
                .filter(Boolean)
                .slice(0, 10),
            })
          }
        />
      </div>
    </Section>
  );
}
