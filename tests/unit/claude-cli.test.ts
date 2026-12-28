import { describe, expect, it } from 'vitest';
// @ts-expect-error 타입 선언이 없는 실행 스크립트
import { claudeArgs, DEEP_RULES, isLoginError, parseAuthStatus, RULES } from '../../scripts/claude-cli.mjs';
import { LOGIN_ERROR } from '../../worker/src/claude/jobs';

const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

describe('PC 러너가 Claude 를 부르는 방법', () => {
  it('모델은 Opus, 강도는 보통이고 읽기 도구만 허용한다', () => {
    for (const mode of ['web', 'chrome']) {
      const a = claudeArgs({ mode, prompt: '질문' }) as string[];
      expect([after(a, '-p'), after(a, '--model'), after(a, '--effort')]).toEqual(['질문', 'opus', 'medium']);
      expect(a.slice(a.indexOf('--disallowedTools'))).toEqual(expect.arrayContaining(['Bash', 'Edit', 'Write']));
    }
  });
  it('정독 지시는 대화 지시와 다르다(바꿔 넣을 문장이 사라지면 실패)', () => {
    expect(DEEP_RULES).toContain('8분 안에');
    expect(DEEP_RULES).toContain('2500자');
    expect(DEEP_RULES).not.toContain('대화창에서 기다리고');
    expect(RULES).toContain('앞 대화');
  });
  it('로그인 만료를 러너와 랭이 똑같이 알아본다', () => {
    for (const t of ['Failed to authenticate: OAuth session expired and could not be refreshed', 'Not logged in · Please run /login']) {
      expect(isLoginError(t), t).toBe(true);
      expect(LOGIN_ERROR.test(t), t).toBe(true);
    }
    for (const t of ['10분 안에 끝나지 않아 멈춤', '빈 결과', 'usage limit reached']) {
      expect(isLoginError(t), t).toBe(false);
      expect(LOGIN_ERROR.test(t), t).toBe(false);
    }
  });
  it('로그인 상태 출력: 모양을 모르면 막지 않는다', () => {
    expect(parseAuthStatus('{"loggedIn": false, "authMethod": "none"}')).toBe(false);
    expect(parseAuthStatus('안내\n{"loggedIn": true}')).toBe(true);
    expect(parseAuthStatus('unknown command')).toBeNull();
  });
});
