// 얼굴 무대: 캔버스(지연 로딩된 FaceEngine) + 두상 뒤·앞을 지나는 큰 타이포 + 상태 낭독 영역.
import { useEffect, useRef, useState } from 'react';
import { FACE_STATES, FACE_STATE_LABEL, type FaceState } from '@shared/types';
import { face, useFaceState } from '@/face/controller';
import { draft } from '@/live/draft';
import type { FaceStats, RenderMode } from '@/face/FaceEngine';
import type { QualityTier } from '@/face/quality';

const INTRO_KEY = 'rang.introSeen';
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

interface Props {
  back: string;
  front: string;
  sub?: string;
  /** 두상 위치 [x, y, 배율] — 화면 높이 기준 */
  frame?: [number, number, number];
  corners?: boolean;
}

export function FaceStage({ back, front, sub, frame, corners = true }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  const [stats, setStats] = useState<FaceStats | null>(null);
  const { state, tool } = useFaceState();
  const debug = new URLSearchParams(location.search).get('debug') === 'face';
  const frameKey = frame?.join(',');

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let disposed = false;
    let engine: import('@/face/FaceEngine').FaceEngine | null = null;
    const intro = !localStorage.getItem(INTRO_KEY);
    const params = new URLSearchParams(location.search);
    import('@/face/FaceEngine')
      .then(({ FaceEngine }) => {
        if (disposed) return;
        try {
          engine = new FaceEngine(canvas, {
            intro: intro && !params.has('nointro'),
            reducedMotion: reducedMotion() || params.has('still'),
            frame: (params.get('frame')?.split(',').map(Number) as [number, number, number] | undefined) ?? (debug ? [0, 0, 0.8] : frame) ?? undefined,
            tier: (params.get('tier') as QualityTier | null) ?? undefined,
            mode: (params.get('mode') as RenderMode | null) ?? undefined,
            onStats: debug ? setStats : undefined,
            onError: () => !disposed && setFailed(true),
          });
          if (debug) (window as unknown as { __rangFace?: unknown }).__rangFace = engine; // 스크린샷 스크립트가 얼굴 경계 상자를 읽는다
          face.attach(engine);
          localStorage.setItem(INTRO_KEY, '1');
        } catch (err) {
          console.warn('face_engine_unavailable', (err as Error).message);
          setFailed(true);
        }
      })
      .catch(() => setFailed(true));

    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onMq = () => engine?.setReducedMotion(mq.matches);
    mq.addEventListener('change', onMq);
    return () => {
      disposed = true;
      mq.removeEventListener('change', onMq);
      if (engine) {
        face.detach(engine);
        engine.dispose();
      }
    };
    // frame 은 문자열 키로 비교한다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameKey, debug]);

  // 디버그(체크포인트 1): 두상만 검은 무대 위에 보인다
  useEffect(() => {
    document.documentElement.classList.toggle('face-debug', debug);
    return () => document.documentElement.classList.remove('face-debug');
  }, [debug]);

  // 시선: PC는 커서, 휴대폰은 기기 기울기(iOS는 첫 터치 때 권한 요청, 거부하면 자동 시선)
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      face.gaze((e.clientX / window.innerWidth) * 2 - 1, (e.clientY / window.innerHeight) * 2 - 1);
    };
    const onTilt = (e: DeviceOrientationEvent) => {
      if (e.gamma == null || e.beta == null) return;
      face.gaze(Math.max(-1, Math.min(1, e.gamma / 30)), Math.max(-1, Math.min(1, (e.beta - 45) / 30)));
    };
    type DOE = typeof DeviceOrientationEvent & { requestPermission?: () => Promise<'granted' | 'denied'> };
    const DO = (window as unknown as { DeviceOrientationEvent?: DOE }).DeviceOrientationEvent;
    let asked = false;
    const askOnTouch = () => {
      if (asked || !DO?.requestPermission) return;
      asked = true;
      DO.requestPermission()
        .then((r) => r === 'granted' && window.addEventListener('deviceorientation', onTilt))
        .catch(() => undefined);
    };
    window.addEventListener('pointermove', onMove);
    if (DO && !DO.requestPermission) window.addEventListener('deviceorientation', onTilt);
    window.addEventListener('touchend', askOnTouch, { once: true });
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('deviceorientation', onTilt);
      window.removeEventListener('touchend', askOnTouch);
    };
  }, []);

  // 디버그: 1~6 상태, M 모드, G 글자 세트, W 호출 연출
  useEffect(() => {
    if (!debug) return;
    const modes: RenderMode[] = ['ascii', 'dither', 'mixed'];
    let glyph: 'latin' | 'hangul' = 'latin';
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      const n = Number(e.key);
      if (n >= 1 && n <= 6) face.set(FACE_STATES[n - 1]!);
      const eng = face.engine;
      if (e.key === 'm' && eng) face.mode(modes[(modes.indexOf(eng.getMode()) + 1) % 3]!);
      if (e.key === 'g') {
        glyph = glyph === 'latin' ? 'hangul' : 'latin';
        face.glyphs(glyph);
      }
      if (e.key === 'w') face.wake();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [debug]);

  // 디버그: 드래프트 레이어 데모 — 커서가 얼굴(눈~턱) 경계 상자를 긋고 상태 이름표를 단다
  useEffect(() => {
    if (!debug) return;
    const faceBox = () => {
      const eng = face.engine;
      const c = canvasRef.current;
      const r = eng?.getFaceRect();
      if (!r || !c) return null;
      const cr = c.getBoundingClientRect();
      return { left: cr.left + r.left, top: cr.top + r.top, width: r.right - r.left, height: r.bottom - r.top };
    };
    let tries = 0;
    const id = window.setInterval(() => {
      if (faceBox() || ++tries > 40) {
        clearInterval(id);
        draft.unmark('face'); // 상태가 바뀔 때마다 커서가 상자를 새로 긋는다
        draft.mark('face', faceBox, `FACE · ${state.toUpperCase()}`);
      }
    }, 250);
    return () => clearInterval(id);
  }, [debug, state]);
  useEffect(() => () => draft.unmark('face'), []);

  const now = useClock();

  return (
    <div className="stage" data-face-state={state}>
      <div className="hero hero-back" aria-hidden="true">
        {back}
      </div>
      {failed ? <StaticFace /> : <canvas ref={canvasRef} aria-hidden="true" />}
      <div className="hero hero-front" aria-hidden="true">
        {front}
      </div>
      {sub && <p className="hero-sub mono">{sub}</p>}
      {corners && (
        <>
          <div className="corner tl mono">
            랭 / {FACE_STATE_LABEL[state]}
            {tool ? ` · ${tool}` : ''}
          </div>
          <div className="corner tr mono">{now}</div>
        </>
      )}
      <p className="sr-only" aria-live="polite">
        랭 상태: {FACE_STATE_LABEL[state]}
        {tool ? `, ${tool} 실행 중` : ''}
      </p>
      {debug && <DebugPanel state={state} stats={stats} />}
    </div>
  );
}

function DebugPanel({ state, stats }: { state: FaceState; stats: FaceStats | null }) {
  return (
    <div className="debug mono" role="group" aria-label="얼굴 디버그">
      <div className="keys">
        {FACE_STATES.map((s, i) => (
          <button key={s} type="button" aria-pressed={s === state} onClick={() => face.set(s)}>
            {i + 1} {FACE_STATE_LABEL[s]}
          </button>
        ))}
      </div>
      <div className="keys">
        {(['ascii', 'dither', 'mixed'] as const).map((m) => (
          <button key={m} type="button" aria-pressed={stats?.mode === m} onClick={() => face.mode(m)}>
            {m === 'ascii' ? '글자' : m === 'dither' ? '디더' : '혼합'}
          </button>
        ))}
        <button type="button" onClick={() => face.wake()}>
          호출
        </button>
        {(['high', 'medium', 'low'] as const).map((t) => (
          <button key={t} type="button" aria-pressed={stats?.tier === t} onClick={() => face.engine?.setTier(t)}>
            {t === 'high' ? '높음' : t === 'medium' ? '중간' : '낮음'}
          </button>
        ))}
      </div>
      <div>{stats ? `${stats.fps}fps · 렌더 ${stats.frameMs}ms · ${stats.tier}` : '측정 중'}</div>
    </div>
  );
}

/** WebGL2가 없거나 모델을 읽지 못했을 때: 미리 렌더링한 흑백 두상(scripts/shots-face.mjs 가 만든 public/face-still.webp) */
function StaticFace() {
  return (
    <div className="stage-fallback" aria-hidden="true">
      <img src="/face-still.webp" alt="" width={900} height={900} decoding="async" />
    </div>
  );
}

function useClock() {
  const fmt = () =>
    new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
  const [v, setV] = useState(fmt);
  useEffect(() => {
    const id = setInterval(() => setV(fmt()), 20_000);
    return () => clearInterval(id);
  }, []);
  return v;
}
