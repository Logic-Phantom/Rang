import { ground } from '../../worker/src/agent/grounding';
import { approvalPolicyFor, blockedReason, sanitizeAutoAllowed } from '../../worker/src/agent/policy';
import { parseWhen } from '../../worker/src/agent/timeparse';
import { reminderMessage } from '../../worker/src/agent/tools/registry';
import { leaksRaw, Vault } from '../../worker/src/agent/vault';
import { isGeneralQuestion } from '../../worker/src/agent/providers/gemini';
import { readAiResponse, estimateNeurons } from '../../worker/src/agent/providers/workersAi';
import { fmtKst, kstParts } from '../../worker/src/lib/time';

const NOW = new Date('2026-12-15T00:00:00Z'); // 화요일 KST 09:00

describe('정책(A0~A4)', () => {
  const base = { tool: 't', allowKey: 't:x', external: false, autoAllowed: [] as string[] };
  it('A0 은 승인 없이 실행', () => expect(approvalPolicyFor({ ...base, risk: 'A0' })).toBe('none'));
  it('A1 은 나에게만이면 승인 없음, 외부 한도를 쓰면 승인', () => {
    expect(approvalPolicyFor({ ...base, risk: 'A1' })).toBe('none');
    expect(approvalPolicyFor({ ...base, risk: 'A1', external: true })).toBe('required');
  });
  it('A2 는 허용 목록에 있을 때만 자동', () => {
    expect(approvalPolicyFor({ ...base, risk: 'A2' })).toBe('required');
    expect(approvalPolicyFor({ ...base, risk: 'A2', autoAllowed: ['t:x'] })).toBe('none');
  });
  it('A3 은 허용 목록에 있어도 항상 승인', () => expect(approvalPolicyFor({ ...base, risk: 'A3', autoAllowed: ['t', 't:x'] })).toBe('required'));
  it('A4 는 차단', () => expect(approvalPolicyFor({ ...base, risk: 'A4' })).toBe('blocked'));
  it('허용 목록에는 A2 만 들어간다', () => expect(sanitizeAutoAllowed(['a', 'b', 'a'], (k) => k === 'a')).toEqual(['a']));
  it.each([
    ['쿠팡에서 이거 결제해줘', '결제·송금'],
    ['엄마한테 카톡 보내줘', '내 명의 메시지 발송'],
    ['인증번호 대신 입력해줘', '비밀번호·인증번호 입력'],
    ['30만원 송금해줘', '결제·송금'],
  ])('“%s” → 차단(%s)', (text, reason) => expect(blockedReason(text)).toBe(reason));
  it('나에게 보내기는 차단하지 않는다', () => expect(blockedReason('나한테 카톡 보내줘')).toBeNull());
});

describe('금고(Vault)', () => {
  it('민감 경로만 자리표시자로 바꾸고 되돌린다', () => {
    const v = new Vault();
    const masked = v.mask({ month: 438080, items: [{ name: '신한카드', amount: 812300 }], note: '공개' }, ['month', 'items[].amount', 'items[].name']) as { month: string; items: { name: string; amount: string }[]; note: string };
    expect(masked.month).toMatch(/^\{\{v:month_\d+\}\}$/);
    expect(masked.items[0]!.name).toMatch(/\{\{v:/);
    expect(masked.note).toBe('공개');
    expect(JSON.stringify(masked)).not.toContain('438080');
    expect(JSON.stringify(masked)).not.toContain('신한카드');
    expect(v.unmask(`이번 달 ${masked.month}원`)).toBe('이번 달 438080원');
  });
  it('지어낸 자리표시자는 확인 필요로 바뀐다', () => expect(new Vault().unmask('{{v:made_up_9}}')).toBe('확인 필요'));
  it('원값 유출 검사', () => {
    expect(leaksRaw('{"a":"438080"}', ['438080'])).toEqual(['438080']);
    expect(leaksRaw('{"a":"1"}', ['1'])).toEqual([]);
  });
});

describe('근거 검증기', () => {
  const evidence = JSON.stringify({ month: 438080, change: 14.414, lo: 8, hi: 9, url: 'https://fixedcost-radar.pages.dev/x' });
  it('근거 있는 숫자·만원 환산·반올림은 통과', () => {
    const r = ground('이번 달 고정비는 43.8만원이에요. 지난달보다 14.4% 늘었어요.', evidence);
    expect(r.dropped).toEqual([]);
  });
  it('근거 없는 숫자 문장을 버린다', () => {
    const r = ground('기온은 8°예요. 내일은 25도까지 올라가요.', evidence);
    expect(r.text).toContain('8°');
    expect(r.text).not.toContain('25');
    expect(r.dropped).toHaveLength(1);
  });
  it('근거 없는 URL 을 버린다', () => {
    const r = ground('자세한 건 https://evil.example.com 에서 보세요.', evidence);
    expect(r.text).not.toContain('evil');
  });
});

describe('예약 시각 해석(KST)', () => {
  const at = (t: string) => {
    const p = parseWhen(t, NOW);
    return p ? fmtKst(p.at) : null;
  };
  it('내일 7시 → 내일 오전 7시', () => expect(at('내일 7시에 우산 챙기라고 알려줘')).toBe('12월 16일(수) 오전 7시'));
  it('모레 오후 3시 반', () => expect(at('모레 오후 3시 반에 알려줘')).toBe('12월 17일(목) 오후 3시 30분'));
  it('30분 뒤', () => expect(kstParts(parseWhen('30분 뒤에 알려줘', NOW)!.at).min).toBe(30));
  it('오늘 8시는 이미 지났으니 오후 8시', () => expect(at('8시에 알려줘')).toBe('12월 15일(화) 오후 8시'));
  it('금요일 9시', () => expect(at('금요일 9시에 알려줘')).toBe('12월 18일(금) 오전 9시'));
  it('12월 20일 8시', () => expect(at('12월 20일 8시에 알려줘')).toBe('12월 20일(일) 오전 8시'));
  it('시각이 없으면 null(지어내지 않음)', () => expect(parseWhen('나중에 알려줘', NOW)).toBeNull());
  it('알림 문구 정리', () => {
    expect(reminderMessage('내일 7시에 우산 챙기라고 알려줘', '내일 7시')).toBe('우산 챙기기');
    expect(reminderMessage('30분 뒤에 약 먹으라고 알려줘', '30분 뒤')).toBe('약 먹기');
    // 운영 시험(2026-12-18)에서 "시험이"로 잘렸다
    expect(reminderMessage('1분 뒤에 시험이라고 알려줘', '1분 뒤')).toBe('시험');
    expect(reminderMessage('3시에 회의라고 알려줘', '3시')).toBe('회의');
    expect(reminderMessage('3시에 고양이라고 알려줘', '3시')).toBe('고양이');
    expect(reminderMessage('1분 뒤에 랭 카톡 테스트라고 알려줘', '1분 뒤')).toBe('랭 카톡 테스트');
    expect(reminderMessage('3시에 회의라고 알려줘', '3시')).toBe('회의');
    expect(reminderMessage('10분 뒤에 불 끄라고 알려줘', '10분 뒤')).toBe('불 끄기');
    // 말로 하면 순서가 바뀐다
    expect(reminderMessage('30분 뒤에 알려줘 세탁기', '30분 뒤')).toBe('세탁기');
    expect(reminderMessage('3시에 꼭 알려 줘, 약 먹으라고', '3시')).toBe('약 먹기');
    expect(reminderMessage('내일 7시에 알람 맞춰줘', '내일 7시')).toBe('알림');
    expect(reminderMessage('내일 7시에 깨워줘', '내일 7시')).toBe('일어날 시간');
    expect(reminderMessage('저녁 8시에 엄마한테 전화하라고 알려줘', '저녁 8시')).toBe('엄마한테 전화하기');
  });
});

describe('공급자', () => {
  it('일반 질문만 Gemini 로 보낼 수 있다', () => {
    expect(isGeneralQuestion('광합성이 뭐야?')).toBe(true);
    expect(isGeneralQuestion('내 고정비 왜 늘었어?')).toBe(false);
    expect(isGeneralQuestion('엄마 생일 언제였지')).toBe(false);
    expect(isGeneralQuestion('1002-123-456789 이 계좌 뭐야')).toBe(false);
  });
  it('Workers AI 응답 두 형식을 모두 읽는다', () => {
    const legacy = readAiResponse({ response: '', tool_calls: [{ name: 'weather', arguments: {} }], usage: { prompt_tokens: 100, completion_tokens: 10 } }, 'm');
    expect(legacy.toolCalls[0]!.name).toBe('weather');
    const openai = readAiResponse({ choices: [{ message: { content: null, tool_calls: [{ id: 'c1', function: { name: 'fixed_cost', arguments: '{}' } }] } }] }, 'm');
    expect(openai.toolCalls[0]).toMatchObject({ id: 'c1', name: 'fixed_cost' });
  });
  it('응답의 실제 뉴런 사용량을 읽는다', () => {
    const r = readAiResponse({ choices: [{ message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'weather', arguments: '{"day": "tomorrow"}' } }] } }], usage: { prompt_tokens: 149, completion_tokens: 61, neurons: 4.37 } }, '@cf/openai/gpt-oss-20b');
    expect(r.toolCalls).toEqual([{ id: 'c1', name: 'weather', arguments: { day: 'tomorrow' } }]);
    expect(r.usage.neurons).toBeCloseTo(4.37);
  });
  it('뉴런 추정은 양수', () => expect(estimateNeurons('@cf/zai-org/glm-4.7-flash', { input: 1500, output: 200 })).toBeGreaterThan(0));
});
