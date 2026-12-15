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
  /** 장면 해상도 = CSS 크기 / sceneDiv (크롬은 1: 화면 해상도 그대로) */
  sceneDiv: number;
  maxDpr: number;
  /** 하이라이트 블룸(높음 등급만) */
  bloom: boolean;
  /** 멀티샘플 안티앨리어싱 샘플 수 */
  msaa: number;
}

export const PROFILES: Record<QualityTier, QualityProfile> = {
  high: { tier: 'high', fps: 60, cell: 6, ditherPx: 2, sceneDiv: 1, maxDpr: 2, bloom: true, msaa: 4 },
  medium: { tier: 'medium', fps: 30, cell: 8, ditherPx: 2, sceneDiv: 1, maxDpr: 1.5, bloom: false, msaa: 0 },
  // 낮음: 움직이지 않는다(한 장만 그림). WebGL이 없으면 화면이 미리 렌더링한 정지 이미지로 대신한다.
  low: { tier: 'low', fps: 0, cell: 9, ditherPx: 3, sceneDiv: 1, maxDpr: 1, bloom: false, msaa: 0 },
};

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
