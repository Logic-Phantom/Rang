// 흑백 액체 크롬 재질. MeshStandardMaterial(금속 1, 거칠기 0.06)에 onBeforeCompile 로
// 등고선 흐름 무늬·림 라이트·작업 스캔 선·경보 균열을 얹는다. 무늬는 뒤통수·옆머리에만 진하고 얼굴 정면은 반사만 남긴다.
import { Color, MeshStandardMaterial, Vector3, type IUniform } from 'three';

export interface ChromeUniforms {
  uTime: IUniform<number>;
  uFlow: IUniform<number>;
  uDensity: IUniform<number>;
  uRim: IUniform<number>;
  uScan: IUniform<number>;
  uScanY: IUniform<number>;
  uMouth: IUniform<number>;
  uMouthPos: IUniform<Vector3>;
  uAlert: IUniform<number>;
  uForward: IUniform<Vector3>;
  uReveal: IUniform<number>;
  /** 다시 그리기 띠 진행(0..1, 음수면 꺼짐) */
  uSweep: IUniform<number>;
  /** 두상 정수리·턱 높이(플로터 펜 위치 계산) */
  uTopY: IUniform<number>;
  uBottomY: IUniform<number>;
}

const NOISE = /* glsl */ `
varying vec3 vObjPos;
varying vec3 vObjNormal;
uniform float uTime, uFlow, uDensity, uRim, uScan, uScanY, uMouth, uAlert, uReveal, uSweep, uTopY, uBottomY;
uniform vec3 uMouthPos, uForward;

float rHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float rNoise(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(rHash(i), rHash(i + vec3(1,0,0)), f.x), mix(rHash(i + vec3(0,1,0)), rHash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(rHash(i + vec3(0,0,1)), rHash(i + vec3(1,0,1)), f.x), mix(rHash(i + vec3(0,1,1)), rHash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float rFbm(vec3 p) { float a = 0.5, s = 0.0; for (int i = 0; i < OCTAVES; i++) { s += a * rNoise(p); p = p * 2.03 + 11.7; a *= 0.5; } return s; }
// 등치선: 화면 픽셀 기준 두께(약 0.8px)로 안티앨리어싱한다
float rIso(float v, float width) { float w = fwidth(v); float d = abs(fract(v - 0.5) - 0.5); return 1.0 - smoothstep(w * (width - 0.5), w * (width + 0.5), d); }
`;

const FRAGMENT = /* glsl */ `
  {
    vec3 nObj = normalize(vObjNormal);
    vec3 vDir = normalize(vViewPosition);
    float facing = clamp(dot(normalize(normal), vDir), 0.0, 1.0);

    // 1) 등고선: 도메인 워핑 노이즈의 등치선. 한 바퀴 20초 이상으로 아주 느리게 흐른다
    float t = uTime * 0.045 * uFlow;
    vec3 p = vObjPos * 0.55;
    vec3 q = p + 0.85 * vec3(rFbm(p + vec3(0.0, t, 1.7)), rFbm(p + vec3(5.2, 1.3, t)), rFbm(p + vec3(t, 2.8, 9.1)));
    float field = rFbm(q * 1.15 + vec3(0.0, 0.0, t * 0.6));
    // 말하기: 입 주변 간격이 음량에 맞춰 바뀐다
    float nearMouth = exp(-dot(vObjPos - uMouthPos, vObjPos - uMouthPos) * 0.55);
    float dens = 24.0 * uDensity * (1.0 + uMouth * nearMouth * 0.9);
    float iso = rIso(field * dens, 0.75);
    float lines = iso;
    // 잉크 흐름: 선 위로 밝기가 천천히 지나가 계속 그려지는 느낌을 준다
    float ink = fract(rNoise(vObjPos * 1.3 + 2.0) * 3.0 - uTime * 0.11 * uFlow);
    lines *= 0.5 + 0.5 * smoothstep(0.0, 0.35, ink) * (1.0 - smoothstep(0.75, 1.0, ink));
    // 가중치: 얼굴이 향하는 방향과 노멀의 내적 — 뒤통수·옆머리만 진하게, 정면(눈·코·입)은 반사만
    float back = smoothstep(0.55, -0.15, dot(nObj, normalize(uForward)));
    float weight = clamp(back + uMouth * nearMouth * 0.75, 0.0, 1.0);
    vec3 col = gl_FragColor.rgb;
    col = mix(col, col * 0.18, weight * 0.8);          // 무늬 영역은 반사를 낮춰 선이 떠 보이게
    col += vec3(1.6) * lines * weight;

    // 2) 경보: 검은 균열 등고선
    if (uAlert > 0.002) {
      float crackField = rFbm(vObjPos * 1.6 + 3.1);
      float cracks = rIso(crackField * 6.0, 1.3) * smoothstep(0.35, 0.6, rNoise(vObjPos * 0.9 + 7.0));
      col = mix(col, vec3(0.0), cracks * uAlert);
    }

    // 3) 작업: 얇은 수평 스캔 선(정수리→턱)
    float scanLine = 1.0 - smoothstep(0.0, fwidth(vObjPos.y) * 1.4, abs(vObjPos.y - uScanY));
    col += vec3(1.0) * scanLine * uScan * 0.95;

    // 4) 다시 그리기: 사선 띠가 지나가며 얼굴까지 등고선을 새로 긋는다(상태가 바뀔 때·대기 중 가끔)
    if (uSweep >= 0.0) {
      float sN = clamp((uTopY - vObjPos.y + 0.35 * vObjPos.x + 0.25 * vObjPos.z + 1.6) / (uTopY - uBottomY + 3.2), 0.0, 1.0);
      float behind = smoothstep(uSweep - 0.28, uSweep, sN) * step(sN, uSweep);
      float front = 1.0 - smoothstep(0.0, 0.006, abs(sN - uSweep));
      col = mix(col, col * 0.45, behind * 0.6);
      col += vec3(1.0) * iso * behind;
      col += vec3(1.0) * front;
    }

    // 5) 프레넬 림 라이트: 검은 배경에서 실루엣을 떼어 낸다
    float fres = pow(1.0 - facing, 3.0);
    col += vec3(1.0) * fres * uRim * 0.85;

    // 6) 첫 진입(1.8초): 플로터 펜이 정수리→턱으로 내려가며 등고선을 먼저 긋고(0~0.55), 크롬 반사가 차오른다(0.5~1)
    float drawU = smoothstep(0.0, 0.55, uReveal) * 1.04;
    float yN = (uTopY - vObjPos.y) / max(0.001, uTopY - uBottomY);
    float drawn = step(yN, drawU);
    float pen = (1.0 - smoothstep(0.0, 0.01, abs(yN - drawU))) * step(uReveal, 0.56);
    vec3 plot = vec3(1.0) * (iso * 0.85 + fres * 0.6) * drawn + vec3(pen);
    float reflect = smoothstep(0.5, 1.0, uReveal);
    gl_FragColor.rgb = mix(plot, col, reflect);
  }
`;

/** octaves: 노이즈 단계 수(높음 3, 중간·낮음 2) */
export function createChromeMaterial(octaves = 3) {
  const uniforms: ChromeUniforms = {
    uTime: { value: 0 },
    uFlow: { value: 1 },
    uDensity: { value: 1 },
    uRim: { value: 0.55 },
    uScan: { value: 0 },
    uScanY: { value: 0 },
    uMouth: { value: 0 },
    uMouthPos: { value: new Vector3(0, -1.9, 2.2) },
    uAlert: { value: 0 },
    uForward: { value: new Vector3(0, 0, 1) },
    uReveal: { value: 1 },
    uSweep: { value: -1 },
    uTopY: { value: 2.3 },
    uBottomY: { value: -5.6 },
  };
  const material = new MeshStandardMaterial({ color: new Color(0.86, 0.86, 0.86), metalness: 1, roughness: 0.06, envMapIntensity: 1 });
  material.defines = { OCTAVES: octaves };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vObjPos;\nvarying vec3 vObjNormal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvObjPos = position;\nvObjNormal = objectNormal;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${NOISE}`)
      .replace('#include <dithering_fragment>', `#include <dithering_fragment>\n${FRAGMENT}`);
  };
  material.customProgramCacheKey = () => `rang-chrome-v3-${material.defines?.OCTAVES ?? octaves}`;
  return { material, uniforms };
}
