// QR 입자 렌더러(방식 B): 두상 표면 점마다 글자 하나(인스턴싱 사각형). 진행도에 따라 표면 → 호를 그리며 → QR 칸으로 날아가
// 도착하면 글자가 꽉 찬 밝은 블록이 된다. 크롬 두상·합성 패스와 따로 그린다(합성 뒤 같은 카메라로 덧그림).
// 출발점은 두상 모델 좌표 + 매 프레임 두상 행렬(uHead)이라, 정면으로 도는 동안에도 표면에 붙어 있다가 떠난다.
import {
  CustomBlending,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Matrix4,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Vector2,
  type Texture,
} from 'three';
import { PARTICLE_WINDOW } from './qrParticlePlan';

const VS = /* glsl */ `
uniform mat4 uHead;
uniform float uMix, uWin, uStartPx, uEndPx, uArc, uTime;
uniform vec2 uRes;
attribute vec3 aStart;
attribute vec3 aEnd;
attribute vec4 aInfo; // x = 지연, y = 씨앗, z = 종류(0 칸·1 위치 표시·2 남는 입자), w = 밝기
varying vec2 vUv;
varying float vSolid, vAlpha, vSeed, vFly, vLum, vFinder;
void main() {
  float t = clamp((uMix - aInfo.x) / uWin, 0.0, 1.0);
  float p = t * t * (3.0 - 2.0 * t);
  vec3 s = (uHead * vec4(aStart, 1.0)).xyz;
  vec3 m = mix(s, aEnd, p);
  // 호: 카메라 쪽으로 부풀었다가 칸에 내려앉는다(입자마다 높이·옆 흔들림이 다르다)
  float arc = sin(3.14159265 * p);
  float sd = aInfo.y;
  m.z += arc * (0.4 + sd) * uArc;
  m.x += arc * (sd - 0.5) * uArc * 0.9;
  m.y += arc * (fract(sd * 7.31) - 0.5) * uArc * 0.9;
  vec4 clip = projectionMatrix * viewMatrix * vec4(m, 1.0);
  float px = mix(uStartPx, uEndPx, smoothstep(0.5, 1.0, p));
  clip.xy += position.xy * px / uRes * 2.0 * clip.w;
  gl_Position = clip;
  vUv = position.xy + 0.5;
  vSolid = smoothstep(0.78, 1.0, p);
  vFinder = step(0.5, aInfo.z) * step(aInfo.z, 1.5);
  float extra = step(1.5, aInfo.z);
  // 나타남(0~0.08) · 또렷한 QR 로 넘겨줌(0.9~0.98) · 남는 입자는 날아가다 사라진다
  vAlpha = smoothstep(0.0, 0.08, uMix) * (1.0 - smoothstep(0.9, 0.98, uMix)) * (1.0 - extra * smoothstep(0.3, 0.8, p));
  vSeed = sd;
  vFly = step(0.001, p) * step(p, 0.999);
  vLum = mix(aInfo.w, 1.0, smoothstep(0.2, 1.0, p));
}
`;

const FS = /* glsl */ `
uniform sampler2D tAtlas;
uniform float uGlyphs, uTime, uInk, uEndPx;
varying vec2 vUv;
varying float vSolid, vAlpha, vSeed, vFly, vLum, vFinder;
void main() {
  // 밝은 쪽 글자만 쓰고(아틀라스는 잉크 순), 나는 동안에는 글자가 바뀌며 반짝인다
  float r = fract(vSeed * 13.7 + floor(uTime * 12.0) * 0.618 * vFly);
  float idx = floor((0.35 + 0.65 * r) * (uGlyphs - 1.0) + 0.5);
  float g = texture2D(tAtlas, vec2((idx + vUv.x) / uGlyphs, 1.0 - vUv.y)).r;
  // 도착하면 합성 패스의 QR 과 같은 모양: 위치 표시 사각형은 꽉 찬 칸, 나머지는 둥근 점(90%, 8px 이상일 때)
  float shape = 1.0;
  if (vFinder < 0.5 && uEndPx >= 8.0) {
    vec2 dq = abs(vUv - 0.5) - 0.29;
    shape = 1.0 - smoothstep(-0.5 / uEndPx, 0.5 / uEndPx, length(max(dq, 0.0)) - 0.16);
  }
  float cov = mix(g, shape, vSolid) * vAlpha;
  float v = uInk * vLum;
  gl_FragColor = vec4(vec3(v * cov), cov); // 프리멀티플라이드
}
`;

export interface ParticleBuild {
  count: number;
  /** 두상 모델 좌표 xyz */
  starts: Float32Array;
  /** 도착(월드) xyz: QR 칸 가운데, 두상 회전 중심 깊이의 평면 */
  ends: Float32Array;
  delay: Float32Array;
  kind: Uint8Array;
  seed: Float32Array;
  /** 출발할 때 밝기(표면이 카메라를 볼수록 밝다) */
  lum: Float32Array;
}

export class QrParticles {
  readonly scene = new Scene();
  private geometry: InstancedBufferGeometry | null = null;
  private mesh: Mesh | null = null;
  private readonly material: ShaderMaterial;
  /** 지금 입자가 어떤 QR·배치로 만들어졌는지(바뀌면 다시 만든다) */
  key = '';

  constructor(ink: number) {
    this.material = new ShaderMaterial({
      vertexShader: VS,
      fragmentShader: FS,
      uniforms: {
        uHead: { value: new Matrix4() },
        uMix: { value: 0 },
        uWin: { value: PARTICLE_WINDOW },
        uStartPx: { value: 8 },
        uEndPx: { value: 8 },
        uArc: { value: 1 },
        uTime: { value: 0 },
        uRes: { value: new Vector2(1, 1) },
        tAtlas: { value: null },
        uGlyphs: { value: 1 },
        uInk: { value: ink },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
    });
  }

  build(key: string, b: ParticleBuild) {
    this.disposeGeometry();
    const quad = new PlaneGeometry(1, 1);
    const g = new InstancedBufferGeometry();
    g.index = quad.index;
    g.setAttribute('position', quad.getAttribute('position'));
    g.setAttribute('aStart', new InstancedBufferAttribute(b.starts, 3));
    g.setAttribute('aEnd', new InstancedBufferAttribute(b.ends, 3));
    const info = new Float32Array(b.count * 4);
    for (let i = 0; i < b.count; i++) {
      info[i * 4] = b.delay[i]!;
      info[i * 4 + 1] = b.seed[i]!;
      info[i * 4 + 2] = b.kind[i]!;
      info[i * 4 + 3] = b.lum[i]!;
    }
    g.setAttribute('aInfo', new InstancedBufferAttribute(info, 4));
    g.instanceCount = b.count;
    const mesh = new Mesh(g, this.material);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    this.geometry = g;
    this.mesh = mesh;
    this.key = key;
  }

  get ready() {
    return this.mesh !== null;
  }

  update(u: {
    head: Matrix4;
    mix: number;
    startPx: number;
    endPx: number;
    arc: number;
    time: number;
    resW: number;
    resH: number;
    atlas: Texture | null;
    glyphs: number;
  }) {
    const m = this.material.uniforms;
    (m.uHead!.value as Matrix4).copy(u.head);
    m.uMix!.value = u.mix;
    m.uStartPx!.value = u.startPx;
    m.uEndPx!.value = u.endPx;
    m.uArc!.value = u.arc;
    m.uTime!.value = u.time;
    (m.uRes!.value as Vector2).set(u.resW, u.resH);
    m.tAtlas!.value = u.atlas;
    m.uGlyphs!.value = u.glyphs;
  }

  private disposeGeometry() {
    if (this.mesh) this.scene.remove(this.mesh);
    this.geometry?.dispose();
    this.geometry = null;
    this.mesh = null;
    this.key = '';
  }

  dispose() {
    this.disposeGeometry();
    this.material.dispose();
  }
}
