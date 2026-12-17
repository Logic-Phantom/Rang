// QR 입자 변신(방식 B)의 순수 계산부(three·DOM 없음 → 단위 시험 가능).
// 두상 표면에서 점을 넓이 비례로 뽑아 두고, QR 을 띄울 때 보이는 쪽 점 수천 개를 골라 QR 칸(밝게 그릴 모듈)에 하나씩 배정한다.
// 모든 칸은 입자를 최소 하나 받는다. 남는 입자는 날아가는 도중 사라진다(extra).
// 도착 순서: 위치 표시 사각형 3개 → 중심에서 바깥(QR 칸 지연값을 따른다) → 지터. 위치 표시 사각형이 언제나 먼저 다 놓인다.
import { inFinder, qrDelays } from './qr';

/** 입자 하나가 출발해서 도착하기까지의 전환 폭(전체 진행 0~1 기준) */
export const PARTICLE_WINDOW = 0.34;
/** 이 진행도 전에 모든 입자가 도착한다. 그 뒤(0.86~0.98)에 또렷한 QR 로 넘겨준다 */
export const PARTICLE_ARRIVE_BY = 0.88;

export type ParticleKind = 0 | 1 | 2; // 0 = 일반 칸, 1 = 위치 표시 사각형, 2 = 남는 입자

/** 결정적 난수(같은 링크 → 같은 연출) */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export interface SurfacePool {
  /** 모델 좌표 xyz */
  pos: Float32Array;
  /** 면 법선 xyz(정규화) */
  nrm: Float32Array;
  count: number;
}

/** 삼각형 넓이에 비례해 표면 점을 n 개 뽑는다(인덱스가 없으면 정점 3개씩 삼각형) */
export function sampleSurface(
  positions: ArrayLike<number>,
  index: ArrayLike<number> | null,
  n: number,
  rand: () => number,
): SurfacePool {
  const triCount = index ? Math.floor(index.length / 3) : Math.floor(positions.length / 9);
  const vi = (t: number, k: number) => (index ? index[t * 3 + k]! : t * 3 + k);
  const cum = new Float64Array(triCount);
  let total = 0;
  for (let t = 0; t < triCount; t++) {
    const a = vi(t, 0) * 3,
      b = vi(t, 1) * 3,
      c = vi(t, 2) * 3;
    const ux = positions[b]! - positions[a]!,
      uy = positions[b + 1]! - positions[a + 1]!,
      uz = positions[b + 2]! - positions[a + 2]!;
    const vx = positions[c]! - positions[a]!,
      vy = positions[c + 1]! - positions[a + 1]!,
      vz = positions[c + 2]! - positions[a + 2]!;
    const cx = uy * vz - uz * vy,
      cy = uz * vx - ux * vz,
      cz = ux * vy - uy * vx;
    total += Math.hypot(cx, cy, cz) / 2;
    cum[t] = total;
  }
  const pos = new Float32Array(n * 3);
  const nrm = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const r = rand() * total;
    let lo = 0,
      hi = triCount - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid]! < r) lo = mid + 1;
      else hi = mid;
    }
    const a = vi(lo, 0) * 3,
      b = vi(lo, 1) * 3,
      c = vi(lo, 2) * 3;
    let u = rand(),
      v = rand();
    if (u + v > 1) {
      u = 1 - u;
      v = 1 - v;
    }
    for (let k = 0; k < 3; k++)
      pos[i * 3 + k] =
        positions[a + k]! + (positions[b + k]! - positions[a + k]!) * u + (positions[c + k]! - positions[a + k]!) * v;
    const ux = positions[b]! - positions[a]!,
      uy = positions[b + 1]! - positions[a + 1]!,
      uz = positions[b + 2]! - positions[a + 2]!;
    const vx = positions[c]! - positions[a]!,
      vy = positions[c + 1]! - positions[a + 1]!,
      vz = positions[c + 2]! - positions[a + 2]!;
    let nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    nrm[i * 3] = nx;
    nrm[i * 3 + 1] = ny;
    nrm[i * 3 + 2] = nz;
  }
  return { pos, nrm, count: n };
}

export interface ParticlePlan {
  /** 입자 수 */
  count: number;
  /** 입자별 도착할 모듈(행 우선 y*size+x) */
  module: Int32Array;
  /** 입자별 출발 지연(0~1) */
  delay: Float32Array;
  kind: Uint8Array;
}

/**
 * 입자를 QR 칸에 배정한다. startY 는 출발점의 화면 높이(NDC y, 위가 +): 위쪽 입자가 위쪽 칸으로 가도록 높이 순서를 맞춰
 * 머리 모양이 그대로 QR 로 접히는 느낌을 낸다. ink[y][x] = 밝게 그릴 모듈(QR 의 검은 모듈).
 */
export function planParticles(startY: ArrayLike<number>, ink: boolean[][], rand: () => number): ParticlePlan {
  const size = ink.length;
  const cells: number[] = [];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (ink[y]![x]) cells.push(y * size + x);
  const n = Math.max(startY.length, cells.length);
  const d = qrDelays(size);
  // 칸: 위 → 아래, 같은 줄 안에서는 섞는다
  const cellOrder = cells.map((c) => ({ c, key: Math.floor(c / size) + rand() * 0.999 })).sort((a, b) => a.key - b.key);
  // 칸을 받을 입자를 고르게 고른 뒤, 높은 곳부터 정렬
  const idx = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [idx[i], idx[j]] = [idx[j]!, idx[i]!];
  }
  const y = (i: number) => (i < startY.length ? startY[i]! : 0);
  const assigned = idx.slice(0, cells.length).sort((a, b) => y(b) - y(a));
  const module = new Int32Array(n);
  const delay = new Float32Array(n);
  const kind = new Uint8Array(n);
  assigned.forEach((p, k) => {
    const c = cellOrder[k]!.c;
    module[p] = c;
    const cx = c % size,
      cy = Math.floor(c / size);
    if (inFinder(cx, cy, size)) {
      kind[p] = 1;
      delay[p] = d[c]! * 0.55 + rand() * 0.03; // 0 ~ 0.074
    } else {
      kind[p] = 0;
      delay[p] = 0.09 + Math.max(0, (d[c]! - 0.16) / 0.6) * 0.38 + rand() * 0.06; // 0.09 ~ 0.53
    }
  });
  for (let k = cells.length; k < n; k++) {
    const p = idx[k]!;
    module[p] = cells[Math.floor(rand() * cells.length)] ?? 0;
    kind[p] = 2;
    delay[p] = rand() * 0.4;
  }
  for (let i = 0; i < n; i++) delay[i] = Math.min(PARTICLE_ARRIVE_BY - PARTICLE_WINDOW, delay[i]!);
  return { count: n, module, delay, kind };
}
