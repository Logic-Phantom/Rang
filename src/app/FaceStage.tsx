// 얼굴 무대: 캔버스(지연 로딩된 FaceEngine) + 상태 낭독 영역. 글자는 두상 위에 겹치지 않는다(글자는 각 화면이 그리드에 놓는다).
// variant=icon: 작업함·기억·설정 오른쪽 위 64px 아이콘(같은 엔진, 중간 등급, 잡아 돌리기 없음).
// 탭(6px·300ms 미만)은 onTap 으로, 그 외는 기존 잡아 돌리기. QR 이 떠 있으면 탭은 두상으로 되돌린다.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { FACE_STATES, type FaceState } from '@shared/types';
import { COPY } from '@/copy';
import { face, useFaceQr, useFaceState } from '@/face/controller';
import { isTap } from '@/face/tap';
import { GestureRecognizer, type GestureEvent } from '@/face/gestures';
import { draft } from '@/live/draft';
import type { FaceStats, RenderMode } from '@/face/FaceEngine';
import type { FaceLook, QualityTier } from '@/face/quality';

const INTRO_KEY = 'rang.introSeen';
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

interface Props {
  /** 두상 위치 [x, y, 배율] — 캔버스 높이 기준 */
  frame?: [number, number, number];
  variant?: 'stage' | 'icon';
  /** 두상 모양(기본 chrome). 화면 전체를 덮는 로그인은 pixel(가볍다) */
  look?: FaceLook;
  className?: string;
  /** 두상을 탭했을 때(QR 이 떠 있지 않을 때만) */
  onTap?: () => void;
  /** R50-06: 이중 탭·길게 누르기(시작/끝)·아래로 당기기. 하나라도 있으면 판별기가 탭을 맡는다 */
  gestures?: { onDouble?: () => void; onLongStart?: () => void; onLongEnd?: (cancelled: boolean) => void; onPull?: () => void };
  /** 있으면 두상 아래 "탭하면 QR" 버튼(키보드로도) */
  onQr?: () => void;
  /** QR 한 변 = 캔버스 짧은 변 × 이 값 */
  qrRatio?: number;
  /** QR 아래 한 줄(남은 시간·안내). 없으면 링크만 */
  qrCaption?: ReactNode;
}

export function FaceStage({ frame, variant = 'stage', look, className, onTap, gestures, onQr, qrRatio, qrCaption }: Props) {
  const icon = variant === 'icon';
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  const [stats, setStats] = useState<FaceStats | null>(null);
  const { state, tool } = useFaceState();
  const debug = new URLSearchParams(location.search).get('debug') === 'face';
  const frameKey = frame?.join(',');
  const qr = useFaceQr();
  const tapRef = useRef(onTap);
  tapRef.current = onTap;
  const gRef = useRef(gestures);
  gRef.current = gestures;
  const hasGestures = !!gestures;
  const ratioRef = useRef(qrRatio);
  ratioRef.current = qrRatio;
  useEffect(() => {
    if (qrRatio !== undefined) face.engine?.setQrRatio(qrRatio);
  }, [qrRatio]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let disposed = false;
    let engine: import('@/face/FaceEngine').FaceEngine | null = null;
    const intro = !icon && !localStorage.getItem(INTRO_KEY);
    const params = new URLSearchParams(location.search);
    import('@/face/FaceEngine')
      .then(({ FaceEngine }) => {
        if (disposed) return;
        try {
          engine = new FaceEngine(canvas, {
            intro: intro && !params.has('nointro'),
            reducedMotion: reducedMotion() || params.has('still'),
            frame: (params.get('frame')?.split(',').map(Number) as [number, number, number] | undefined) ?? (debug ? [0, 0, 0.8] : frame) ?? undefined,
            tier: (params.get('tier') as QualityTier | null) ?? (icon ? 'medium' : undefined),
            mode: (params.get('mode') as RenderMode | null) ?? undefined,
            look: (params.get('look') as FaceLook | null) ?? look,
            qrRatio: ratioRef.current,
            onStats: debug ? setStats : undefined,
            onError: () => !disposed && setFailed(true),
          });
          if ((debug || import.meta.env.DEV) && !icon) (window as unknown as { __rangFace?: unknown }).__rangFace = engine; // 스크린샷·겹침 검사 스크립트가 얼굴 경계 상자를 읽는다(개발 서버·디버그만)
          face.attach(engine);
          if (!icon) localStorage.setItem(INTRO_KEY, '1');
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
  }, [frameKey, debug, icon, look]);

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

  // 잡아 돌리기: 두상(얼굴 상자를 넉넉히 넓힌 영역)을 누르고 끌면 같이 돈다. 놓으면 관성 후 제자리로.
  // 휴대폰은 세로 스크롤을 막지 않게 가로로 끌 때만 돈다(touch-action: pan-y).
  useEffect(() => {
    const c = canvasRef.current;
    if (!c || icon) return;
    let last: { x: number; y: number; id: number } | null = null;
    // 탭 판정용: 누른 위치·시각(잡지 않은 누름도 기록한다 — QR 이 떠 있으면 어디를 탭해도 닫힌다)
    let press: { x: number; y: number; at: number; id: number } | null = null;
    // R50-06: 판별기(탭·이중 탭·길게 누르기·당기기). 회전은 기존 잡아 돌리기가 그대로 맡는다
    const rec = hasGestures
      ? new GestureRecognizer(
          (ev: GestureEvent) => {
            const g = gRef.current;
            if (ev.type === 'tap') tapRef.current?.();
            else if (ev.type === 'double') g?.onDouble?.();
            else if (ev.type === 'longStart') g?.onLongStart?.();
            else if (ev.type === 'longEnd') g?.onLongEnd?.(ev.cancelled);
            else if (ev.type === 'pull') {
              face.engine?.release();
              g?.onPull?.();
            }
          },
          { double: !!gRef.current?.onDouble, long: !!gRef.current?.onLongStart },
        )
      : null;
    const onHead = (e: PointerEvent) => {
      const r = face.engine?.getFaceRect();
      if (!r) return false;
      const cr = c.getBoundingClientRect();
      const x = e.clientX - cr.left;
      const y = e.clientY - cr.top;
      const w = r.right - r.left;
      const h = r.bottom - r.top;
      return x > r.left - w * 0.5 && x < r.right + w * 0.9 && y > r.top - h * 0.6 && y < r.bottom + h * 0.25;
    };
    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const qrOn = face.qrState().text !== null;
      if (qrOn || (tapRef.current && onHead(e))) press = { x: e.clientX, y: e.clientY, at: performance.now(), id: e.pointerId };
      if (rec && !qrOn && onHead(e)) rec.down(e.pointerId, e.clientX, e.clientY, performance.now());
      if (qrOn || !onHead(e) || !face.engine) return;
      last = { x: e.clientX, y: e.clientY, id: e.pointerId };
      face.engine.grab();
      c.setPointerCapture(e.pointerId);
      c.classList.add('grabbing');
    };
    const move = (e: PointerEvent) => {
      rec?.move(e.pointerId, e.clientX, e.clientY);
      if (last && e.pointerId === last.id) {
        face.engine?.drag(e.clientX - last.x, e.pointerType === 'touch' ? 0 : e.clientY - last.y);
        last = { x: e.clientX, y: e.clientY, id: e.pointerId };
      } else if (e.pointerType !== 'touch') c.classList.toggle('grabbable', face.qrState().text === null && onHead(e));
    };
    const up = (e: PointerEvent) => {
      if (press && e.pointerId === press.id) {
        const p = press;
        press = null;
        if (e.type === 'pointerup' && isTap(e.clientX - p.x, e.clientY - p.y, performance.now() - p.at)) {
          if (face.qrState().text !== null) face.qrHide();
          else if (!rec) tapRef.current?.();
        }
      }
      if (rec) {
        if (e.type === 'pointercancel') rec.cancel(e.pointerId);
        else rec.up(e.pointerId, e.clientX, e.clientY, performance.now());
      }
      if (!last || e.pointerId !== last.id) return;
      last = null;
      face.engine?.release();
      c.classList.remove('grabbing');
    };
    c.addEventListener('pointerdown', down);
    c.addEventListener('pointermove', move);
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    return () => {
      c.removeEventListener('pointerdown', down);
      c.removeEventListener('pointermove', move);
      c.removeEventListener('pointerup', up);
      c.removeEventListener('pointercancel', up);
      rec?.dispose();
    };
  }, [failed, icon, hasGestures]);

  // 디버그: 1~6 상태, M 모드, G 글자 세트, W 호출 연출
  useEffect(() => {
    if (!debug) return;
    const modes: RenderMode[] = ['ascii', 'dither', 'mixed'];
    let glyph: 'latin' | 'hangul' = 'latin';
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      const n = Number(e.key);
      // 기존 1~6 그대로, 추가 상태는 7·8·9·0·-
      const extra: Record<string, number> = { '7': 6, '8': 7, '9': 8, '0': 9, '-': 10 };
      if (n >= 1 && n <= 6) face.set(FACE_STATES[n - 1]!);
      else if (e.key in extra) face.set(FACE_STATES[extra[e.key]!]!);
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

  return (
    <div className={`stage${icon ? ' stage-icon' : ''}${!icon && qr.text ? ' qr-active' : ''}${className ? ` ${className}` : ''}`} data-face-state={state}>
      {failed ? <StaticFace /> : <canvas ref={canvasRef} aria-hidden="true" />}
      {failed && qr.text && <QrFallback text={qr.text} />}
      {!icon && (
        <p className="sr-only" aria-live="polite">
          {COPY.stateSr[state]}
          {tool ? `, ${tool}` : ''}
        </p>
      )}
      {!icon && <QrBar text={qr.text} caption={qrCaption} onTap={onQr} />}
      {debug && !icon && <DebugPanel state={state} stats={stats} />}
    </div>
  );
}

function DebugPanel({ state, stats }: { state: FaceState; stats: FaceStats | null }) {
  return (
    <div className="debug mono" role="group" aria-label="얼굴 디버그">
      <div className="keys">
        {FACE_STATES.map((s, i) => (
          <button key={s} type="button" aria-pressed={s === state} onClick={() => face.set(s)}>
            {i + 1} {COPY.state[s]}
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

/**
 * 두상 아래 한 줄: 평소에는 "탭하면 QR"(키보드로도 누를 수 있는 버튼), QR 이 떠 있으면 안내 + 같은 링크 글자 + 복사·닫기.
 * 스크린 리더에는 QR 을 띄우고 닫을 때 알린다.
 */
function QrBar({ text, caption, onTap }: { text: string | null; caption?: ReactNode; onTap?: () => void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => setCopied(false), [text]);
  const copy = async () => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      /* 클립보드 권한이 없으면 링크 글자를 직접 선택해 복사한다 */
    }
  };
  return (
    <>
      <p className="sr-only" aria-live="polite">
        {text ? COPY.qr.shownSr : ''}
      </p>
      {text ? (
        <div className="qr-bar mono" role="group" aria-label={COPY.qr.linkLabel}>
          {caption && <span className="qr-cap">{caption}</span>}
          <span className="qr-link">
            <a href={text} target="_blank" rel="noopener noreferrer" title={text}>
              {text}
            </a>
            <button type="button" className="qr-act" onClick={() => void copy()}>
              {copied ? COPY.qr.copied : COPY.qr.copy}
            </button>
            <button type="button" className="qr-act" onClick={() => face.qrHide()}>
              {COPY.qr.close}
            </button>
          </span>
        </div>
      ) : (
        onTap && (
          <button type="button" className="qr-hint mono" onClick={onTap}>
            {COPY.qr.tapHint}
          </button>
        )
      )}
    </>
  );
}

/** WebGL 이 없을 때도 같은 QR(검은 바탕·밝은 모듈, 랭 화면과 같은 반전)을 그린다 */
function QrFallback({ text }: { text: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    let live = true;
    // QR 생성기는 이 대체 화면에서만 필요하다(평소에는 FaceEngine 청크가 들고 온다)
    void import('@/face/qr').then(({ makeQrMatrix }) => {
      if (live) draw(c, makeQrMatrix(text));
    });
    return () => {
      live = false;
    };
  }, [text]);
  return (
    <div className="qr-fallback" onClick={() => face.qrHide()}>
      <canvas ref={ref} aria-hidden="true" />
    </div>
  );
}
/** 모듈 1개 = 1픽셀(CSS 로 확대, pixelated) */
function draw(c: HTMLCanvasElement, m: boolean[][]) {
  c.width = m.length;
  c.height = m.length;
  const g = c.getContext('2d');
  if (!g) return;
  g.fillStyle = '#000';
  g.fillRect(0, 0, m.length, m.length);
  g.fillStyle = '#f2f2f2';
  m.forEach((row, y) => row.forEach((d, x) => d && g.fillRect(x, y, 1, 1)));
}

/** WebGL2가 없거나 모델을 읽지 못했을 때: 미리 렌더링한 흑백 두상(scripts/shots-face.mjs 가 만든 public/face-still.webp) */
function StaticFace() {
  return (
    <div className="stage-fallback" aria-hidden="true">
      <img src="/face-still.webp" alt="" width={900} height={900} decoding="async" />
    </div>
  );
}
