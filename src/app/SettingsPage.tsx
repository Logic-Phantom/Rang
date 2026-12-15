import { useEffect, useState } from 'react';
import type { SettingsDto } from '@shared/types';
import { COPY } from '@/copy';
import { face } from '@/face/controller';
import { api } from '@/lib/api';
import { navigate } from '@/lib/router';
import { pushState, subscribePush, unsubscribePush } from '@/pwa/push';
import { PageHead } from './PageHead';
import { patchSettings, refreshSession, type SessionDto } from './session';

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

/** 섹션: 왼쪽 3열 제목, 오른쪽 9열 컨트롤 */
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="set-section" aria-label={title}>
      <h2 className="set-title">{title}</h2>
      <div className="set-body">{children}</div>
    </section>
  );
}

function Segmented<V extends string>({ name, value, options, onChange }: { name: string; value: V; options: [V, string][]; onChange: (v: V) => void }) {
  return (
    <div className="segmented" role="radiogroup">
      {options.map(([v, label]) => (
        <label key={v}>
          <input type="radio" name={name} checked={value === v} onChange={() => onChange(v)} />
          <span>{label}</span>
        </label>
      ))}
    </div>
  );
}

interface KakaoStatus {
  connected: boolean;
  refreshExp: string | null;
  lastError: { at: string; status: number; detail: string } | null;
}

/** ISO → "2월 13일"(KST). withTime 이면 "12월 15일 17:25" */
function kstDate(iso: string, withTime = false): string {
  const opts: Intl.DateTimeFormatOptions = { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : {}) };
  return new Intl.DateTimeFormat('ko-KR', opts).format(new Date(iso));
}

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
