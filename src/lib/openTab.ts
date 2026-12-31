/** 새 탭으로 연다. 브라우저가 막으면 false. https 주소만 연다(D-90) */
export function openTab(url: string): boolean {
  if (!/^https:\/\//.test(url)) return false;
  // noopener 를 주면 막혔는지 알 수 없다 → 연 뒤에 연결을 끊는다
  const w = window.open(url, '_blank');
  if (!w) return false;
  try {
    w.opener = null;
  } catch {
    /* 이미 다른 사이트로 넘어갔다 */
  }
  return true;
}
