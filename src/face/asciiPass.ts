// 2차 패스: 셀 단위 밝기를 글자 아틀라스 인덱스로 바꾸거나(ASCII), Bayer 8×8로 디더링한다.
// 두상 바깥은 투명하게 내보내 뒤쪽 큰 타이포가 두상 뒤로 지나가 보이게 한다.
export const ASCII_FS = `#version 300 es
precision highp float;
uniform sampler2D uScene;
uniform sampler2D uAtlas;
uniform vec2 uCanvas;     // 장치 픽셀
uniform float uCell;      // 장치 픽셀
uniform float uDitherPx;  // 장치 픽셀
uniform float uGlyphs;
uniform int uMode;        // 0 ASCII, 1 디더, 2 혼합
uniform float uTime;
uniform float uScramble;
uniform float uAlert;
uniform float uMouth;
uniform float uFlow;
uniform float uAssemble;  // 첫 진입: 0 흩어짐 → 1 모임
uniform vec3 uBg;
uniform vec3 uInk;
uniform vec3 uRed;
out vec4 o;

float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float bayer2(vec2 a){ a = floor(a); return fract(a.x/2. + a.y*a.y*.75); }
float bayer4(vec2 a){ return bayer2(.5*a)*.25 + bayer2(a); }
float bayer8(vec2 a){ return bayer4(.5*a)*.25 + bayer2(a); }

vec4 sceneAt(vec2 px){
  vec2 uv = px / uCanvas;
  uv.y = 1. - uv.y;
  return texture(uScene, uv);
}

void main(){
  vec2 fc = vec2(gl_FragCoord.x, uCanvas.y - gl_FragCoord.y);
  vec2 cell = floor(fc / uCell);
  vec2 local = fract(fc / uCell);

  // 경고: 일부 줄이 옆으로 밀리며 깨진다
  float tick = floor(uTime * 9.);
  float row = floor(fc.y / (uCell * 2.));
  float glitch = step(0.88, hash(vec2(row, tick))) * uAlert;
  vec2 shift = vec2((hash(vec2(row, tick + 3.)) - 0.5) * uCanvas.x * 0.05 * glitch, 0.);

  // 첫 진입: 셀이 흩어진 위치에서 제자리로 모인다
  float a = 1. - uAssemble;
  vec2 scatter = (vec2(hash(cell), hash(cell + 17.31)) - 0.5) * uCanvas * 1.2 * a * a;

  vec4 s = sceneAt((cell + 0.5) * uCell + scatter + shift);
  float lum = s.r;
  lum += uMouth * s.a * 0.55 * s.g;

  // ---- ASCII ----
  float idx = floor(clamp(lum, 0., 0.999) * uGlyphs);
  float flow = hash(vec2(cell.x, floor(cell.y * 0.35 - uTime * uFlow)));
  if (flow > 0.9 && idx > 0.) idx = min(idx + 2., uGlyphs - 1.);
  float tk = floor(uTime * 18.);
  if (s.g > 0.5 && hash(cell + tk * 0.731) < uScramble) idx = floor(hash(cell * 1.37 + tk) * uGlyphs);
  float asciiInk = texture(uAtlas, vec2((idx + local.x) / uGlyphs, local.y)).r;
  float asciiMask = s.g;

  // ---- 디더 ----
  vec2 dp = floor(fc / uDitherPx);
  vec4 sd = sceneAt((dp + 0.5) * uDitherPx + scatter + shift);
  float dl = sd.r + uMouth * sd.a * 0.55 * sd.g;
  float ditherInk = step(bayer8(dp), dl * 1.04 - 0.02);
  float ditherMask = sd.g;

  float ink; float mask;
  if (uMode == 0) { ink = asciiInk; mask = asciiMask; }
  else if (uMode == 1) { ink = ditherInk; mask = ditherMask; }
  else {
    // 혼합: 가장자리(프레넬 높음)와 어두운 면은 글자, 안쪽 밝은 면은 디더
    float edge = smoothstep(0.32, 0.5, s.b) + step(lum, 0.12);
    bool useAscii = edge > 0.5;
    ink = useAscii ? asciiInk : ditherInk;
    mask = useAscii ? asciiMask : ditherMask;
  }

  if (mask < 0.5) { o = vec4(0.); return; }

  // 경고: 큰 블록 단위로 빨간 디더가 번진다
  vec2 block = floor(fc / (uCell * 7.));
  float redZone = step(1. - 0.3 * uAlert, hash(block + floor(uTime * 2.5)));
  vec3 ink3 = mix(uInk, uRed, redZone);
  float inkV = mix(ink, ditherInk, redZone);
  vec3 col = mix(uBg, ink3, inkV);
  o = vec4(col, 1.);
}`;
