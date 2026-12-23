// 러너가 Claude Code 에 넘기는 환경 변수. 아래 값이 있으면 Claude Code 가 구독 로그인보다 먼저 써서
// 유료 API 로 과금되거나 다른 공급자로 간다 → 지우고 넘긴다. 랭 토큰도 넘기지 않는다.
const BLOCKED = new Set(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'RANG_RUNNER_TOKEN']);

/** Windows 환경 변수 이름은 대소문자를 가리지 않으므로 대문자로 맞춰 비교한다 */
export function claudeEnv(env) {
  return Object.fromEntries(
    Object.entries(env).filter(([k]) => {
      const name = k.toUpperCase();
      return !BLOCKED.has(name) && !name.startsWith('CLAUDE_CODE_USE_');
    }),
  );
}
