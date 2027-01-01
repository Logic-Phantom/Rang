/** 읽을 때 자연스럽게: 카카오톡을, 유튜브를. 한글로 끝나지 않으면 그대로 둔다 */
export function objectJosa(w: string): string {
  const c = w.charCodeAt(w.length - 1) - 0xac00;
  return c >= 0 && c < 11172 ? `${w}${c % 28 ? '을' : '를'}` : w;
}
