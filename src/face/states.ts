// 얼굴 상태별 연출 파라미터(흑백 액체 크롬). FaceEngine은 현재 값을 목표 값으로 지수 보간한다(약 0.6초 안에 수렴).
import type { FaceState } from '@shared/types';

export interface FaceParams {
  /** 등고선 흐름 속도 배율 */
  flow: number;
  /** 등고선 촘촘함 배율 */
  density: number;
  /** 윤곽 림 라이트 세기 */
  rim: number;
  /** 마이크 음량 반응(듣기) */
  ripple: number;
  /** 표면이 ASCII 글자로 분해되는 띠(생각) */
  dissolve: number;
  /** 정수리→턱 수평 스캔 선(작업) */
  scan: number;
  /** 입 주변 등고선 간격 변화(말하기, 음량과 곱해진다) */
  mouth: number;
  /** 검은 균열 등고선(경보) */
  alert: number;
  /** 자동 시선 흔들림 크기(라디안) */
  drift: number;
  /** 반사 밝기 보정 */
  exposure: number;
}

const BASE: FaceParams = { flow: 1, density: 1, rim: 0.55, ripple: 0, dissolve: 0, scan: 0, mouth: 0, alert: 0, drift: 0.05, exposure: 1 };

export const STATE_PARAMS: Record<FaceState, FaceParams> = {
  idle: { ...BASE },
  listening: { ...BASE, flow: 1.8, density: 1.35, rim: 1, ripple: 1, drift: 0.015, exposure: 1.03 },
  thinking: { ...BASE, flow: 1.4, density: 1.1, rim: 0.6, dissolve: 1, drift: 0.03, exposure: 0.95 },
  working: { ...BASE, flow: 1.2, rim: 0.6, scan: 1, drift: 0.02, exposure: 0.97 },
  speaking: { ...BASE, flow: 1.1, rim: 0.7, mouth: 1, drift: 0.02, exposure: 1.06 },
  alert: { ...BASE, flow: 0.6, rim: 0.8, alert: 1, drift: 0.01, exposure: 0.9 },
};

/** 상태 전환 보간 시간 상수(초). 3τ ≈ 0.6초에 목표의 95%에 닿는다(지침: 0.4~0.8초). */
export const TRANSITION_TAU = 0.2;

export function approach(current: FaceParams, target: FaceParams, dt: number, tau = TRANSITION_TAU): FaceParams {
  const k = 1 - Math.exp(-dt / tau);
  const out = { ...current };
  for (const key of Object.keys(target) as (keyof FaceParams)[]) {
    out[key] = current[key] + (target[key] - current[key]) * k;
  }
  return out;
}
