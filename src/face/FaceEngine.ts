// 얼굴 렌더러(흑백 액체 크롬). React에 의존하지 않는 순수 모듈이며 three.js로 그린다.
// 공개 API(상태·음량·시선·호출어·모드·글자 세트·구도·등급·움직임 줄이기·정리·통계)는 예전 WebGL2 SDF 엔진과 같다.
// 두상: three.js 예제의 머리 스캔 "Infinite, 3D Head Scan by Lee Perry-Smith"(CC BY 3.0, public/models/LICENSE.md).
import type { FaceState } from '@shared/types';
import {
  Box3,
  CanvasTexture,
  DataTexture,
  Group,
  HalfFloatType,
  LinearSRGBColorSpace,
  Matrix3,
  Mesh,
  NearestFilter,
  NoToneMapping,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  UnsignedByteType,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderer,
  WebGLRenderTarget,
  type BufferGeometry,
  type Texture,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createChromeMaterial, type ChromeUniforms } from './chromeMaterial';
import { BLUR_FS, BRIGHT_FS, COMPOSITE_FS, FULLSCREEN_VS } from './compositePass';
import { buildGlyphAtlas, type GlyphSet } from './glyphAtlas';
import { PIXEL_BASE, PROBE_WINDOW_MS, PROFILES, applyLook, detectHints, downgrade, initialTier, sceneScale, type FaceLook, type QualityProfile, type QualityTier } from './quality';
import { STATE_PARAMS, approach, type FaceParams } from './states';
import { buildStudio } from './studio';
import { QR_CELL_WINDOW, makeQrMatrix, qrPlacement, qrTextureData } from './qr';
import { QrParticles } from './qrParticles';
import { hashString, planParticles, sampleSurface, seededRandom, type SurfacePool } from './qrParticlePlan';

/** QR 변신 시간(초): 칸 방식 들어갈 때·나올 때, 입자 방식 들어갈 때·나올 때, 움직임 줄이기(페이드만) */
const QR_IN_S = 0.9;
const QR_OUT_S = 0.6;
const QR_PARTICLE_IN_S = 1.6;
const QR_PARTICLE_OUT_S = 1.1;
const QR_PLAIN_S = 0.2;
/** 밝은 모듈의 밝기(검은 바탕 위). 꽉 찬 흰색은 화면에서 너무 튀어 글자색(--ink-2)쪽으로 낮춘다 */
const QR_INK = 0.84;
/** 미리 뽑아 두는 두상 표면 점 수(이 중 보이는 쪽에서 등급별 입자 수만큼 고른다) */
const SURFACE_POOL = 16000;
/** QR 아래 안내·링크 줄 높이(CSS px, FaceStage .qr-bar) */
const QR_BAR_CSS = 52;

export type RenderMode = 'ascii' | 'dither' | 'mixed';

export interface FaceEngineOptions {
  glyphSet?: GlyphSet;
  /** 생각 상태의 분해 효과: 글자(ascii·mixed) 또는 디더 */
  mode?: RenderMode;
  tier?: QualityTier;
  reducedMotion?: boolean;
  /** 첫 진입 연출(림 라이트 → 반사가 차오름) */
  intro?: boolean;
  /** 화면 안에서 두상 위치: x·y(화면 높이 기준 비율), 배율 */
  frame?: [number, number, number];
  /** 두상 모양(기본 chrome). 로그인처럼 화면 전체를 덮는 곳은 pixel */
  look?: FaceLook;
  /** QR 한 변 = 화면 짧은 변 × 이 값(기본 0.6, 캔버스 안에 맞춰 줄어든다). 글자·폼이 캔버스 위에 겹치는 화면은 줄인다 */
  qrRatio?: number;
  /** 두상 모델 주소(기본 /models/LeePerrySmith.glb) */
  modelUrl?: string;
  onStats?: (s: FaceStats) => void;
  /** 모델을 읽지 못했을 때(화면이 정지 이미지로 대신한다) */
  onError?: (err: Error) => void;
}

export interface FaceStats {
  fps: number;
  frameMs: number;
  tier: QualityTier;
  state: FaceState;
  mode: RenderMode;
}

/** 얼굴(눈~턱) 경계 상자. 캔버스 기준 CSS 픽셀. 레이아웃이 UI와 겹치는지 검사할 때 쓴다. */
export interface FaceRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const MODE_INDEX: Record<RenderMode, number> = { ascii: 0, dither: 1, mixed: 0 };
const FOV = 25; // 망원(22~28°): 원근 왜곡을 줄인다
const BASE_YAW = -0.82; // 3/4 측면(약 47°): 얼굴이 화면 왼쪽을 보고 옆머리·귀가 보인다
const GAZE_MAX = (12 * Math.PI) / 180; // 시선은 최대 ±12°
const MODEL_URL = '/models/LeePerrySmith.glb';
// 모델(가슴까지 있는 흉상) 높이 대비 위치: 턱·입·눈 높이(아래에서 위로 비율). 화면 구도는 정수리~턱 기준으로 잡는다
const CHIN = 0.41;
const MOUTH = 0.54;
const BROW = 0.77;

function fullscreen(fs: string, uniforms: Record<string, { value: unknown }>) {
  return new Mesh(new PlaneGeometry(2, 2), new ShaderMaterial({ vertexShader: FULLSCREEN_VS, fragmentShader: fs, uniforms, depthTest: false, depthWrite: false }));
}

export class FaceEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(FOV, 1, 1, 200);
  private readonly pivot = new Group();
  private readonly ortho = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly post = new Scene();
  private readonly quad: Mesh;
  private readonly brightMat: ShaderMaterial;
  private readonly blurMat: ShaderMaterial;
  private readonly compMat: ShaderMaterial;
  private readonly chrome: ReturnType<typeof createChromeMaterial>;
  private readonly cu: ChromeUniforms;
  private envMap: Texture | null = null;
  private sceneRT: WebGLRenderTarget;
  private bloomA: WebGLRenderTarget;
  private bloomB: WebGLRenderTarget;
  private atlasTex: CanvasTexture | null = null;
  private atlasCount = 1;
  private head: Mesh | null = null;
  private headHeight = 8;
  /** 정수리~턱 높이(구도 기준) */
  private headSpan = 5;
  private chinY = 0;
  private bounds = new Box3();
  private faceSamples: Vector3[] = [];

  private profile: QualityProfile;
  private glyphSet: GlyphSet;
  private mode: RenderMode;
  private reducedMotion: boolean;
  private frame: [number, number, number];
  private readonly onStats?: (s: FaceStats) => void;
  private readonly onError?: (err: Error) => void;

  private state: FaceState = 'idle';
  private params: FaceParams = { ...STATE_PARAMS.idle };
  private level = 0;
  private levelSmooth = 0;
  private gaze = { x: 0, y: 0 };
  private yaw = 0;
  private yawVel = 0;
  private pitch = 0;
  private pitchVel = 0;
  private wakeUntil = 0;
  private invertUntil = 0;
  private reveal = 1;
  /** 다시 그리기 띠 시작 시각(ms), 다음 자동 실행 시각 */
  private sweepStart = -1;
  private nextSweep = performance.now() + 6000;
  private introStart = -1;
  /** 잡아 돌리기: 끌어서 더한 회전(라디안)과 관성, 마지막으로 끈 시각 */
  private dragYaw = 0;
  private dragPitch = 0;
  private dragVelYaw = 0;
  private dragVelPitch = 0;
  private dragging = false;
  private lastDragAt = -1e9;
  /** 픽셀 조립량: 상태 변화·회전 속도에서 생기고 천천히 줄어든다 */
  private buildPulse = 0;
  private cssW = 1;
  private cssH = 1;
  /** QR 변신: 현재 진행(0~1)·목표, 텍스처, 화면 위 정사각형(기기 픽셀, 아래 기준), 자동 복귀 타이머 */
  private qrMix = 0;
  private qrTarget = 0;
  private qrTex: DataTexture | null = null;
  private qrModules = 1;
  private qrText: string | null = null;
  private qrRect: { left: number; bottom: number; side: number } | null = null;
  private qrHold = 0;
  private qrRaf = 0;
  private qrRatio = 0.6;
  /** 입자 방식(B): 표면 점 묶음, QR 모듈 행렬, 렌더러 */
  private surface: SurfacePool | null = null;
  private qrMatrix: boolean[][] | null = null;
  private particles: QrParticles | null = null;

  private raf = 0;
  private running = false;
  private visible = true;
  private onScreen = true;
  private readonly startTime = performance.now();
  private lastFrame = 0;
  private lastDraw = 0;
  private probeFrames: number[] = [];
  private probeSince = -1;
  private readonly look: FaceLook;
  /** 직접 정한 등급(?tier=, 디버그 버튼)은 자동으로 내리지 않는다 */
  private tierPinned = false;
  private statsAcc = { frames: 0, since: performance.now(), ms: 0 };
  private disposed = false;
  private readonly ro: ResizeObserver;
  private readonly io: IntersectionObserver;
  private readonly onVisibility = () => {
    this.visible = document.visibilityState === 'visible';
    this.syncLoop();
  };

  constructor(canvas: HTMLCanvasElement, opts: FaceEngineOptions = {}) {
    this.canvas = canvas;
    if (!canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false })) throw new Error('WEBGL2_UNAVAILABLE');
    this.renderer = new WebGLRenderer({ canvas, alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'high-performance' });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = LinearSRGBColorSpace; // sRGB 변환·톤 매핑은 합성 셰이더가 직접 한다
    this.renderer.toneMapping = NoToneMapping;

    this.glyphSet = opts.glyphSet ?? 'latin';
    this.mode = opts.mode ?? 'mixed';
    this.reducedMotion = opts.reducedMotion ?? false;
    this.frame = opts.frame ?? [0, 0, 0.8];
    this.onStats = opts.onStats;
    this.onError = opts.onError;
    this.look = opts.look ?? 'chrome';
    this.qrRatio = opts.qrRatio ?? 0.6;
    this.profile = applyLook(PROFILES[opts.tier ?? initialTier(detectHints())], this.look);
    this.tierPinned = opts.tier !== undefined;
    if (opts.intro && !this.reducedMotion) {
      this.reveal = 0;
      this.introStart = performance.now();
    }

    this.chrome = createChromeMaterial(this.profile.tier === 'high' ? 3 : 2);
    this.cu = this.chrome.uniforms;
    this.scene.add(this.pivot);

    const rtOpts = { type: HalfFloatType, depthBuffer: true };
    this.sceneRT = new WebGLRenderTarget(1, 1, { ...rtOpts, samples: this.profile.msaa });
    this.bloomA = new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
    this.bloomB = new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
    this.brightMat = fullscreen(BRIGHT_FS, { tSrc: { value: null } }).material as ShaderMaterial;
    this.blurMat = fullscreen(BLUR_FS, { tSrc: { value: null }, uDir: { value: new Vector2() } }).material as ShaderMaterial;
    this.quad = fullscreen(COMPOSITE_FS, {
      tScene: { value: null },
      tBloom: { value: null },
      tAtlas: { value: null },
      uRes: { value: new Vector2(1, 1) },
      uCell: { value: 8 },
      uGlyphs: { value: 1 },
      uTime: { value: 0 },
      uDissolve: { value: 0 },
      uBandY: { value: 0 },
      uBloom: { value: 0 },
      uGrain: { value: 0.025 },
      uInvert: { value: 0 },
      uExposure: { value: 1 },
      uDitherPx: { value: 2 },
      uMode: { value: 0 },
      uBuild: { value: 0 },
      uIdleBuild: { value: 0 },
      uPixelBase: { value: 0 },
      tQr: { value: null },
      uQrMix: { value: 0 },
      uQrModules: { value: 1 },
      uQrPlain: { value: 0 },
      uQrWindow: { value: QR_CELL_WINDOW },
      uQrRect: { value: new Vector4(0, 0, 1, 1) },
      uQrParticles: { value: 0 },
      uQrInk: { value: QR_INK },
    });
    this.compMat = this.quad.material as ShaderMaterial;
    this.post.add(this.quad);

    this.envMap = buildStudio(this.renderer);
    this.scene.environment = this.envMap;

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
    this.io = new IntersectionObserver((entries) => {
      this.onScreen = entries.some((e) => e.isIntersecting);
      this.syncLoop();
    });
    this.io.observe(canvas);
    document.addEventListener('visibilitychange', this.onVisibility);

    this.resize();
    this.load(opts.modelUrl ?? MODEL_URL);
    this.syncLoop();
  }

  // ---------------- 공개 API ----------------
  setState(state: FaceState) {
    if (state === 'alert' && this.state !== 'alert' && this.animated) this.invertUntil = performance.now() + 200;
    if (state !== this.state && this.animated) {
      this.sweepStart = performance.now();
      // 성공은 "짧은 픽셀 정돈": 한 번 크게 흩었다가 다시 조립
      this.buildPulse = Math.max(this.buildPulse, state === 'success' ? 0.75 : 0.35);
    }
    this.state = state;
    this.kick();
  }
  getState() {
    return this.state;
  }
  /** 0..1 음량(듣기: 마이크 RMS, 말하기: TTS 근사) */
  setLevel(v: number) {
    this.level = Math.max(0, Math.min(1, v));
  }
  /** -1..1 시선 목표(커서·기기 기울기) */
  setGaze(x: number, y: number) {
    this.gaze.x = Math.max(-1, Math.min(1, x));
    this.gaze.y = Math.max(-1, Math.min(1, y));
  }
  /** 잡아 돌리기 시작(포인터 누름). QR 이 보이는 동안에는 돌리지 않는다 */
  grab() {
    if (this.qrTarget > 0) return;
    this.dragging = true;
    this.dragVelYaw = 0;
    this.dragVelPitch = 0;
    this.kick();
  }
  /** 끄는 중: 화면 px 이동량. 가로는 한 바퀴 이상도 돈다, 세로는 ±30°까지 */
  drag(dxPx: number, dyPx: number) {
    if (!this.dragging) return;
    const k = 0.0085;
    this.dragYaw += dxPx * k;
    this.dragPitch = Math.max(-0.52, Math.min(0.52, this.dragPitch + dyPx * k * 0.6));
    this.dragVelYaw = dxPx * k * 60;
    this.dragVelPitch = dyPx * k * 36;
    this.lastDragAt = performance.now();
  }
  /** 놓기: 관성으로 조금 더 돌다가 2초쯤 뒤 원래 3/4 측면으로 돌아온다 */
  release() {
    this.dragging = false;
    this.lastDragAt = performance.now();
  }
  /** R50-06 정면 복귀: 돌려 둔 두상을 바로 제자리(가장 가까운 바퀴)로 돌려보낸다 */
  front() {
    this.dragging = false;
    this.dragVelYaw = 0;
    this.dragVelPitch = 0;
    this.lastDragAt = 0;
    this.wakeUntil = Math.max(this.wakeUntil, performance.now() + 900);
    this.kick();
  }
  isDragging() {
    return this.dragging;
  }
  /**
   * 두상을 칸 단위로 부숴 QR 코드로 다시 조립한다(약 0.9초). holdMs 뒤 자동 복귀(0 이면 계속 유지).
   * 보이는 동안은 정면으로 고정하고 잡아 돌리기를 막는다.
   */
  showQr(text: string, opts: { holdMs?: number } = {}) {
    if (this.disposed) return;
    if (text !== this.qrText) {
      const matrix = makeQrMatrix(text);
      this.qrMatrix = matrix;
      const { data, size } = qrTextureData(matrix);
      this.qrTex?.dispose();
      const tex = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
      tex.minFilter = NearestFilter;
      tex.magFilter = NearestFilter;
      tex.generateMipmaps = false;
      tex.flipY = false;
      tex.needsUpdate = true;
      this.qrTex = tex;
      this.qrModules = size;
      this.qrText = text;
      // 다른 QR 이 떠 있었다면 처음부터 다시 조립한다
      this.qrMix = 0;
    }
    this.qrRect = null; // 다음 그리기 때 얼굴 위치로 다시 잡는다
    this.qrTarget = 1;
    this.dragging = false;
    this.dragVelYaw = 0;
    this.dragVelPitch = 0;
    clearTimeout(this.qrHold);
    const hold = opts.holdMs ?? 0;
    if (hold > 0) this.qrHold = window.setTimeout(() => this.hideQr(), hold);
    this.canvas.classList.add('qr-on');
    this.runQr();
  }
  setQrRatio(r: number) {
    this.qrRatio = r;
    this.qrRect = null;
    this.kick();
  }
  /** 두상으로 돌아온다(약 0.6초) */
  hideQr() {
    clearTimeout(this.qrHold);
    if (this.qrTarget === 0) return;
    this.qrTarget = 0;
    this.lastDragAt = -1e9;
    this.runQr();
  }
  /** QR 이 보이는(또는 조립 중인) 상태인지 */
  isQrShown() {
    return this.qrTarget > 0;
  }
  /** 스크린샷·검사용: 지금 QR 진행도와 화면 위 정사각형(CSS 픽셀, 위 기준) */
  getQrInfo() {
    const r = this.qrRect;
    const k = this.cssW / Math.max(1, this.canvas.width);
    return {
      mix: this.qrMix,
      text: this.qrText,
      rect: r ? { left: r.left * k, top: (this.canvas.height - r.bottom - r.side) * k, side: r.side * k, modules: this.qrModules } : null,
    };
  }

  /** 호출어를 들은 순간: 고개를 정면으로 돌린다(스프링, 약간 넘쳤다 돌아옴) */
  wake() {
    this.wakeUntil = performance.now() + 1100;
    this.kick();
  }
  setMode(mode: RenderMode) {
    this.mode = mode;
    this.kick();
  }
  getMode() {
    return this.mode;
  }
  setGlyphSet(set: GlyphSet) {
    this.glyphSet = set;
    this.buildAtlas();
    this.kick();
  }
  setFrame(frame: [number, number, number]) {
    this.frame = frame;
    this.kick();
  }
  setTier(tier: QualityTier, auto = false) {
    this.profile = applyLook(PROFILES[tier], this.look);
    if (!auto) this.tierPinned = true;
    this.probeFrames = [];
    this.probeSince = -1;
    this.sceneRT.samples = this.profile.msaa;
    this.chrome.material.defines = { OCTAVES: tier === 'high' ? 3 : 2 };
    this.chrome.material.needsUpdate = true;
    this.resize();
    this.syncLoop();
  }
  getTier() {
    return this.profile.tier;
  }
  setReducedMotion(v: boolean) {
    this.reducedMotion = v;
    this.syncLoop();
  }
  /** 모델을 읽어 첫 장을 그렸는지 */
  isReady() {
    return this.head !== null;
  }
  /** 얼굴(눈~턱) 경계 상자를 캔버스 기준 CSS 픽셀로 돌려준다. 모델이 아직 없으면 null */
  getFaceRect(): FaceRect | null {
    if (!this.head || this.faceSamples.length === 0) return null;
    // 커서가 움직일 때마다 불리므로(잡기 영역 판정) 50ms 안에는 지난 값을 쓴다
    const at = performance.now();
    if (this.rectCache && at - this.rectCache.at < 50) return this.rectCache.rect;
    const rect = this.computeFaceRect();
    this.rectCache = { at, rect };
    return rect;
  }
  private rectCache: { at: number; rect: FaceRect } | null = null;
  private computeFaceRect(): FaceRect {
    // 아직 한 장도 그리지 않았으면(백그라운드 탭·첫 프레임 전) 카메라가 원점에 있어 값이 터진다: 배치를 먼저 맞춘다
    if (!this.placed) this.place(0);
    this.camera.updateMatrixWorld();
    this.pivot.updateMatrixWorld(true);
    const v = new Vector3();
    let left = Infinity,
      top = Infinity,
      right = -Infinity,
      bottom = -Infinity;
    for (const s of this.faceSamples) {
      v.copy(s).applyMatrix4(this.head!.matrixWorld).project(this.camera);
      const x = ((v.x + 1) / 2) * this.cssW;
      const y = ((1 - v.y) / 2) * this.cssH;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    return { left, top, right, bottom };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.io.disconnect();
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.head?.geometry.dispose();
    this.chrome.material.dispose();
    for (const m of [this.brightMat, this.blurMat, this.compMat]) m.dispose();
    this.quad.geometry.dispose();
    this.sceneRT.dispose();
    this.bloomA.dispose();
    this.bloomB.dispose();
    this.atlasTex?.dispose();
    this.qrTex?.dispose();
    this.particles?.dispose();
    clearTimeout(this.qrHold);
    cancelAnimationFrame(this.qrRaf);
    this.envMap?.dispose();
    this.renderer.dispose();
  }

  // ---------------- 내부 ----------------
  private get animated() {
    return !this.reducedMotion && this.profile.tier !== 'low';
  }

  private load(url: string) {
    new GLTFLoader().load(
      url,
      (gltf) => {
        if (this.disposed) return;
        let found: Mesh | null = null;
        gltf.scene.traverse((o) => {
          if (!found && (o as Mesh).isMesh) found = o as Mesh;
        });
        if (!found) return this.fail(new Error('MODEL_NO_MESH'));
        const mesh = found as Mesh;
        const geo = mesh.geometry as BufferGeometry;
        geo.computeBoundingBox();
        const box = geo.boundingBox!;
        const H = box.max.y - box.min.y;
        // 회전 중심을 머리 가운데(정수리와 턱 사이)로 옮긴다
        const pivotY = box.min.y + H * ((1 + CHIN) / 2);
        const center = box.getCenter(new Vector3());
        geo.translate(-center.x, -pivotY, -center.z);
        geo.computeBoundingBox();
        this.bounds.copy(geo.boundingBox!);
        this.headHeight = H;
        this.chinY = this.bounds.min.y + H * CHIN;
        this.headSpan = this.bounds.max.y - this.chinY;
        this.faceSamples = this.sampleFace(geo);
        // QR 입자 출발점: 표면 점을 넓이 비례로 미리 뽑아 둔다(결정적 난수)
        this.surface = sampleSurface(geo.getAttribute('position').array, geo.index ? geo.index.array : null, SURFACE_POOL, seededRandom(7));
        const head = new Mesh(geo, this.chrome.material);
        this.head = head;
        this.pivot.add(head);
        // 입 위치(말하기 무늬 중심)
        this.cu.uMouthPos.value.set(0, this.bounds.min.y + H * MOUTH, this.bounds.max.z * 0.85);
        this.cu.uTopY.value = this.bounds.max.y;
        this.cu.uBottomY.value = this.bounds.min.y + H * 0.3;
        this.kick();
      },
      undefined,
      (err) => this.fail(err instanceof Error ? err : new Error(String(err))),
    );
  }

  private fail(err: Error) {
    console.warn('face_model_failed', err.message);
    this.onError?.(err);
  }

  /** 눈~턱 범위의 정면 정점 일부를 골라 둔다(경계 상자 계산용) */
  private sampleFace(geo: BufferGeometry): Vector3[] {
    const pos = geo.getAttribute('position');
    const b = this.bounds;
    const h = b.max.y - b.min.y;
    const eyeY = b.min.y + h * BROW;
    const chinY = b.min.y + h * CHIN;
    const out: Vector3[] = [];
    for (let i = 0; i < pos.count; i += 7) {
      const x = pos.getX(i),
        y = pos.getY(i),
        z = pos.getZ(i);
      if (y <= eyeY && y >= chinY && z > b.max.z * 0.35) out.push(new Vector3(x, y, z));
    }
    return out;
  }

  /** 정지 모드(움직임 줄이기·낮은 등급)에서도 상태가 바뀌면 한 장은 다시 그린다 */
  private kick() {
    if (!this.animated && !this.disposed) {
      this.params = { ...STATE_PARAMS[this.state] };
      requestAnimationFrame(() => this.draw(performance.now()));
    }
  }

  private syncLoop() {
    const shouldRun = this.animated && this.visible && this.onScreen && !this.disposed;
    if (shouldRun && !this.running) {
      this.running = true;
      this.lastFrame = performance.now();
      this.raf = requestAnimationFrame(this.tick);
    } else if (!shouldRun && this.running) {
      this.running = false;
      cancelAnimationFrame(this.raf);
    }
    if (!this.animated) this.kick();
    // 전환 도중 등급이 낮아지거나 움직임 줄이기가 켜져 평소 루프가 멈춰도 QR 전환은 끝까지 간다
    if (this.qrMix !== this.qrTarget && !this.running) this.runQr();
  }

  private readonly tick = (now: number) => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.tick);
    // 오프라인은 저비용: 초당 2장만
    const minGap = (this.state === 'offline' ? 500 : 1000 / this.profile.fps) - 2;
    if (now - this.lastDraw < minGap) return;
    const dt = Math.min(0.05, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    const t0 = performance.now();
    this.update(now, dt);
    this.draw(now);
    this.measure(now, performance.now() - t0, now - this.lastDraw);
    this.lastDraw = now;
  };

  private update(now: number, dt: number) {
    this.params = approach(this.params, STATE_PARAMS[this.state], dt);
    this.levelSmooth += (this.level - this.levelSmooth) * (1 - Math.exp(-dt / 0.08));
    const t = (now - this.startTime) / 1000;
    const p = this.params;
    // 시선: 커서·기울기를 따라 최대 ±12°, 대기 중에는 아주 천천히 살핀다. 호출어에는 정면으로(스프링)
    const driftYaw = Math.sin(t * 0.19) * p.drift + Math.sin(t * 0.47) * p.drift * 0.3;
    const driftPitch = Math.sin(t * 0.15 + 1.3) * p.drift * 0.4;
    // QR 이 보이는 동안은 호출어 때처럼 정면으로 고정(시선·흔들림 없음)
    const waking = now < this.wakeUntil || this.qrTarget > 0;
    // 찾기: 좌우로 천천히 살핀다 / 승인 대기·성공·오프라인: 정면 응시(커서를 따르지 않음)
    const follow = 1 - Math.min(1, p.stare);
    const sweepYaw = Math.sin(t * 1.7) * 0.32 * p.sweep;
    const targetYaw = waking ? -BASE_YAW : (this.gaze.x * GAZE_MAX + driftYaw) * follow + sweepYaw - BASE_YAW * (1 - follow);
    const targetPitch = waking ? -0.03 : (-this.gaze.y * GAZE_MAX * 0.6 + driftPitch) * follow - 0.03 * (1 - follow);
    const k = waking ? 38 : 9; // 무겁고 느리게
    const c = waking ? 8.5 : 6.5;
    this.yawVel += ((targetYaw - this.yaw) * k - this.yawVel * c) * dt;
    this.pitchVel += ((targetPitch - this.pitch) * k - this.pitchVel * c) * dt;
    this.yaw += this.yawVel * dt;
    this.pitch += this.pitchVel * dt;
    // 잡아 돌리기: 끄는 동안은 손을 따라가고, 놓으면 관성 → 1.6초 머문 뒤 스프링으로 가장 가까운 정면 바퀴로 돌아온다
    this.stepQr(dt);
    if (!this.dragging) {
      const damp = Math.exp(-dt * 3.2);
      this.dragVelYaw *= damp;
      this.dragVelPitch *= damp;
      this.dragYaw += this.dragVelYaw * dt;
      this.dragPitch = Math.max(-0.52, Math.min(0.52, this.dragPitch + this.dragVelPitch * dt));
      if (now - this.lastDragAt > 1600) {
        const home = Math.round(this.dragYaw / (Math.PI * 2)) * Math.PI * 2;
        const s = 1 - Math.exp(-dt * 2.4);
        this.dragYaw += (home - this.dragYaw) * s;
        this.dragPitch += (0 - this.dragPitch) * s;
        if (Math.abs(home - this.dragYaw) < 1e-3) this.dragYaw = this.dragYaw - home; // 바퀴 수 정리
      }
    }
    // 회전 속도만큼 픽셀이 흩어졌다 다시 조립된다
    const spin = Math.min(1, Math.abs(this.dragVelYaw) * 0.18 + Math.abs(this.dragVelPitch) * 0.2);
    this.buildPulse = Math.max(this.buildPulse * Math.exp(-dt * 1.6), spin * 0.55);
    if (this.introStart >= 0) {
      const u = Math.min(1, (now - this.introStart) / 1800); // 펜으로 등고선 그리기 → 반사가 차오름(1.8초 이하)
      this.reveal = u;
      if (u >= 1) this.introStart = -1;
    }
  }

  private placed = false;
  private place(t: number) {
    this.placed = true;
    const [fx, fy, fs] = this.frame;
    const aspect = this.cssW / this.cssH;
    this.camera.aspect = aspect;
    // 정수리~턱이 화면 높이의 (배율×0.62)가 되도록 거리를 정한다. 배율 0.8 → 약 50%(목까지 보면 약 72%)
    const visH = this.headSpan / (0.62 * Math.max(0.1, fs));
    const dist = visH / (2 * Math.tan((FOV * Math.PI) / 360));
    this.camera.position.set(0, 0, dist);
    this.camera.near = Math.max(0.1, dist - this.headHeight * 2);
    this.camera.far = dist + this.headHeight * 2;
    this.camera.updateProjectionMatrix();
    // 숨 쉬듯 미세한 위아래(진폭 약 1.5px)
    const pxToWorld = visH / Math.max(1, this.cssH);
    const breathe = this.animated ? Math.sin(t * ((2 * Math.PI) / 5.2)) * 1.5 * pxToWorld : 0;
    this.pivot.position.set(fx * visH, -fy * visH + breathe, 0);
    this.pivot.rotation.set(this.pitch + this.dragPitch, BASE_YAW + this.yaw + this.dragYaw, 0, 'YXZ');
  }

  private draw(now: number) {
    if (this.disposed) return;
    const t = this.animated ? (now - this.startTime) / 1000 : 4.0;
    const p = this.params;
    const lvl = this.state === 'speaking' || this.state === 'listening' ? this.levelSmooth : 0;
    const r = this.renderer;
    this.place(t);

    // 크롬 재질
    const cu = this.cu;
    cu.uTime.value = t;
    cu.uFlow.value = p.flow * (1 + p.ripple * lvl * 1.4);
    cu.uDensity.value = p.density * (1 + p.ripple * lvl * 0.5);
    cu.uRim.value = p.rim + p.ripple * lvl * 0.6;
    cu.uScan.value = p.scan;
    const b = this.bounds;
    const top = b.max.y - this.headHeight * 0.01;
    const chin = this.chinY;
    cu.uScanY.value = top + (chin - top) * ((t / 2.6) % 1);
    cu.uMouth.value = p.mouth * (0.2 + lvl * 1.4);
    cu.uAlert.value = p.alert;
    cu.uReveal.value = this.reveal;
    // 다시 그리기 띠: 상태가 바뀔 때, 대기 중에는 9~15초마다 한 번(1.1초)
    if (this.animated && this.state === 'idle' && now > this.nextSweep && this.sweepStart < 0) this.sweepStart = now;
    if (this.sweepStart >= 0) {
      const sw = (now - this.sweepStart) / 1100;
      if (sw >= 1) {
        this.sweepStart = -1;
        this.nextSweep = now + 9000 + Math.random() * 6000;
        cu.uSweep.value = -1;
      } else cu.uSweep.value = (1 - Math.pow(1 - sw, 2)) * 1.3; // 띠 뒤쪽(0.28)까지 다 지나가게 끝을 넘긴다
    } else cu.uSweep.value = -1;
    this.chrome.material.envMapIntensity = p.exposure * (1 + p.mouth * lvl * 0.06);

    // 1) 두상 → 장면 버퍼(MSAA)
    r.setRenderTarget(this.sceneRT);
    r.setClearColor(0x000000, 0);
    r.clear();
    if (this.head) r.render(this.scene, this.camera);

    // 2) 블룸(높음 등급만): 밝은 곳만 1/4 해상도로 흐림
    if (this.profile.bloom && this.animated) {
      this.quad.material = this.brightMat;
      this.brightMat.uniforms.tSrc!.value = this.sceneRT.texture;
      r.setRenderTarget(this.bloomA);
      r.render(this.post, this.ortho);
      this.quad.material = this.blurMat;
      const bw = this.bloomA.width,
        bh = this.bloomA.height;
      for (let i = 0; i < 2; i++) {
        this.blurMat.uniforms.tSrc!.value = this.bloomA.texture;
        (this.blurMat.uniforms.uDir!.value as Vector2).set(1 / bw, 0);
        r.setRenderTarget(this.bloomB);
        r.render(this.post, this.ortho);
        this.blurMat.uniforms.tSrc!.value = this.bloomB.texture;
        (this.blurMat.uniforms.uDir!.value as Vector2).set(0, 1 / bh);
        r.setRenderTarget(this.bloomA);
        r.render(this.post, this.ortho);
      }
    }

    // 3) 합성 → 화면
    this.quad.material = this.compMat;
    const u = this.compMat.uniforms;
    const dpr = this.dpr();
    u.tScene!.value = this.sceneRT.texture;
    u.tBloom!.value = this.bloomA.texture;
    u.tAtlas!.value = this.atlasTex;
    (u.uRes!.value as Vector2).set(this.canvas.width, this.canvas.height);
    u.uCell!.value = Math.round(this.profile.cell * dpr);
    u.uDitherPx!.value = Math.max(1, Math.round(this.profile.ditherPx * dpr));
    u.uGlyphs!.value = this.atlasCount;
    u.uTime!.value = t;
    u.uDissolve!.value = p.dissolve;
    u.uBandY!.value = -0.15 + ((t / 1.9) % 1) * 1.3;
    u.uBloom!.value = this.profile.bloom && this.animated ? 0.35 : 0;
    u.uGrain!.value = this.animated ? 0.025 : 0.02;
    u.uInvert!.value = now < this.invertUntil ? 1 : 0;
    u.uExposure!.value = p.exposure;
    u.uMode!.value = MODE_INDEX[this.mode];
    // 첫 진입: 큰 픽셀 블록에서 고운 픽셀로 조립(앞 65%) → 크롬. 이후 상태 변화·회전·대기 조각
    const introBuild = this.reveal < 1 ? Math.max(0, 1 - this.reveal / 0.65) : 0;
    u.uBuild!.value = this.animated ? Math.min(1, introBuild + this.buildPulse) : 0;
    u.uIdleBuild!.value = this.animated && this.reveal >= 1 ? (this.state === 'alert' ? 0 : 0.42) : 0;
    // 픽셀 모양: 움직이지 않는(낮은 등급·움직임 줄이기) 때에도 픽셀로 보인다
    u.uPixelBase!.value = this.look === 'pixel' && this.reveal >= 1 ? PIXEL_BASE : 0;
    // QR: 화면 위 정사각형은 보이기 시작할 때 한 번 정한다(정면으로 도는 동안 흔들리지 않게)
    u.uQrMix!.value = this.qrTex ? this.qrMix : 0;
    if (this.qrTex && this.qrMix > 0) {
      if (!this.qrRect) this.qrRect = this.placeQr();
      u.tQr!.value = this.qrTex;
      u.uQrModules!.value = this.qrModules;
      u.uQrPlain!.value = this.animated ? 0 : 1;
      u.uQrParticles!.value = this.particleMode ? 1 : 0;
      (u.uQrRect!.value as Vector4).set(this.qrRect.left, this.qrRect.bottom, this.qrRect.side, this.qrRect.side);
    }
    r.setRenderTarget(null);
    r.setClearColor(0x000000, 0);
    r.clear();
    r.render(this.post, this.ortho);

    // 4) QR 입자(방식 B): 합성 위에 같은 카메라로 덧그린다. 다 도착하면(0.98) 또렷한 QR 만 남는다
    if (this.particleMode && this.qrTex && this.qrRect && this.qrMix > 0.001 && this.qrMix < 0.98) this.drawParticles(t);
  }

  /** 입자 방식을 쓸지: 움직이는 등급이고 등급별 입자 수가 있으며 두상 표면을 읽었을 때 */
  private get particleMode() {
    return this.animated && this.profile.qrParticles > 0 && this.head !== null && this.surface !== null;
  }

  private drawParticles(t: number) {
    const rect = this.qrRect!;
    const key = `${this.qrText}|${rect.left},${rect.bottom},${rect.side}|${this.profile.qrParticles}|${this.canvas.width}x${this.canvas.height}`;
    this.particles ??= new QrParticles(QR_INK);
    if (this.particles.key !== key) this.buildParticles(key);
    const dpr = this.dpr();
    this.particles.update({
      head: this.head!.matrixWorld,
      mix: this.qrMix,
      startPx: Math.max(3, Math.round(this.profile.cell * dpr)),
      endPx: rect.side / this.qrModules,
      arc: this.headSpan * 0.32,
      time: t,
      resW: this.canvas.width,
      resH: this.canvas.height,
      atlas: this.atlasTex,
      glyphs: this.atlasCount,
    });
    const r = this.renderer;
    r.autoClear = false;
    r.render(this.particles.scene, this.camera);
    r.autoClear = true;
  }

  /**
   * 지금 보이는 두상 표면(카메라를 향한 면)에서 등급별 개수만큼 점을 골라 QR 칸에 배정한다.
   * 도착점은 칸 가운데를 두상 회전 중심 깊이(z=0) 평면으로 되돌려 투영한 월드 좌표.
   */
  private buildParticles(key: string) {
    const head = this.head!;
    const pool = this.surface!;
    const matrix = this.qrMatrix!;
    const rect = this.qrRect!;
    this.camera.updateMatrixWorld();
    this.pivot.updateMatrixWorld(true);
    const M = head.matrixWorld;
    const nm = new Matrix3().getNormalMatrix(M);
    const cam = this.camera.position;
    const rand = seededRandom(hashString(this.qrText ?? '') ^ 0x9e3779b9);
    const v = new Vector3();
    const n = new Vector3();
    const to = new Vector3();
    const cand: number[] = [];
    const candY: number[] = [];
    const candLum: number[] = [];
    for (let i = 0; i < pool.count; i++) {
      v.fromArray(pool.pos, i * 3).applyMatrix4(M);
      n.fromArray(pool.nrm, i * 3).applyMatrix3(nm).normalize();
      const facing = n.dot(to.copy(cam).sub(v).normalize());
      if (facing < 0.12) continue;
      v.project(this.camera);
      if (Math.abs(v.x) > 1.02 || Math.abs(v.y) > 1.02) continue;
      cand.push(i);
      candY.push(v.y);
      candLum.push(0.45 + 0.55 * facing);
    }
    if (cand.length === 0) return;
    // 후보를 섞어 등급별 개수만큼
    const order = cand.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
    const pick = order.slice(0, Math.min(this.profile.qrParticles, order.length));
    const plan = planParticles(
      pick.map((k) => candY[k]!),
      matrix,
      rand,
    );
    // 칸이 입자보다 많으면(아주 긴 링크) 출발점을 다시 쓴다
    const N = plan.count;
    const starts = new Float32Array(N * 3);
    const ends = new Float32Array(N * 3);
    const seed = new Float32Array(N);
    const lum = new Float32Array(N);
    const size = matrix.length;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const mpx = rect.side / size;
    const halfH = this.camera.position.z * Math.tan((FOV * Math.PI) / 360);
    const halfW = halfH * (W / H);
    for (let i = 0; i < N; i++) {
      const k = pick[i % pick.length]!;
      const src = cand[k]!;
      starts[i * 3] = pool.pos[src * 3]!;
      starts[i * 3 + 1] = pool.pos[src * 3 + 1]!;
      starts[i * 3 + 2] = pool.pos[src * 3 + 2]!;
      lum[i] = candLum[k]!;
      seed[i] = rand();
      const c = plan.module[i]!;
      const col = c % size;
      const row = Math.floor(c / size);
      const fx = rect.left + (col + 0.5) * mpx;
      const fy = rect.bottom + (size - 1 - row + 0.5) * mpx; // 아래 기준
      ends[i * 3] = ((fx / W) * 2 - 1) * halfW;
      ends[i * 3 + 1] = ((fy / H) * 2 - 1) * halfH;
      ends[i * 3 + 2] = 0;
    }
    this.particles!.build(key, { count: N, starts, ends, delay: plan.delay, kind: plan.kind, seed, lum });
  }

  /** 첫 2초 프레임 시간을 재서 등급을 한 단계 내린다 */
  private measure(now: number, workMs: number, gapMs: number) {
    // 3초 창마다 프레임 시간 중앙값을 보고 느리면 한 단계 내린다(올리지는 않는다: 깜빡임 방지).
    // 모델을 읽은 뒤부터, 탭이 숨겨졌다 돌아온 첫 프레임처럼 튀는 값(>500ms)은 뺀다
    if (!this.tierPinned && this.head && this.profile.tier !== 'low') {
      if (this.probeSince < 0) this.probeSince = now;
      if (gapMs < 500) this.probeFrames.push(Math.max(workMs, gapMs));
      if (now - this.probeSince > PROBE_WINDOW_MS && this.probeFrames.length > 10) {
        const sorted = [...this.probeFrames].sort((a, b) => a - b);
        const median = sorted[Math.floor(sorted.length / 2)]!;
        this.probeFrames = [];
        this.probeSince = now;
        const next = downgrade(this.profile.tier, median, this.profile.fps);
        if (next !== this.profile.tier) this.setTier(next, true);
      }
    }
    const acc = this.statsAcc;
    acc.frames++;
    acc.ms += workMs;
    if (now - acc.since > 500) {
      this.onStats?.({
        fps: Math.round((acc.frames * 1000) / (now - acc.since)),
        frameMs: Math.round((acc.ms / acc.frames) * 10) / 10,
        tier: this.profile.tier,
        state: this.state,
        mode: this.mode,
      });
      acc.frames = 0;
      acc.ms = 0;
      acc.since = now;
    }
  }

  private dpr() {
    return Math.min(window.devicePixelRatio || 1, this.profile.maxDpr);
  }

  private resize() {
    if (this.disposed) return;
    const rect = this.canvas.getBoundingClientRect();
    this.cssW = Math.max(1, rect.width);
    this.cssH = Math.max(1, rect.height);
    const dpr = this.dpr();
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(this.cssW, this.cssH, false);
    // 장면은 픽셀 상한 안에서만 그린다(합성은 화면 해상도 그대로)
    const k = sceneScale(this.cssW * dpr, this.cssH * dpr, this.profile.scenePx);
    const w = Math.max(1, Math.round(this.cssW * dpr * k));
    const h = Math.max(1, Math.round(this.cssH * dpr * k));
    this.sceneRT.setSize(w, h);
    this.bloomA.setSize(Math.max(1, w >> 2), Math.max(1, h >> 2));
    this.bloomB.setSize(Math.max(1, w >> 2), Math.max(1, h >> 2));
    this.buildAtlas();
    this.qrRect = null;
    this.kick();
  }

  /** QR 진행도를 목표 쪽으로 옮긴다(들어갈 때 0.9초, 나올 때 0.6초, 움직임 줄이기는 0.2초 페이드) */
  private stepQr(dt: number) {
    if (this.qrMix === this.qrTarget) return;
    const plain = !this.animated;
    const rising = this.qrTarget > this.qrMix;
    const dur = plain ? QR_PLAIN_S : this.particleMode ? (rising ? QR_PARTICLE_IN_S : QR_PARTICLE_OUT_S) : rising ? QR_IN_S : QR_OUT_S;
    const step = dt / dur;
    this.qrMix = this.qrTarget > this.qrMix ? Math.min(this.qrTarget, this.qrMix + step) : Math.max(this.qrTarget, this.qrMix - step);
    if (this.qrMix === 0) this.canvas.classList.remove('qr-on');
  }

  /** 정지 모드(움직임 줄이기·낮은 등급)는 평소 루프가 없으므로 전환하는 동안만 따로 그린다 */
  private runQr() {
    if (this.animated && this.running) return;
    cancelAnimationFrame(this.qrRaf);
    let last = performance.now();
    const frame = (now: number) => {
      if (this.disposed) return;
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      this.stepQr(dt);
      this.draw(now);
      if (this.qrMix !== this.qrTarget && !(this.animated && this.running)) this.qrRaf = requestAnimationFrame(frame);
    };
    this.qrRaf = requestAnimationFrame(frame);
  }

  /** 얼굴 중심(모델이 아직 없으면 캔버스 중앙)에 QR 정사각형을 놓는다. 기기 픽셀, 아래 기준 */
  private placeQr() {
    const W = this.canvas.width;
    const H = this.canvas.height;
    const k = W / Math.max(1, this.cssW);
    const fr = this.head ? this.computeFaceRect() : null;
    const cx = fr && Number.isFinite(fr.left) ? ((fr.left + fr.right) / 2) * k : W / 2;
    const cy = fr && Number.isFinite(fr.top) ? ((fr.top + fr.bottom) / 2) * k : H / 2;
    // 아래 QR_BAR_CSS 는 안내·링크 줄 자리로 비워 둔다(글자가 모듈을 가리면 인식이 안 된다)
    const usable = Math.max(1, H - QR_BAR_CSS * k);
    // 한 변: 화면(창) 짧은 변 × qrRatio. 캔버스가 그보다 작으면 캔버스 안에 맞춘다
    const want = Math.min(window.innerWidth, window.innerHeight) * k * this.qrRatio;
    const p = qrPlacement(W, usable, cx, cy, this.qrModules, want);
    return { left: p.left, bottom: H - p.top - p.side, side: p.side };
  }

  private buildAtlas() {
    const atlas = buildGlyphAtlas(this.glyphSet, Math.round(this.profile.cell * this.dpr()));
    this.atlasTex?.dispose();
    const tex = new CanvasTexture(atlas.canvas);
    tex.flipY = false;
    tex.minFilter = NearestFilter;
    tex.magFilter = NearestFilter;
    tex.generateMipmaps = false;
    this.atlasTex = tex;
    this.atlasCount = atlas.count;
  }
}

