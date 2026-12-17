import {
  PARTICLE_ARRIVE_BY,
  PARTICLE_WINDOW,
  hashString,
  planParticles,
  sampleSurface,
  seededRandom,
} from '../../src/face/qrParticlePlan';
import { inFinder, makeQrMatrix } from '../../src/face/qr';
import { PROFILES } from '../../src/face/quality';

const URL1 = 'https://rang.example.test/pair?c=abcDEF123_-xyz';

describe('표면 점 뽑기', () => {
  // 넓이 1 인 삼각형과 넓이 3 인 삼각형(z=0 평면)
  const pos = [0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 0, 3, 0, 0, 0, 2, 0];
  it('넓이에 비례해 뽑고, 법선은 정규화된다', () => {
    const pool = sampleSurface(pos, [0, 1, 2, 3, 4, 5], 4000, seededRandom(1));
    let inBig = 0;
    for (let i = 0; i < pool.count; i++) if (pool.pos[i * 3]! > 1 - pool.pos[i * 3 + 1]! / 2 + 1e-6) inBig++;
    expect(inBig / pool.count).toBeGreaterThan(0.5); // 큰 삼각형 밖 영역 비율 ≈ 2/3
    expect(Math.abs(pool.nrm[2]!)).toBeCloseTo(1, 5);
  });
  it('같은 씨앗 → 같은 점', () => {
    expect(sampleSurface(pos, null, 50, seededRandom(3)).pos).toEqual(
      sampleSurface(pos, null, 50, seededRandom(3)).pos,
    );
  });
});

describe('입자 배정', () => {
  const m = makeQrMatrix(URL1);
  const size = m.length;
  const inkCount = m.flat().filter(Boolean).length;
  const ys = Array.from({ length: PROFILES.medium.qrParticles }, (_, i) => Math.sin(i));
  const plan = planParticles(ys, m, seededRandom(hashString(URL1)));

  it('밝게 그릴 모든 칸이 입자를 하나 이상 받는다', () => {
    const got = new Set<number>();
    for (let i = 0; i < plan.count; i++) if (plan.kind[i] !== 2) got.add(plan.module[i]!);
    expect(got.size).toBe(inkCount);
    for (const c of got) expect(m[Math.floor(c / size)]![c % size]).toBe(true);
  });
  it('위치 표시 사각형 입자가 다른 칸 입자보다 먼저 출발한다', () => {
    let maxFinder = 0;
    let minOther = 1;
    for (let i = 0; i < plan.count; i++) {
      const c = plan.module[i]!;
      if (plan.kind[i] === 1) {
        expect(inFinder(c % size, Math.floor(c / size), size)).toBe(true);
        maxFinder = Math.max(maxFinder, plan.delay[i]!);
      } else if (plan.kind[i] === 0) minOther = Math.min(minOther, plan.delay[i]!);
    }
    expect(maxFinder).toBeLessThan(minOther);
  });
  it('모든 입자는 또렷한 QR 로 넘겨주기 전에 도착한다', () => {
    for (const d of plan.delay) expect(d + PARTICLE_WINDOW).toBeLessThanOrEqual(PARTICLE_ARRIVE_BY + 1e-6);
  });
  it('입자가 칸보다 적으면 칸 수만큼 늘린다', () => {
    const few = planParticles([0, 1, 2], m, seededRandom(1));
    expect(few.count).toBe(inkCount);
  });
});

describe('화질 단계 연동', () => {
  it('높음 5000 · 중간 3000 · 낮음 0(입자 없이 페이드)', () => {
    expect(PROFILES.high.qrParticles).toBe(5000);
    expect(PROFILES.medium.qrParticles).toBe(3000);
    expect(PROFILES.low.qrParticles).toBe(0);
  });
});
