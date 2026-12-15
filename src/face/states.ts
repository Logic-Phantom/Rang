// 얼굴 상태별 연출 파라미터. FaceEngine은 현재 값을 목표 값으로 지수 보간한다(약 0.45초 안에 수렴).
import type { FaceState } from '@shared/types';

export interface FaceParams {
  /** 표면 물결 세기(마이크 음량과 곱해진다) */
  ripple: number;
  /** 글자 뒤섞임 확률 */
  scramble: number;
  /** 정수리 스캔라인 세기 */
  scan: number;
  /** 입 주변 글자 밀도(말하기 음량과 곱해진다) */
  mouth: number;
  /** 빨간 디더 깨짐 */
  alert: number;
  /** 글자 흐름 속도(행/초) */
  flow: number;
  /** 자동 시선 흔들림 크기(라디안) */
  drift: number;
  /** 밝기 보정 */
  exposure: number;
}

export const STATE_PARAMS: Record<FaceState, FaceParams> = {
  idle: { ripple: 0, scramble: 0, scan: 0, mouth: 0, alert: 0, flow: 1.2, drift: 0.32, exposure: 1 },
  listening: { ripple: 1, scramble: 0, scan: 0, mouth: 0, alert: 0, flow: 0.4, drift: 0.04, exposure: 1.08 },
  thinking: { ripple: 0, scramble: 0.42, scan: 0, mouth: 0, alert: 0, flow: 3.5, drift: 0.12, exposure: 0.96 },
  working: { ripple: 0, scramble: 0.06, scan: 1, mouth: 0, alert: 0, flow: 2.4, drift: 0.08, exposure: 0.98 },
  speaking: { ripple: 0, scramble: 0, scan: 0, mouth: 1, alert: 0, flow: 0.8, drift: 0.06, exposure: 1.04 },
  alert: { ripple: 0, scramble: 0.04, scan: 0, mouth: 0, alert: 1, flow: 1.6, drift: 0.1, exposure: 1 },
};

/** 상태 전환 보간 시간 상수(초). 3τ ≈ 0.45초에 목표의 95%에 닿는다. */
export const TRANSITION_TAU = 0.15;

export function approach(current: FaceParams, target: FaceParams, dt: number, tau = TRANSITION_TAU): FaceParams {
  const k = 1 - Math.exp(-dt / tau);
  const out = { ...current };
  for (const key of Object.keys(target) as (keyof FaceParams)[]) {
    out[key] = current[key] + (target[key] - current[key]) * k;
  }
  return out;
}
