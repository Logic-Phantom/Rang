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
  /** 좌우로 시선을 옮기며 살피기(찾기) */
  sweep: number;
  /** 정면 응시(승인 대기): 1 이면 커서·흔들림을 따르지 않는다 */
  stare: number;
}

const BASE: FaceParams = { flow: 1, density: 1, rim: 0.55, ripple: 0, dissolve: 0, scan: 0, mouth: 0, alert: 0, drift: 0.05, exposure: 1, sweep: 0, stare: 0 };

export const STATE_PARAMS: Record<FaceState, FaceParams> = {
  idle: { ...BASE },
  listening: { ...BASE, flow: 1.8, density: 1.35, rim: 1, ripple: 1, drift: 0.015, exposure: 1.03 },
  thinking: { ...BASE, flow: 1.4, density: 1.1, rim: 0.6, dissolve: 1, drift: 0.03, exposure: 0.95 },
  working: { ...BASE, flow: 1.2, rim: 0.6, scan: 1, drift: 0.02, exposure: 0.97 },
  speaking: { ...BASE, flow: 1.1, rim: 0.7, mouth: 1, drift: 0.02, exposure: 1.06 },
  alert: { ...BASE, flow: 0.6, rim: 0.8, alert: 1, drift: 0.01, exposure: 0.9 },
  // R50-06: 찾기는 좌우 시선, 승인 대기는 정면 응시, 검증은 표면 훑기, 성공은 짧은 픽셀 정돈(엔진이 한 번 조립), 오프라인은 정지에 가까운 저비용
  searching: { ...BASE, flow: 1.3, density: 1.1, rim: 0.65, sweep: 1, drift: 0.01, exposure: 0.98 },
  waiting: { ...BASE, flow: 0.7, rim: 0.75, stare: 1, drift: 0, exposure: 1 },
  verifying: { ...BASE, flow: 0.9, density: 1.2, rim: 0.9, scan: 0.7, drift: 0.005, exposure: 0.97 },
  success: { ...BASE, flow: 0.8, rim: 0.85, drift: 0, stare: 1, exposure: 1.05 },
  offline: { ...BASE, flow: 0, density: 0.9, rim: 0.35, drift: 0, stare: 1, exposure: 0.8 },
};

/** 승인 결과 → 표정. 성공은 다시 읽어 확인된(verified) 때만, 확인 불가·불일치·실패는 확인 필요, 추적 중은 작업 중 */
export function outcomeFace(t: { status: string; verify?: string | null }): 'success' | 'alert' | 'working' | 'rest' {
  if (t.status === 'failed' || t.verify === 'mismatch' || t.verify === 'unknown') return 'alert';
  if (t.status === 'running' || t.verify === 'pending') return 'working';
  return t.status === 'done' && t.verify === 'verified' ? 'success' : 'rest';
}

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
