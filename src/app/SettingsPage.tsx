import { useEffect, useState } from 'react';
import type { SettingsDto } from '@shared/types';
import { face } from '@/face/controller';
import { api } from '@/lib/api';
import { navigate } from '@/lib/router';
import { pushState, subscribePush, unsubscribePush } from '@/pwa/push';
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
  const [push, setPush] = useState<string>('확인 중');

  useEffect(() => {
    api<Holding[]>('/api/holdings')
      .then(setHoldings)
      .catch(() => setHoldings([]));
    void pushState().then(setPush);
  }, []);

  const save = async (patch: Partial<SettingsDto>) => {
    patchSettings(patch);
    if (patch.renderMode) face.mode(patch.renderMode);
    if (patch.glyphSet) face.glyphs(patch.glyphSet);
    try {
      await api('/api/settings', { method: 'PUT', body: patch });
      setMsg('저장했습니다');
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const addHolding = async (e: React.FormEvent) => {
    e.preventDefault();
    const created = await api<Holding>('/api/holdings', { method: 'POST', body: { code: h.code, name: h.name, qty: Number(h.qty), avg: Number(h.avg) } });
    setHoldings((xs) => [...(xs ?? []), created]);
    setH({ code: '', name: '', qty: '', avg: '' });
  };

  return (
    <main className="page">
      <div className="page-inner">
        <h1>설정</h1>
        {msg && (
          <p className="mono" role="status">
            {msg}
          </p>
        )}
        <section className="rows" aria-label="말투">
          <div className="row">
            <div className="mono">호칭</div>
            <div className="field">
              <label className="sr-only" htmlFor="hon">
                랭이 나를 부르는 호칭
              </label>
              <input id="hon" defaultValue={s.honorific} placeholder="비워 두면 호칭 없이" maxLength={20} onBlur={(e) => void save({ honorific: e.target.value })} />
            </div>
            <span />
          </div>
          <div className="row">
            <div className="mono">말투</div>
            <div>
              {(['formal', 'casual'] as const).map((v) => (
                <label key={v} className="check">
                  <input type="radio" name="speech" checked={s.speech === v} onChange={() => void save({ speech: v })} />
                  {v === 'formal' ? '존댓말' : '반말'}
                </label>
              ))}
            </div>
            <span />
          </div>
          <div className="row">
            <div className="mono">음성</div>
            <div>
              <label className="check">
                <input type="checkbox" checked={s.wakeWord} onChange={(e) => void save({ wakeWord: e.target.checked })} />
                호출어 “랭” 듣기 — 앱이 열려 있을 때만. 마이크를 계속 쓰므로 배터리를 더 씁니다.
              </label>
              <label className="check">
                <input type="checkbox" checked={s.tts} onChange={(e) => void save({ tts: e.target.checked })} />
                음성으로 물으면 소리 내어 답하기
              </label>
            </div>
            <span />
          </div>
          <div className="row">
            <div className="mono">얼굴</div>
            <div>
              {(['mixed', 'ascii', 'dither'] as const).map((v) => (
                <label key={v} className="check">
                  <input type="radio" name="mode" checked={s.renderMode === v} onChange={() => void save({ renderMode: v })} />
                  {v === 'mixed' ? '혼합(가장자리 글자)' : v === 'ascii' ? '글자' : '디더'}
                </label>
              ))}
              {(['latin', 'hangul'] as const).map((v) => (
                <label key={v} className="check">
                  <input type="radio" name="glyph" checked={s.glyphSet === v} onChange={() => void save({ glyphSet: v })} />
                  {v === 'latin' ? '라틴 기호' : '한글 자모'}
                </label>
              ))}
            </div>
            <span />
          </div>
          <div className="row">
            <div className="mono">알림</div>
            <div>
              <p className="mono">웹 푸시: {push}</p>
              <p className="mono">아이폰은 사파리에서 “홈 화면에 추가”한 앱에서만 알림을 받을 수 있습니다.</p>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button className="btn" type="button" onClick={async () => setPush(await subscribePush())}>
                켜기
              </button>
              <button className="btn" type="button" onClick={async () => setPush(await unsubscribePush())}>
                끄기
              </button>
            </div>
          </div>
        </section>

        <h2 style={{ fontWeight: 900, fontSize: 32, letterSpacing: '-0.03em', margin: '40px 0 8px' }}>보유 종목</h2>
        <p className="mono">암호화(AES-256-GCM)해 저장합니다. AI 공급자에게는 수량·평단 원값 대신 자리표시자만 보냅니다.</p>
        <form className="composer" onSubmit={addHolding} style={{ flexWrap: 'wrap' }}>
          <input aria-label="종목코드" placeholder="종목코드(000660)" value={h.code} onChange={(e) => setH({ ...h, code: e.target.value })} required pattern="[0-9A-Za-z.]{1,12}" />
          <input aria-label="종목명" placeholder="종목명" value={h.name} onChange={(e) => setH({ ...h, name: e.target.value })} required />
          <input aria-label="수량" placeholder="수량" inputMode="decimal" value={h.qty} onChange={(e) => setH({ ...h, qty: e.target.value })} required />
          <input aria-label="평균 단가" placeholder="평단(원)" inputMode="decimal" value={h.avg} onChange={(e) => setH({ ...h, avg: e.target.value })} required />
          <button className="btn btn-solid" type="submit">
            추가
          </button>
        </form>
        <div className="rows" style={{ marginTop: 12 }}>
          {holdings?.map((x) => (
            <div key={x.id} className="row">
              <div className="mono">{x.code}</div>
              <div className="title">
                {x.name} <span className="mono">{x.qty.toLocaleString('ko-KR')}주 · 평단 {x.avg.toLocaleString('ko-KR')}원</span>
              </div>
              <button
                className="btn"
                type="button"
                onClick={async () => {
                  await api(`/api/holdings/${x.id}`, { method: 'DELETE' });
                  setHoldings((xs) => xs?.filter((y) => y.id !== x.id) ?? null);
                }}
              >
                삭제
              </button>
            </div>
          ))}
        </div>

        <div style={{ display: 'flex', gap: 8, marginTop: 40 }}>
          <button
            className="btn"
            type="button"
            onClick={async () => {
              await api('/api/auth/logout', { method: 'POST' });
              await refreshSession();
              navigate('/login', true);
            }}
          >
            로그아웃
          </button>
          <button
            className="btn"
            type="button"
            onClick={async () => {
              if (!confirm('모든 기기에서 로그아웃할까요?')) return;
              await api('/api/auth/logout-all', { method: 'POST' });
              await refreshSession();
              navigate('/login', true);
            }}
          >
            모든 기기 로그아웃
          </button>
        </div>
      </div>
    </main>
  );
}
