// 마지막 합성: 톤 매핑 → 픽셀 조립(첫 진입·회전·상태 변화·대기 조각) → (생각 상태) 아래에서 위로 지나가는 ASCII 분해 띠 → 하이라이트 블룸 → 흑백 그레인·비네트 → QR 변신 → 경보 반전.
// ASCII 분해는 예전 글자 패스(glyphAtlas)를 이 상태와 전환 효과에만 재사용한다.
export const FULLSCREEN_VS = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

export const BRIGHT_FS = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tSrc;
void main() {
  vec4 c = texture2D(tSrc, vUv);
  float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
  gl_FragColor = vec4(c.rgb * smoothstep(0.9, 1.6, l), 1.0);
}
`;

export const BLUR_FS = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tSrc;
uniform vec2 uDir;
void main() {
  vec3 s = texture2D(tSrc, vUv).rgb * 0.227;
  s += (texture2D(tSrc, vUv + uDir * 1.385).rgb + texture2D(tSrc, vUv - uDir * 1.385).rgb) * 0.316;
  s += (texture2D(tSrc, vUv + uDir * 3.231).rgb + texture2D(tSrc, vUv - uDir * 3.231).rgb) * 0.070;
  gl_FragColor = vec4(s, 1.0);
}
`;

export const COMPOSITE_FS = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tScene;
uniform sampler2D tBloom;
uniform sampler2D tAtlas;
uniform vec2 uRes;
uniform float uCell, uGlyphs, uTime, uDissolve, uBandY, uBloom, uGrain, uInvert, uExposure, uDitherPx;
uniform float uBuild, uIdleBuild, uPixelBase;
uniform int uMode;
// QR 변신: tQr(R = 검은 모듈, G = 조립 지연), uQrRect = (왼쪽, 아래, 한 변) 기기 픽셀, uQrModules = 여백 포함 한 변 모듈 수
uniform sampler2D tQr;
uniform float uQrMix, uQrModules, uQrPlain, uQrWindow, uQrParticles, uQrInk;
uniform vec4 uQrRect;

vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
vec3 toSrgb(vec3 c) { return pow(c, vec3(1.0 / 2.2)); }
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float bayer8(vec2 p) {
  ivec2 q = ivec2(mod(p, 8.0));
  int m[64] = int[64](0,32,8,40,2,34,10,42,48,16,56,24,50,18,58,26,12,44,4,36,14,46,6,38,60,28,52,20,62,30,54,22,
                      3,35,11,43,1,33,9,41,51,19,59,27,49,17,57,25,15,47,7,39,13,45,5,37,63,31,55,23,61,29,53,21);
  return (float(m[q.y * 8 + q.x]) + 0.5) / 64.0;
}

float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}

vec4 shade(vec2 uv) {
  vec4 s = texture2D(tScene, uv);
  vec3 c = toSrgb(aces(s.rgb * uExposure));
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return vec4(vec3(l), s.a);   // 유채색 0: 최종 출력은 회색조만
}

void main() {
  vec2 frag = vUv * uRes;
  vec4 base = shade(vUv);
  vec3 col = base.rgb;
  float alpha = base.a;

  // 생각: 아래에서 위로 지나가는 띠 안에서 표면이 글자(또는 디더)로 분해된다
  if (uDissolve > 0.001) {
    float band = 1.0 - smoothstep(0.0, 0.11, abs(vUv.y - uBandY));
    float amt = band * uDissolve;
    if (amt > 0.001) {
      vec2 cell = floor(frag / uCell);
      vec2 center = (cell + 0.5) * uCell / uRes;
      vec4 cs = shade(center);
      float jitter = hash(cell + floor(uTime * 12.0));
      float lum = clamp(cs.r + (jitter - 0.5) * 0.25 * amt, 0.0, 1.0);
      float glyph;
      if (uMode == 1) {
        glyph = step(bayer8(floor(frag / uDitherPx)), lum);
      } else {
        float idx = floor(lum * (uGlyphs - 1.0) + 0.5);
        vec2 inCell = fract(frag / uCell);
        vec2 auv = vec2((idx + inCell.x) / uGlyphs, 1.0 - inCell.y);
        glyph = texture2D(tAtlas, auv).r;  // 아틀라스: 검은 바탕에 흰 글자, flipY=false
      }
      float a = cs.a * step(0.02, lum);
      vec3 g = vec3(glyph) * a;
      col = mix(col, g, smoothstep(0.15, 0.6, amt));
      alpha = mix(alpha, max(a * glyph, 0.0), smoothstep(0.15, 0.6, amt));
    }
  }

  // 픽셀 조립: 두상이 화면 위에서 계속 "만들어지는" 느낌.
  // 칸마다 문턱값이 있고, 조립량(build)이 문턱을 넘은 칸은 아직 다 그려지지 않은 픽셀 타일(4단계 명암, 1px 틈)로,
  // 문턱 바로 근처 칸은 막 놓이는 중인 빈 사각형·글자로 보인다. 대기 중에는 작은 조각들이 천천히 옮겨 다니며 다시 그려진다.
  if (uBuild + uIdleBuild + uPixelBase > 0.001) {
    float lvlScale = exp2(floor(clamp(uBuild, 0.0, 0.999) * 3.0));     // 조립 초반은 큰 블록(×8) → 작은 블록(×1)
    float P = uCell * lvlScale;
    vec2 cell = floor(frag / P);
    vec2 center = (cell + 0.5) * P / uRes;
    vec4 cs = shade(center);
    float onHead = step(0.04, cs.a);
    float r = hash(cell * 1.37 + 3.1);
    // 대기 중 조각: 천천히 흐르는 노이즈 섬
    float isl = smoothstep(0.62, 0.78, vnoise(cell * 0.11 + vec2(uTime * 0.05, -uTime * 0.035)));
    float amt = clamp(uBuild + uIdleBuild * isl, 0.0, 1.0);
    if (uPixelBase > 0.0) amt = clamp(max(amt, uPixelBase + 0.3 * isl), 0.0, 1.0);  // 픽셀 모양(로그인): 늘 절반 넘게 타일
    float built = step(r, amt);                                   // 아직 픽셀 상태인 칸
    float edge = 1.0 - smoothstep(0.0, 0.09, abs(r - amt));        // 막 놓이는 칸
    vec2 inCell = fract(frag / P);
    float gap = step(1.0 / P, inCell.x) * step(1.0 / P, inCell.y); // 1px 틈
    float q = floor(clamp(cs.r, 0.0, 1.0) * 4.0 + 0.5) / 4.0;       // 4단계 명암
    vec3 tile = vec3(q) * gap;
    float tileA = onHead * gap;
    // 막 놓이는 칸: 테두리만 있는 사각형(깜빡이며 채워짐) 또는 글자
    float blink = step(0.5, hash(cell + floor(uTime * 14.0)));
    float border = 1.0 - step(1.5 / P, inCell.x) * step(1.5 / P, inCell.y) * step(inCell.x, 1.0 - 1.5 / P) * step(inCell.y, 1.0 - 1.5 / P);
    float idx = floor(hash(cell + floor(uTime * 9.0)) * (uGlyphs - 1.0) + 0.5);
    float glyph = texture2D(tAtlas, vec2((idx + inCell.x) / uGlyphs, 1.0 - inCell.y)).r;
    float placing = mix(border, glyph, step(0.6, r)) * mix(0.55, 1.0, blink);
    float sel = built * onHead;
    col = mix(col, tile, sel);
    alpha = mix(alpha, tileA, sel);
    float ph = edge * onHead * (1.0 - built * 0.3);
    col = max(col, vec3(placing) * ph);
    alpha = max(alpha, placing * ph);
  }

  // 하이라이트 블룸(높음 등급만)
  vec3 bloom = uBloom > 0.0 ? texture2D(tBloom, vUv).rgb * uBloom : vec3(0.0);
  float bl = dot(bloom, vec3(0.3333));
  col += vec3(bl);
  alpha = max(alpha, clamp(bl, 0.0, 1.0));

  // 비네트(가장자리로 갈수록 반사를 살짝 낮춤)와 흑백 그레인(빛이 있는 곳에만, 배경은 그대로 검정)
  float vig = 1.0 - 0.22 * smoothstep(0.45, 1.05, length((vUv - 0.5) * vec2(uRes.x / uRes.y, 1.0)));
  col *= vig;
  col += (hash(frag + fract(uTime) * 91.0) - 0.5) * uGrain * alpha;

  // QR 변신(그레인·블룸·비네트 뒤에 둔다: 완성된 QR 은 순수 흑백이어야 카메라가 읽는다)
  // 랭 화면처럼 검은 바탕에 밝은 모듈(반전 QR). 세 가지 방식:
  // - 입자(uQrParticles, 기본): 두상은 글자 입자가 떠나는 동안 사라지고(입자는 qrParticles.ts 가 덧그림), 마지막에 또렷한 QR 로 넘겨받는다.
  // - 칸(낮은 품질 대체): 정사각형 안은 칸마다 지연 뒤 두상 → 픽셀 타일·글자 → 모듈, 밖은 칸 단위로 흩어져 사라진다.
  // - 페이드(uQrPlain, 움직임 줄이기·낮은 등급): 연출 없이 섞기만.
  float qrIn = 0.0;
  if (uQrMix > 0.001) {
    vec2 q = (frag - uQrRect.xy) / uQrRect.z;
    if (q.x >= 0.0 && q.y >= 0.0 && q.x < 1.0 && q.y < 1.0) {
      qrIn = 1.0;
      vec2 m = floor(q * uQrModules);
      vec4 tq = texture2D(tQr, (vec2(m.x, uQrModules - 1.0 - m.y) + 0.5) / uQrModules);
      // 검은 바탕(0) · 밝은 점 모듈. 위치 표시 사각형(지연 < 0.12)은 꽉 찬 칸으로 이어 붙이고,
      // 나머지 칸은 둥근 점(90%) + 칸마다 조금씩 다른 밝기로 글자 화면처럼 보이게. 모듈이 8px 미만이면 꽉 찬 칸(인식 우선)
      float qModPx = uQrRect.z / uQrModules;
      float finder = step(tq.g, 0.12);
      float cov = 1.0;
      if (finder < 0.5 && qModPx >= 8.0) {
        vec2 dq = abs(fract(q * uQrModules) - 0.5) - (0.45 - 0.16);
        float dist = length(max(dq, 0.0)) - 0.16;
        cov = 1.0 - smoothstep(-0.5 / qModPx, 0.5 / qModPx, dist);
      }
      float shade = mix(0.92 + 0.08 * hash(m * 3.17 + 5.0), 1.0, finder);
      float target = step(0.5, tq.r) * uQrInk * cov * shade;
      float k = uQrPlain > 0.5 ? uQrMix : smoothstep(tq.g, tq.g + uQrWindow, uQrMix);
      if (uQrParticles > 0.5) k = smoothstep(0.86, 0.98, uQrMix);   // 입자가 다 도착한 뒤 또렷한 QR 로
      if (uQrMix >= 0.98) k = 1.0;                                 // 거의 다 됐으면 꽉 찬 흑백으로 고정
      if (uQrParticles > 0.5) {
        float hf = 1.0 - smoothstep(0.02, 0.22, uQrMix);           // 입자가 떠나는 동안 두상은 사라진다
        col *= hf;
        alpha *= hf;
      }
      float v = mix(col.r, target, k);                             // 프리멀티플라이드 값끼리 보간
      float a = mix(alpha, 1.0, k);
      if (uQrPlain < 0.5 && uQrParticles < 0.5 && k > 0.0 && k < 1.0) {
        // 부서졌다 다시 모이는 중: 4단계 명암 타일(1px 틈) + 막 놓이는 칸은 빈 사각형·글자
        float modPx = uQrRect.z / uQrModules;
        vec2 inCell = fract(q * uQrModules);
        float gap = step(1.0 / modPx, inCell.x) * step(1.0 / modPx, inCell.y);
        float qv = floor(v * 4.0 + 0.5) / 4.0;
        float r = hash(m * 1.37 + 7.0);
        float blink = step(0.5, hash(m + floor(uTime * 14.0)));
        float b = 1.5 / modPx;
        float border = 1.0 - step(b, inCell.x) * step(b, inCell.y) * step(inCell.x, 1.0 - b) * step(inCell.y, 1.0 - b);
        float idx = floor(hash(m + floor(uTime * 9.0)) * (uGlyphs - 1.0) + 0.5);
        float glyph = texture2D(tAtlas, vec2((idx + inCell.x) / uGlyphs, 1.0 - inCell.y)).r;
        float placing = mix(border, glyph, step(0.55, r)) * mix(0.55, 1.0, blink);
        float ph = 1.0 - smoothstep(0.0, 0.32, abs(k - 0.5));
        v = mix(qv * gap, placing, ph * 0.85);
        a = max(a * gap, placing * ph);
      }
      alpha = a;
      col = vec3(min(v, a));
    } else {
      vec2 oc = floor(frag / uCell);
      float r = hash(oc * 1.37 + 11.0);
      float ko = uQrPlain > 0.5 ? uQrMix : uQrParticles > 0.5 ? smoothstep(0.02, 0.22, uQrMix) : smoothstep(r * 0.45, r * 0.45 + 0.3, uQrMix);
      float ph = (1.0 - max(uQrPlain, uQrParticles)) * (1.0 - smoothstep(0.0, 0.3, abs(ko - 0.5)));
      vec2 inCell = fract(frag / uCell);
      float idx = floor(hash(oc + floor(uTime * 9.0)) * (uGlyphs - 1.0) + 0.5);
      float glyph = texture2D(tAtlas, vec2((idx + inCell.x) / uGlyphs, 1.0 - inCell.y)).r * alpha;
      col = max(col * (1.0 - ko), vec3(glyph * ph * 0.8));
      alpha = max(alpha * (1.0 - ko), glyph * ph * 0.8);
    }
  }

  // 프리멀티플라이드 알파로 내보낸다(투명 배경 위)
  vec4 outc = vec4(col, alpha);  // 장면 색은 이미 프리멀티플라이드(MSAA 가장자리 포함)
  // 경보: 0.2초 반전(QR 영역은 반전하지 않는다)
  gl_FragColor = mix(outc, vec4(1.0 - outc.rgb, 1.0), uInvert * (1.0 - qrIn));
}
`;
