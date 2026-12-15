// 1차 패스: 크롬 두상을 SDF 레이마칭으로 저해상도 렌더 타깃에 그린다.
// 출력 RGBA = (밝기, 두상 마스크, 가장자리(프레넬), 입 주변 가중치)
// 외부 3D 모델 없이 수식으로 만든 두상이라 라이선스·다운로드 부담이 없다(docs/DECISIONS.md D-03).
export const FULLSCREEN_VS = `#version 300 es
in vec2 aPos;
void main(){ gl_Position = vec4(aPos, 0.0, 1.0); }`;

export const HEAD_FS = `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform float uTime;
uniform vec2 uRot;      // yaw, pitch (라디안)
uniform float uRipple;  // 듣기 물결
uniform float uMouth;   // 입 벌림 0..1
uniform float uScan;    // 스캔 세기
uniform float uScanY;   // 스캔 위치(두상 좌표 y)
uniform float uExposure;
uniform vec3 uFrame;    // 화면 중심 x, y 오프셋, 배율
out vec4 o;

float sdEllipsoid(vec3 p, vec3 r){ float k0 = length(p/r); float k1 = length(p/(r*r)); return k0*(k0-1.0)/k1; }
float sdCapsule(vec3 p, vec3 a, vec3 b, float r){ vec3 pa=p-a, ba=b-a; float h=clamp(dot(pa,ba)/dot(ba,ba),0.,1.); return length(pa-ba*h)-r; }
float smin(float a, float b, float k){ float h=clamp(0.5+0.5*(b-a)/k,0.,1.); return mix(b,a,h)-k*h*(1.-h); }
float smax(float a, float b, float k){ return -smin(-a,-b,k); }
float sdBox(vec3 p, vec3 b){ vec3 q=abs(p)-b; return length(max(q,0.))+min(max(q.x,max(q.y,q.z)),0.); }

mat3 rotY(float a){ float c=cos(a), s=sin(a); return mat3(c,0.,-s, 0.,1.,0., s,0.,c); }
mat3 rotX(float a){ float c=cos(a), s=sin(a); return mat3(1.,0.,0., 0.,c,s, 0.,-s,c); }

mat3 objRot;

float head(vec3 p){
  vec3 q = p; q.x = abs(q.x);
  float d = sdEllipsoid(p - vec3(0., 0.30, -0.10), vec3(0.74, 0.86, 0.92));          // 두개골
  d = smin(d, sdEllipsoid(p - vec3(0., -0.26, 0.12), vec3(0.57, 0.64, 0.70)), 0.30);  // 얼굴 덩어리
  d = smin(d, sdEllipsoid(p - vec3(0., -0.80, 0.34), vec3(0.23, 0.17, 0.21)), 0.22);  // 턱끝
  d = smin(d, sdEllipsoid(q - vec3(0.36, -0.60, 0.20), vec3(0.20, 0.15, 0.26)), 0.20); // 턱각
  d = smin(d, sdEllipsoid(q - vec3(0.40, -0.06, 0.42), vec3(0.20, 0.14, 0.20)), 0.16); // 광대
  d = smin(d, sdCapsule(q, vec3(0.06, 0.21, 0.70), vec3(0.42, 0.23, 0.58), 0.085), 0.12); // 눈썹뼈
  d = smax(d, -sdEllipsoid(q - vec3(0.27, 0.04, 0.75), vec3(0.17, 0.115, 0.16)), 0.10); // 눈구멍
  d = smin(d, length(q - vec3(0.27, 0.035, 0.60)) - 0.13, 0.03);                       // 눈알
  d = smax(d, -sdEllipsoid(q - vec3(0.27, 0.035, 0.735), vec3(0.05, 0.05, 0.02)), 0.01); // 동공 홈
  d = smin(d, sdCapsule(p, vec3(0., 0.17, 0.77), vec3(0., -0.19, 0.99), 0.062), 0.08);  // 콧대
  d = smin(d, length(p - vec3(0., -0.22, 0.95)) - 0.082, 0.07);                         // 코끝
  d = smin(d, length(q - vec3(0.085, -0.26, 0.86)) - 0.062, 0.05);                      // 콧방울
  float lips = sdEllipsoid(p - vec3(0., -0.44, 0.80), vec3(0.20, 0.055, 0.10));
  lips = smin(lips, sdEllipsoid(p - vec3(0., -0.555 - uMouth*0.05, 0.78), vec3(0.18, 0.06, 0.10)), 0.04);
  d = smin(d, lips, 0.06);
  d = smax(d, -sdBox(p - vec3(0., -0.50 - uMouth*0.025, 0.88), vec3(0.17, 0.006 + uMouth*0.045, 0.12)), 0.02); // 입
  d = smin(d, sdEllipsoid(q - vec3(0.74, 0.0, 0.0), vec3(0.08, 0.24, 0.15)), 0.08);   // 귀
  d = smin(d, sdCapsule(p, vec3(0., -0.70, -0.12), vec3(0., -2.6, -0.14), 0.37), 0.25); // 목
  d += uRipple * 0.022 * sin(16.0*p.y - uTime*8.0) * sin(9.0*p.x + uTime*2.6);
  return d;
}

float map(vec3 pw){ return head(objRot * pw); }

vec3 normalAt(vec3 p){
  vec2 e = vec2(0.0015, 0.);
  return normalize(vec3(map(p+e.xyy)-map(p-e.xyy), map(p+e.yxy)-map(p-e.yxy), map(p+e.yyx)-map(p-e.yyx)));
}

// 크롬 반사용 스튜디오 환경: 위쪽 밝은 하늘, 수평선 어둠, 바닥 반사, 세로 소프트박스 두 줄
float studio(vec3 r){
  float e = smoothstep(0.05, 0.75, r.y) * 0.85;
  e += smoothstep(-0.15, -0.65, r.y) * 0.30;
  e += smoothstep(0.10, 0.0, abs(r.x - 0.55)) * smoothstep(-0.3, 0.1, r.y) * 1.1;
  e += smoothstep(0.07, 0.0, abs(r.x + 0.72)) * smoothstep(-0.1, 0.2, r.y) * 0.75;
  e += smoothstep(0.04, 0.0, abs(r.y - 0.18)) * 0.35;
  return e;
}

void main(){
  objRot = rotX(-uRot.y) * rotY(-uRot.x);
  vec2 uv = (gl_FragCoord.xy - 0.5*uRes) / uRes.y;
  uv = (uv - uFrame.xy) / uFrame.z;
  vec3 ro = vec3(0., -0.22, 5.2);
  vec3 rd = normalize(vec3(uv, -2.15));
  // 경계 구로 빈 공간을 빨리 건너뛴다
  vec3 c = vec3(0., -0.55, 0.);
  vec3 oc = ro - c;
  float b = dot(oc, rd);
  float cc = dot(oc, oc) - 2.9*2.9;
  float disc = b*b - cc;
  if (disc < 0.) { o = vec4(0.); return; }
  float t = max(-b - sqrt(disc), 0.);
  float tMax = -b + sqrt(disc);
  bool hit = false;
  for (int i = 0; i < 80; i++) {
    vec3 p = ro + rd*t;
    float d = map(p);
    if (d < 0.0015) { hit = true; break; }
    t += d * 0.9;
    if (t > tMax) break;
  }
  if (!hit) { o = vec4(0.); return; }
  vec3 p = ro + rd*t;
  vec3 n = normalAt(p);
  vec3 po = objRot * p;
  vec3 r = reflect(rd, n);
  float ao = clamp(map(p + n*0.06)/0.06, 0., 1.) * 0.5 + clamp(map(p + n*0.16)/0.16, 0., 1.) * 0.5;
  float spec = pow(max(dot(r, normalize(vec3(0.45, 0.65, 0.6))), 0.), 28.);
  float fres = pow(1. - max(dot(n, -rd), 0.), 2.5);
  float lum = (studio(r) * 0.78 + spec * 1.1 + 0.05) * mix(0.35, 1.0, ao);
  lum = clamp(lum * uExposure, 0., 1.);
  lum = smoothstep(0.06, 0.92, lum); // 크롬 대비: 밝은 띠와 어두운 띠를 더 갈라 놓는다
  // 목 아래쪽은 서서히 사라지게 한다(흉상 느낌)
  float fade = smoothstep(-2.25, -1.35, po.y);
  lum *= fade;
  // 작업 중: 정수리에서 내려오는 스캔 띠
  float band = exp(-pow((po.y - uScanY) * 11., 2.)) * uScan;
  lum = max(lum, band * 0.95 * fade);
  float mouthW = exp(-length((po - vec3(0., -0.5, 0.85)) * vec3(2.2, 3.2, 2.)) * 2.2);
  o = vec4(lum, fade > 0.02 ? 1. : 0., fres, mouthW);
}`;
