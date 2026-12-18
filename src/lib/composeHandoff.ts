// 다른 화면(오늘 등)에서 콘솔 입력창으로 문장을 넘긴다. 보내지는 않는다 — 사용자가 확인하고 보낸다(승인은 그 대화의 카드에서).
const KEY = 'rang.compose';
export function handoffToConsole(text: string) {
  try {
    sessionStorage.setItem(KEY, text.slice(0, 500));
  } catch {
    /* 저장소를 못 쓰면 넘기지 않음 */
  }
}
export function takeHandoff(): string | null {
  try {
    const v = sessionStorage.getItem(KEY);
    if (v) sessionStorage.removeItem(KEY);
    return v;
  } catch {
    return null;
  }
}
