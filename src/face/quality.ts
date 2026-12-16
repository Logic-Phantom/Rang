// 기기 성능 등급. 첫 판정은 화면 크기·코어 수·메모리로 하고, 첫 2초 프레임 시간을 재서 자동으로 내린다.
export type QualityTier = 'high' | 'medium' | 'low';

export interface QualityProfile {
  tier: QualityTier;
  /** 목표 fps */
  fps: number;
  /** ASCII 셀 크기(CSS px) */
  cell: number;
  /** 디더 점 크기(CSS px) */
  ditherPx: number;
  /**
   * 3D 장면(크롬 재질·MSAA·블룸)을 그리는 픽셀 상한. 화면 전체를 덮는 로그인 캔버스가 콘솔보다 몇 배 무거워지지 않게
   * 넘치면 장면만 줄여 그리고 합성(글자·디더)은 화면 해상도 그대로 한다. 글자 칸(6~9px)마다 한 점을 읽으므로 거의 티가 안 난다.
   */
  scenePx: number;
  maxDpr: number;
  /** 하이라이트 블룸(높음 등급만) */
  bloom: boolean;
  /** 멀티샘플 안티앨리어싱 샘플 수 */
  msaa: number;
}

export const PROFILES: Record<QualityTier, QualityProfile> = {
  high: { tier: 'high', fps: 60, cell: 6, ditherPx: 2, scenePx: 1_000_000, maxDpr: 2, bloom: true, msaa: 4 },
  medium: { tier: 'medium', fps: 30, cell: 8, ditherPx: 2, scenePx: 600_000, maxDpr: 1.5, bloom: false, msaa: 0 },
  // 낮음: 움직이지 않는다(한 장만 그림). WebGL이 없으면 화면이 미리 렌더링한 정지 이미지로 대신한다.
  low: { tier: 'low', fps: 0, cell: 9, ditherPx: 3, scenePx: 500_000, maxDpr: 1, bloom: false, msaa: 0 },
};

/** 장면을 그릴 배율(0~1): 화면 픽셀 수가 상한을 넘으면 넓이가 상한이 되도록 줄인다 */
export function sceneScale(w: number, h: number, budget: number): number {
  return Math.min(1, Math.sqrt(budget / Math.max(1, w * h)));
}

/** 속도 측정 창(ms). 처음 한 번이 아니라 계속 재서, 느려지면(창 크기 변경·다른 작업·전원 절약) 그때 내린다 */
export const PROBE_WINDOW_MS = 3000;

export interface DeviceHints {
  width: number;
  cores: number;
  memoryGb: number | undefined;
  coarsePointer: boolean;
}

export function initialTier(h: DeviceHints): QualityTier {
  if (h.cores <= 2 || (h.memoryGb !== undefined && h.memoryGb <= 2)) return 'low';
  if (h.coarsePointer || h.width < 900 || h.cores <= 4) return 'medium';
  return 'high';
}

/** 측정된 평균 프레임 시간(ms)으로 한 단계 내릴지 판단한다. 올리지는 않는다(깜빡임 방지). */
export function downgrade(tier: QualityTier, avgFrameMs: number): QualityTier {
  if (tier === 'high' && avgFrameMs > 22) return 'medium';
  if (tier === 'medium' && avgFrameMs > 48) return 'low';
  return tier;
}

export function detectHints(): DeviceHints {
  const nav = navigator as Navigator & { deviceMemory?: number };
  return {
    width: window.innerWidth,
    cores: nav.hardwareConcurrency ?? 4,
    memoryGb: nav.deviceMemory,
    coarsePointer: window.matchMedia('(pointer: coarse)').matches,
  };
}
