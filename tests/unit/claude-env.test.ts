import { describe, expect, it } from 'vitest';
// @ts-expect-error 타입 선언이 없는 실행 스크립트
import { claudeEnv } from '../../scripts/claude-env.mjs';

describe('PC 러너가 Claude 에 넘기는 환경 변수', () => {
  it('유료 API 키·다른 공급자 설정·랭 토큰은 넘기지 않는다', () => {
    const env = {
      ANTHROPIC_API_KEY: 'x',
      anthropic_api_key: 'x',
      ANTHROPIC_AUTH_TOKEN: 'x',
      ANTHROPIC_BASE_URL: 'x',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CODE_USE_VERTEX: '1',
      CLAUDE_CODE_USE_FOUNDRY: '1',
      RANG_RUNNER_TOKEN: 'x',
    };
    expect(claudeEnv(env)).toEqual({});
  });

  it('구독 로그인과 실행에 필요한 값은 그대로 둔다', () => {
    const env = { Path: 'C:/bin', USERPROFILE: 'C:/Users/a', CLAUDE_CODE_OAUTH_TOKEN: 't' };
    expect(claudeEnv(env)).toEqual(env);
  });
});
