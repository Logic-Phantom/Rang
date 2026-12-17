// 두상 탭 판정(QR 라이브러리와 분리: 첫 화면 번들에 QR 생성기가 들어가지 않게).
/** 탭: 6px 미만 이동, 300ms 미만. 그 외는 기존 잡아 돌리기 */
export const TAP_MAX_MOVE = 6;
export const TAP_MAX_MS = 300;
export function isTap(dx: number, dy: number, ms: number): boolean {
  return Math.hypot(dx, dy) < TAP_MAX_MOVE && ms < TAP_MAX_MS;
}
