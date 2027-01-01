// 다른 화면(오늘 등)에서 콘솔 입력창으로 문장을 넘긴다. 보내지는 않는다 — 사용자가 확인하고 보낸다(승인은 그 대화의 카드에서).
const KEY = 'rang.compose';
export function handoffToConsole(text: string) {
  try {
    sessionStorage.setItem(KEY, text.slice(0, 500));
  } catch {
    /* 저장소를 못 쓰면 넘기지 않음 */
  }
}
/** 맥의 랭(D-94)이 `/#ask=…` 로 넘긴 말. 주소는 누구나 만들 수 있으므로 입력창에 채우기만 하고 보내지 않는다. # 뒤는 서버로 가지 않는다 */
function fromHash(): string | null {
  const m = /^#ask=(.+)$/.exec(location.hash);
  if (!m) return null;
  history.replaceState(history.state, '', location.pathname + location.search);
  return decodeURIComponent(m[1]!).slice(0, 500);
}
export function takeHandoff(): string | null {
  try {
    const asked = fromHash();
    if (asked) return asked;
    const v = sessionStorage.getItem(KEY);
    if (v) sessionStorage.removeItem(KEY);
    return v;
  } catch {
    return null;
  }
}
