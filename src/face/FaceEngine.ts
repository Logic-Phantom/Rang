// 얼굴 렌더러. React에 의존하지 않는 순수 모듈이며 WebGL2 두 패스(두상 레이마칭 → ASCII/디더)로 그린다.
import type { FaceState } from '@shared/types';
import { ASCII_FS } from './asciiPass';
import { buildGlyphAtlas, type GlyphSet } from './glyphAtlas';
import { FULLSCREEN_VS, HEAD_FS } from './headScene';
import { PROFILES, detectHints, downgrade, initialTier, type QualityProfile, type QualityTier } from './quality';
import { STATE_PARAMS, approach, type FaceParams } from './states';

export type RenderMode = 'ascii' | 'dither' | 'mixed';

export interface FaceEngineOptions {
  glyphSet?: GlyphSet;
  mode?: RenderMode;
  tier?: QualityTier;
  reducedMotion?: boolean;
  /** 첫 진입 연출(글자가 모여 두상이 됨) */
  intro?: boolean;
  /** 화면 안에서 두상 위치: x·y(높이 기준 비율), 배율 */
  frame?: [number, number, number];
  onStats?: (s: FaceStats) => void;
}

export interface FaceStats {
  fps: number;
  frameMs: number;
  tier: QualityTier;
  state: FaceState;
  mode: RenderMode;
}

const MODE_INDEX: Record<RenderMode, number> = { ascii: 0, dither: 1, mixed: 2 };
const BG: [number, number, number] = [8 / 255, 63 / 255, 227 / 255]; // #083FE3 ≈ oklch(0.47 0.25 264)
const INK: [number, number, number] = [242 / 255, 245 / 255, 255 / 255];
const RED: [number, number, number] = [1, 74 / 255, 61 / 255];

type Uniforms = Record<string, WebGLUniformLocation | null>;

export class FaceEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly headProg: WebGLProgram;
  private readonly asciiProg: WebGLProgram;
  private readonly headU: Uniforms;
  private readonly asciiU: Uniforms;
  private readonly vao: WebGLVertexArrayObject;
  private sceneTex: WebGLTexture;
  private fbo: WebGLFramebuffer;
  private atlasTex: WebGLTexture;
  private atlasCount = 1;
  private sceneW = 1;
  private sceneH = 1;

  private profile: QualityProfile;
  private glyphSet: GlyphSet;
  private mode: RenderMode;
  private reducedMotion: boolean;
  private frame: [number, number, number];
  private readonly onStats?: (s: FaceStats) => void;

  private state: FaceState = 'idle';
  private params: FaceParams = { ...STATE_PARAMS.idle };
  private level = 0;
  private gaze = { x: 0, y: 0 };
  private yaw = 0.35;
  private yawVel = 0;
  private pitch = 0;
  private pitchVel = 0;
  private wakeUntil = 0;
  private assemble = 1;
  private introStart = -1;

  private raf = 0;
  private running = false;
  private visible = true;
  private onScreen = true;
  private startTime = performance.now();
  private lastFrame = 0;
  private lastDraw = 0;
  private probeFrames: number[] = [];
  private probeDone = false;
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
    const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WEBGL2_UNAVAILABLE');
    this.gl = gl;
    this.glyphSet = opts.glyphSet ?? 'latin';
    this.mode = opts.mode ?? 'mixed';
    this.reducedMotion = opts.reducedMotion ?? false;
    this.frame = opts.frame ?? [0.1, -0.02, 0.8];
    this.onStats = opts.onStats;
    this.profile = PROFILES[opts.tier ?? initialTier(detectHints())];
    if (opts.intro && !this.reducedMotion) {
      this.assemble = 0;
      this.introStart = performance.now();
    }

    this.headProg = this.program(FULLSCREEN_VS, HEAD_FS);
    this.asciiProg = this.program(FULLSCREEN_VS, ASCII_FS);
    this.headU = this.uniforms(this.headProg, ['uRes', 'uTime', 'uRot', 'uRipple', 'uMouth', 'uScan', 'uScanY', 'uExposure', 'uFrame']);
    this.asciiU = this.uniforms(this.asciiProg, [
      'uScene', 'uAtlas', 'uCanvas', 'uCell', 'uDitherPx', 'uGlyphs', 'uMode', 'uTime', 'uScramble', 'uAlert', 'uMouth', 'uFlow', 'uAssemble', 'uBg', 'uInk', 'uRed',
    ]);

    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    for (const prog of [this.headProg, this.asciiProg]) {
      const loc = gl.getAttribLocation(prog, 'aPos');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    }
    this.vao = vao;

    this.sceneTex = gl.createTexture()!;
    this.fbo = gl.createFramebuffer()!;
    this.atlasTex = gl.createTexture()!;

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
    this.io = new IntersectionObserver((entries) => {
      this.onScreen = entries.some((e) => e.isIntersecting);
      this.syncLoop();
    });
    this.io.observe(canvas);
    document.addEventListener('visibilitychange', this.onVisibility);
    canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());

    this.resize();
    this.syncLoop();
  }

  // ---------------- 공개 API ----------------
  setState(state: FaceState) {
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
  /** 호출어를 들은 순간: 고개를 정면으로 빠르게 돌린다(약간 넘쳤다 돌아옴) */
  wake() {
    this.wakeUntil = performance.now() + 900;
    this.yawVel += Math.sign(this.yaw || 1) * -1.8;
    this.pitchVel -= 0.5;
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
  setTier(tier: QualityTier) {
    this.profile = PROFILES[tier];
    this.probeDone = true;
    this.resize();
  }
  getTier() {
    return this.profile.tier;
  }
  setReducedMotion(v: boolean) {
    this.reducedMotion = v;
    this.syncLoop();
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.io.disconnect();
    document.removeEventListener('visibilitychange', this.onVisibility);
    const gl = this.gl;
    gl.deleteProgram(this.headProg);
    gl.deleteProgram(this.asciiProg);
    gl.deleteTexture(this.sceneTex);
    gl.deleteTexture(this.atlasTex);
    gl.deleteFramebuffer(this.fbo);
  }

  // ---------------- 내부 ----------------
  private get animated() {
    return !this.reducedMotion && this.profile.tier !== 'low';
  }

  /** 정지 모드(움직임 줄이기·낮은 등급)에서도 상태가 바뀌면 한 장은 다시 그린다 */
  private kick() {
    if (!this.animated && !this.disposed) {
      this.params = { ...STATE_PARAMS[this.state] };
      requestAnimationFrame(() => this.draw(performance.now(), 0));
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
  }

  private readonly tick = (now: number) => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.tick);
    const minGap = 1000 / this.profile.fps - 2;
    if (now - this.lastDraw < minGap) return;
    const dt = Math.min(0.05, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    const t0 = performance.now();
    this.update(now, dt);
    this.draw(now, dt);
    this.measure(now, performance.now() - t0, now - this.lastDraw);
    this.lastDraw = now;
  };

  private update(now: number, dt: number) {
    this.params = approach(this.params, STATE_PARAMS[this.state], dt);
    const t = (now - this.startTime) / 1000;
    const p = this.params;
    // 시선: 커서를 따라가되 대기 중에는 천천히 좌우를 살핀다
    const driftYaw = Math.sin(t * 0.21) * p.drift + Math.sin(t * 0.53) * p.drift * 0.25;
    const driftPitch = Math.sin(t * 0.17 + 1.3) * p.drift * 0.22;
    const waking = now < this.wakeUntil;
    const targetYaw = waking ? 0 : this.gaze.x * 0.42 + driftYaw;
    const targetPitch = waking ? -0.05 : this.gaze.y * 0.22 + driftPitch;
    const k = waking ? 70 : 14;
    const c = waking ? 9 : 7.5;
    this.yawVel += ((targetYaw - this.yaw) * k - this.yawVel * c) * dt;
    this.pitchVel += ((targetPitch - this.pitch) * k - this.pitchVel * c) * dt;
    this.yaw += this.yawVel * dt;
    this.pitch += this.pitchVel * dt;
    if (this.introStart >= 0) {
      const u = Math.min(1, (now - this.introStart) / 1400);
      this.assemble = 1 - Math.pow(1 - u, 3);
      if (u >= 1) this.introStart = -1;
    }
  }

  private draw(now: number, _dt: number) {
    if (this.disposed) return;
    const gl = this.gl;
    const t = this.animated ? (now - this.startTime) / 1000 : 2.0;
    const p = this.params;
    const lvl = this.state === 'speaking' || this.state === 'listening' ? this.level : 0;
    const ripple = p.ripple * (0.25 + lvl * 1.6);
    const mouth = p.mouth * Math.min(1, 0.15 + lvl * 1.3);
    const scanY = 1.25 - ((t * 0.75) % 1) * 2.6;

    gl.bindVertexArray(this.vao);
    // 1) 두상
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, this.sceneW, this.sceneH);
    gl.useProgram(this.headProg);
    const hu = this.headU;
    gl.uniform2f(hu.uRes!, this.sceneW, this.sceneH);
    gl.uniform1f(hu.uTime!, t);
    gl.uniform2f(hu.uRot!, this.yaw, this.pitch);
    gl.uniform1f(hu.uRipple!, ripple);
    gl.uniform1f(hu.uMouth!, mouth);
    gl.uniform1f(hu.uScan!, p.scan);
    gl.uniform1f(hu.uScanY!, scanY);
    gl.uniform1f(hu.uExposure!, p.exposure);
    gl.uniform3f(hu.uFrame!, this.frame[0], this.frame[1], this.frame[2]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 2) ASCII/디더
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.asciiProg);
    const au = this.asciiU;
    const dpr = this.dpr();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
    gl.uniform1i(au.uScene!, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.uniform1i(au.uAtlas!, 1);
    gl.uniform2f(au.uCanvas!, this.canvas.width, this.canvas.height);
    gl.uniform1f(au.uCell!, Math.round(this.profile.cell * dpr));
    gl.uniform1f(au.uDitherPx!, Math.max(1, Math.round(this.profile.ditherPx * dpr)));
    gl.uniform1f(au.uGlyphs!, this.atlasCount);
    gl.uniform1i(au.uMode!, MODE_INDEX[this.mode]);
    gl.uniform1f(au.uTime!, t);
    gl.uniform1f(au.uScramble!, p.scramble);
    gl.uniform1f(au.uAlert!, p.alert);
    gl.uniform1f(au.uMouth!, mouth);
    gl.uniform1f(au.uFlow!, this.animated ? p.flow : 0);
    gl.uniform1f(au.uAssemble!, this.assemble);
    gl.uniform3f(au.uBg!, ...BG);
    gl.uniform3f(au.uInk!, ...INK);
    gl.uniform3f(au.uRed!, ...RED);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** 첫 2초 프레임 시간을 재서 등급을 한 단계 내린다 */
  private measure(now: number, workMs: number, gapMs: number) {
    if (!this.probeDone) {
      this.probeFrames.push(Math.max(workMs, gapMs));
      if (now - this.startTime > 2000 && this.probeFrames.length > 10) {
        const sorted = [...this.probeFrames].sort((a, b) => a - b);
        const median = sorted[Math.floor(sorted.length / 2)]!;
        const next = downgrade(this.profile.tier, median);
        this.probeDone = true;
        if (next !== this.profile.tier) {
          this.profile = PROFILES[next];
          this.resize();
          this.syncLoop();
        }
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
    const rect = this.canvas.getBoundingClientRect();
    const dpr = this.dpr();
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    this.canvas.width = w;
    this.canvas.height = h;
    this.sceneW = Math.max(1, Math.round(rect.width / this.profile.sceneDiv));
    this.sceneH = Math.max(1, Math.round(rect.height / this.profile.sceneDiv));
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.sceneW, this.sceneH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.sceneTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.buildAtlas();
    this.kick();
  }

  private buildAtlas() {
    const atlas = buildGlyphAtlas(this.glyphSet, Math.round(this.profile.cell * this.dpr()));
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas.canvas);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.atlasCount = atlas.count;
  }

  private program(vs: string, fs: string): WebGLProgram {
    const gl = this.gl;
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error('SHADER: ' + gl.getShaderInfoLog(sh));
      return sh;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(prog, 0, 'aPos');
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('LINK: ' + gl.getProgramInfoLog(prog));
    return prog;
  }

  private uniforms(prog: WebGLProgram, names: string[]): Uniforms {
    const out: Uniforms = {};
    for (const n of names) out[n] = this.gl.getUniformLocation(prog, n);
    return out;
  }
}
