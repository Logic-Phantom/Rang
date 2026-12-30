import { answerText, createHarness, fakeAi, json, mockFetch } from '../helpers/harness';
import { encryptSecret, bytesToBase64 } from '../../worker/src/security/crypto';
import { fireDueReminders } from '../../worker/src/agenda/Agenda';
import { kstDay } from '../../worker/src/lib/time';

const NOW = new Date('2026-12-15T00:00:00Z');

describe('인증·CSRF', () => {
  it('로그인 전에는 401, 틀린 비밀번호는 401', async () => {
    const h = await createHarness();
    expect((await h.request('GET', '/api/tasks')).status).toBe(401);
    expect((await h.login('wrong')).status).toBe(401);
  });
  it('로그인 후 세션·CSRF 가 맞아야 상태 변경 가능', async () => {
    const h = await createHarness();
    expect((await h.login()).status).toBe(200);
    const s = (await (await h.request('GET', '/api/auth/session')).json()) as { data: { authenticated: boolean; csrfToken: string } };
    expect(s.data.authenticated).toBe(true);
    h.setCsrf('bad');
    expect((await h.request('POST', '/api/memory', { kind: 'fact', text: 'x' })).status).toBe(403);
  });
  it('허용되지 않은 Origin 은 거절', async () => {
    const h = await createHarness();
    await h.login();
    expect((await h.request('POST', '/api/memory', { kind: 'fact', text: 'x' }, { Origin: 'https://evil.example' })).status).toBe(403);
  });
  it('로그인 시도 제한(15분 5회)', async () => {
    const h = await createHarness();
    for (let i = 0; i < 5; i++) await h.login('wrong');
    expect((await h.login()).status).toBe(429);
  });
});

describe('대화(데모 데이터)', () => {
  it('오늘 브리핑: 규칙 경로, 출처 칩, LLM 호출 없음', async () => {
    const { ai, requests } = fakeAi([]);
    const h = await createHarness({ now: NOW, env: { APP_MODE: 'demo', AI: ai } });
    await h.login();
    const ev = await h.chat('오늘 뭐 챙겨야 해?');
    expect(requests).toHaveLength(0);
    expect(answerText(ev)).toContain('고정비');
    const src = ev.find((e) => e.type === 'sources') as { sources: { label: string }[] } | undefined;
    expect(src?.sources.map((s) => s.label)).toContain('아침 브리핑·고정비');
    expect(ev.at(-1)).toMatchObject({ type: 'done', provider: 'rules' });
  });

  it('A4 요청은 거절하고 alert 상태를 보낸다', async () => {
    const h = await createHarness({ now: NOW, env: { APP_MODE: 'demo' } });
    await h.login();
    const ev = await h.chat('이거 결제해줘');
    expect(ev.some((e) => e.type === 'state' && e.state === 'alert')).toBe(true);
    expect(answerText(ev)).toContain('대신하지 않아요');
  });

  it('예약 알림 → 작업 생성 → 시각이 되면 알림 기록', async () => {
    const h = await createHarness({ now: NOW, env: { APP_MODE: 'demo' } });
    await h.login();
    const ev = await h.chat('내일 7시에 우산 챙기라고 알려줘');
    expect(answerText(ev)).toContain('12월 16일(수) 오전 7시');
    const tasks = (await (await h.request('GET', '/api/tasks')).json()) as { data: { status: string; dueAt: string; title: string }[] };
    expect(tasks.data[0]).toMatchObject({ status: 'planned', dueAt: '2026-12-15T22:00:00.000Z', title: '알림: 우산 챙기기' });
    h.clock.now = new Date('2026-12-15T22:00:30Z');
    expect(await fireDueReminders(h.env, h.deps)).toBe(1);
    expect(h.db.count('notifications')).toBe(1);
    const after = (await (await h.request('GET', '/api/tasks')).json()) as { data: { status: string; events: { text: string }[] }[] };
    // 데모에는 푸시 구독·카카오가 없어 '실패'로 남는다(보낸 곳이 없음을 숨기지 않음)
    expect(after.data[0]!.events.map((e) => e.text).join()).toContain('알림 보냄');
  });

  it('A2 재실행은 승인 카드 → 승인 시 실행', async () => {
    const h = await createHarness({ now: NOW, env: { APP_MODE: 'demo', RANG_WORKFLOWS: JSON.stringify([{ key: 'chiply', label: '칩플리', repo: 'Logic-Phantom/CHIPLY', workflow: 'daily.yml' }]) } });
    await h.login();
    const ev = await h.chat('칩플리 다시 돌려줘');
    const card = ev.find((e) => e.type === 'approval') as { task: { id: string; status: string; risk: string } } | undefined;
    expect(card?.task).toMatchObject({ status: 'awaiting_approval', risk: 'A2' });
    const s = (await (await h.request('GET', '/api/auth/session')).json()) as { data: { pendingApprovals: number } };
    expect(s.data.pendingApprovals).toBe(1);
    const res = (await (await h.request('POST', `/api/tasks/${card!.task.id}/approve`)).json()) as { data: { status: string } };
    // 데모·토큰 없음 → 실제 호출 없이 실패로 기록
    expect(res.data.status).toBe('failed');
    expect(h.db.count('audit_log', "action = 'task.approve'")).toBe(1);
  });

  it('음성 승인은 2분 안에만, 기록에 음성임을 남긴다(화면 승인은 그대로)', async () => {
    const h = await createHarness({ now: NOW, env: { APP_MODE: 'demo', RANG_WORKFLOWS: JSON.stringify([{ key: 'chiply', label: '칩플리', repo: 'Logic-Phantom/CHIPLY', workflow: 'daily.yml' }]) } });
    await h.login();
    const first = (await h.chat('칩플리 다시 돌려줘')).find((e) => e.type === 'approval') as unknown as { task: { id: string } };
    h.clock.now = new Date(NOW.getTime() + 3 * 60_000);
    const late = await h.request('POST', `/api/tasks/${first.task.id}/approve`, { via: 'voice' });
    expect(late.status).toBe(409);
    expect(h.db.count('audit_log', "action LIKE 'task.approve%'")).toBe(0);
    // 같은 카드도 화면 버튼으로는 승인된다
    expect((await h.request('POST', `/api/tasks/${first.task.id}/approve`)).status).toBe(200);
    const second = (await h.chat('칩플리 다시 돌려줘')).find((e) => e.type === 'approval') as unknown as { task: { id: string } };
    h.clock.now = new Date(h.clock.now.getTime() + 30_000);
    // 랭 4.1: A2 는 대상 이름 없이 "승인"만으로는 안 된다
    expect((await h.request('POST', `/api/tasks/${second.task.id}/approve`, { via: 'voice', transcript: '승인' })).status).toBe(409);
    const ok = (await (await h.request('POST', `/api/tasks/${second.task.id}/approve`, { via: 'voice', transcript: '칩플리 승인' })).json()) as { data: { events: { text: string }[] } };
    expect(ok.data.events.map((e) => e.text)).toContain('승인함(음성)');
    expect(h.db.count('audit_log', "action = 'task.approve.voice'")).toBe(1);
  });

  it('A3 일정은 항상 승인 카드', async () => {
    const h = await createHarness({ now: NOW, env: { APP_MODE: 'demo' } });
    await h.login();
    const ev = await h.chat('토요일 6시 서현이랑 저녁 일정 잡아줘');
    expect(ev.find((e) => e.type === 'approval')).toBeDefined();
  });

  it('기억해: 는 저장하지 않고 확인 카드만 보낸다', async () => {
    const h = await createHarness({ now: NOW, env: { APP_MODE: 'demo' } });
    await h.login();
    const ev = await h.chat('기억해: 커피는 디카페인');
    expect(ev.find((e) => e.type === 'memory_confirm')).toMatchObject({ text: '커피는 디카페인', kind: 'preference' });
    expect(h.db.count('memories')).toBe(0);
  });
});

describe('금고: 민감 원값이 공급자 요청 본문에 없다', () => {
  it('고정비 금액은 자리표시자로만 LLM 에 간다', async () => {
    const { ai, requests } = fakeAi([
      { tool_calls: [{ name: 'fixed_cost', arguments: {} }] },
      // LLM 이 자리표시자를 쓴 문장 → Worker 가 원값으로 치환
      { response: '이번 달은 {{v:month_1}}원 예상이에요.' },
    ]);
    const h = await createHarness({ now: NOW, env: { APP_MODE: 'demo', AI: ai } });
    await h.login();
    const ev = await h.chat('이번 주 내 돈 흐름 정리해줘');
    expect(requests).toHaveLength(2);
    for (const r of requests) {
      expect(r.body).not.toContain('438080');
      expect(r.body).not.toContain('840300');
      expect(r.body).not.toContain('신한카드');
    }
    expect(answerText(ev)).toContain('438080원');
  });

  it('보유 종목은 D1 에 평문으로 남지 않고 LLM 에도 평단·수량 원값이 가지 않는다', async () => {
    const { ai, requests } = fakeAi([{ tool_calls: [{ name: 'holdings', arguments: {} }] }, { response: '평단 {{v:avg_2}}원 기준이에요.' }]);
    const h = await createHarness({ now: NOW, env: { APP_MODE: 'demo', AI: ai } });
    await h.login();
    await h.request('POST', '/api/holdings', { code: '000660', name: 'SK하이닉스', qty: 37, avg: 154321 });
    const row = h.db.get<{ payload: string }>('SELECT payload FROM holdings');
    expect(row.payload).not.toContain('154321');
    expect(row.payload).not.toContain('하이닉스');
    await h.chat('요즘 내가 가진 것들 상태');
    for (const r of requests) {
      expect(r.body).not.toContain('154321');
      expect(r.body).not.toContain('SK하이닉스');
    }
  });
});

describe('예산 가드', () => {
  it('뉴런 80%에 닿으면 절약 모드: LLM 을 부르지 않고 규칙 안내로 답한다', async () => {
    const { ai, requests } = fakeAi([]);
    const h = await createHarness({ now: NOW, env: { APP_MODE: 'demo', AI: ai, NEURON_DAILY_LIMIT: '1000' } });
    await h.login();
    h.db.raw.prepare(`INSERT INTO usage_daily (day, neurons) VALUES (?, 800)`).run(kstDay(NOW));
    const ev = await h.chat('요즘 어떻게 지내야 할지 모르겠어');
    expect(ev.find((e) => e.type === 'budget')).toMatchObject({ saving: true });
    expect(requests).toHaveLength(0);
    expect(answerText(ev)).toContain('절약 모드');
  });
});

describe('MorningBrief 내보내기 읽기(운영 모드)', () => {
  it('암호문을 복호화하고, 오늘 것이 아니면 확인 필요로 답한다', async () => {
    const key = new Uint8Array(32);
    crypto.getRandomValues(key);
    const shareKey = bytesToBase64(key);
    const file = {
      schema: 'rang-export.v1',
      generated_at: '2026-12-14T22:15:00Z',
      services: [
        { key: 'jarvis', state: 'ok', digest: { date: '2026-12-15', headline: '3°~7° 맑음', lines: [], metrics: [{ label: '최저', value: 3, unit: '°' }, { label: '최고', value: 7, unit: '°' }] } },
        { key: 'fixedcost', state: 'ok', digest: { date: '2026-12-14', headline: '어제 것', lines: [], metrics: [] } },
      ],
    };
    const payload = await encryptSecret({ current: shareKey }, JSON.stringify(file), 'rang-export');
    const fm = mockFetch((call) => {
      expect(call.url).toContain('/contents/rang/latest.json.enc?ref=state');
      expect(call.headers.authorization).toBe('Bearer test-read-token');
      return new Response(payload);
    });
    const h = await createHarness({ now: NOW, fetch: fm.fn, env: { RANG_READ_TOKEN: 'test-read-token', RANG_SHARE_KEY: shareKey } });
    await h.login();
    expect(answerText(await h.chat('오늘 날씨 어때'))).toContain('3°~7°');
    const fc = answerText(await h.chat('고정비 알려줘'));
    expect(fc).toContain('확인이 필요');
    expect(fc).not.toContain('어제 것');
  });
  it.each([
    ['-5°~3° ☀️ 우산 필요 없음', 0, false],
    ['-3°~2° ☂️ 우산 챙기기', 60, true],
  ])('우산 안내는 대화·콘솔·오늘 계획이 모두 같다: %s', async (headline, rain, need) => {
    const key = new Uint8Array(32);
    crypto.getRandomValues(key);
    const shareKey = bytesToBase64(key);
    // 5분 캐시가 앞 시험의 자료를 돌려주지 않게 날을 다르게 둔다
    const day = need ? '2027-02-02' : '2027-02-01';
    const file = { schema: 'rang-export.v1', generated_at: `${day}T07:03:00+09:00`, services: [{ key: 'jarvis', state: 'ok', digest: { date: day, headline, lines: ['👕 두꺼운 패딩·목도리'], metrics: [{ label: '최저', value: -5, unit: '°' }, { label: '최고', value: 3, unit: '°' }, { label: '강수확률', value: rain, unit: '%' }] } }] };
    const payload = await encryptSecret({ current: shareKey }, JSON.stringify(file), 'rang-export');
    const h = await createHarness({ now: new Date(`${day}T10:00:00+09:00`), fetch: mockFetch(() => new Response(payload)).fn, env: { RANG_READ_TOKEN: 'test-read-token', RANG_SHARE_KEY: shareKey } });
    await h.login();
    const chat = answerText(await h.chat('오늘 날씨 알려 줘'));
    expect(chat).toContain(`강수확률 ${rain}%`);
    expect(chat.includes('우산 챙기세요')).toBe(need);
    expect(chat.includes('우산은 없어도 돼요')).toBe(!need);
    const readouts = JSON.stringify(await (await h.request('GET', '/api/readouts')).json());
    expect(readouts.includes('-5°/3° 우산')).toBe(need);
    expect(answerText(await h.chat('오늘 할 일 정리해 줘')).includes('우산 챙기기(오늘 비 예보)')).toBe(need);
  });
  it('연결 전이면 지어내지 않고 이유를 말한다', async () => {
    const h = await createHarness({ now: NOW });
    await h.login();
    expect(answerText(await h.chat('오늘 브리핑'))).toContain('설정되지 않았어요');
    void json;
  });
});

describe('기억 API', () => {
  it('계좌번호·비밀번호는 저장을 거부, 삭제는 완전 삭제', async () => {
    const h = await createHarness();
    await h.login();
    expect((await h.request('POST', '/api/memory', { kind: 'fact', text: '내 계좌 1002-123-456789' })).status).toBe(400);
    expect((await h.request('POST', '/api/memory', { kind: 'fact', text: '은행 비밀번호는 1234' })).status).toBe(400);
    const created = (await (await h.request('POST', '/api/memory', { kind: 'preference', text: '커피는 디카페인' })).json()) as { data: { id: string } };
    expect((await h.request('DELETE', `/api/memory/${created.data.id}`)).status).toBe(200);
    expect(h.db.count('memories')).toBe(0);
  });
});

describe('카카오 연결 콜백', () => {
  const tokenFetch = mockFetch((call) =>
    call.url.startsWith('https://kauth.kakao.com/oauth/token')
      ? json({ access_token: 'a', expires_in: 3600, refresh_token: 'r', refresh_token_expires_in: 86400 })
      : json({}, 404),
  );
  const env = { KAKAO_REST_API_KEY: 'test-rest', KAKAO_CLIENT_SECRET: 'test-secret' };

  it('연결 시작은 로그인이 필요하다', async () => {
    const h = await createHarness({ now: NOW, env });
    expect((await h.request('GET', '/api/kakao/connect')).status).toBe(401);
  });
  it('콜백은 세션 쿠키 없이(카카오에서 돌아오는 교차 사이트 이동) state 로만 통과하고, state 는 1회용이다', async () => {
    const h = await createHarness({ now: NOW, env, fetch: tokenFetch.fn });
    await h.login();
    const go = await h.request('GET', '/api/kakao/connect');
    const state = new URL(go.headers.get('location') ?? '').searchParams.get('state') ?? '';
    expect(state.length).toBeGreaterThan(10);
    const noSession = { Cookie: '' };
    const bad = await h.request('GET', `/api/kakao/callback?code=c&state=wrong`, undefined, noSession);
    expect(bad.status).not.toBe(302);
    expect(bad.status).not.toBe(401);
    const ok = await h.request('GET', `/api/kakao/callback?code=c&state=${state}`, undefined, noSession);
    expect(ok.status).toBe(302);
    expect(ok.headers.get('location')).toBe('/settings');
    const again = await h.request('GET', `/api/kakao/callback?code=c&state=${state}`, undefined, noSession);
    expect(again.status).not.toBe(302);
    const st = (await (await h.request('GET', '/api/kakao/status')).json()) as { data: { connected: boolean } };
    expect(st.data.connected).toBe(true);
  });
});
