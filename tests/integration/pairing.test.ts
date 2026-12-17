// 기기 연결(QR) 통합 시험: QR 로그인(login)·휴대폰으로 이어서(handoff)·모든 기기 로그아웃.
// 기기 두 대를 흉내 내려고 같은 앱·DB 위에 쿠키를 따로 가진 클라이언트를 만든다.
import { BASE, TEST_PASSWORD, createHarness } from '../helpers/harness';
import { PAIR_START_LIMIT, uaSummary } from '../../worker/src/routes/pair';

type H = Awaited<ReturnType<typeof createHarness>>;

function device(
  h: H,
  ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36',
  ip = '203.0.113.7',
) {
  let cookie = '';
  let csrf = '';
  const request = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await h.app.request(
      `${BASE}${path}`,
      {
        method,
        headers: {
          'user-agent': ua,
          'cf-connecting-ip': ip,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
          ...(csrf && method !== 'GET' ? { 'X-CSRF-Token': csrf } : {}),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      h.env,
    );
    const set = res.headers.get('set-cookie');
    if (set?.startsWith('rang_session=')) cookie = set.split(';')[0]!;
    return res;
  };
  return {
    request,
    get cookie() {
      return cookie;
    },
    setCsrf: (v: string) => (csrf = v),
    async login() {
      const res = await request('POST', '/api/auth/login', { password: TEST_PASSWORD, remember: true });
      csrf = ((await res.json()) as { data: { csrfToken: string } }).data.csrfToken;
      return res;
    },
  };
}

const data = async <T = Record<string, unknown>>(res: Response) => ((await res.json()) as { data: T }).data;

async function start(h: H, remember = false) {
  const requester = device(h);
  const res = await requester.request('POST', '/api/auth/pair/start', { remember });
  expect(res.status).toBe(200);
  const d = await data<{ id: string; pollSecret: string; url: string; expiresAt: string }>(res);
  return { requester, ...d };
}

describe('QR로 로그인', () => {
  it('start → 승인 전 poll 은 pending, 세션 없이 approve 401, CSRF 없이 403', async () => {
    const h = await createHarness();
    const { requester, id, pollSecret, url, expiresAt } = await start(h);
    expect(url).toBe(`${BASE}/pair?c=${id}`);
    expect(new Date(expiresAt).getTime() - h.clock.now.getTime()).toBe(120_000);
    expect(url).not.toContain(pollSecret); // QR 에는 공개 ID 만
    const poll = await requester.request('POST', '/api/auth/pair/poll', { id, pollSecret });
    expect(await data(poll)).toEqual({ status: 'pending' });
    expect(poll.headers.get('set-cookie')).toBeNull();

    const stranger = device(h, 'x', '198.51.100.1');
    expect((await stranger.request('POST', `/api/pair/${id}/approve`)).status).toBe(401);
    expect((await stranger.request('GET', `/api/pair/${id}`)).status).toBe(401);

    const phone = device(
      h,
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
      '198.51.100.2',
    );
    await phone.login();
    phone.setCsrf('');
    expect((await phone.request('POST', `/api/pair/${id}/approve`)).status).toBe(403);
  });

  it('승인 후 poll 은 요청 기기에만 쿠키 발급, 두 번째 poll 은 실패(1회용), 스캔한 쪽은 세션을 받지 않는다', async () => {
    const h = await createHarness();
    const { requester, id, pollSecret } = await start(h, true);
    const phone = device(h, 'iPhone Safari', '198.51.100.2');
    await phone.login();
    const phoneCookie = phone.cookie;

    const info = await data<{ device: string; secondsLeft: number; status: string }>(
      await phone.request('GET', `/api/pair/${id}`),
    );
    expect(info).toMatchObject({ device: 'Chrome · Windows', secondsLeft: 120, status: 'pending' });
    expect(JSON.stringify(info)).not.toContain('203.0.113.7'); // IP 원문은 주지 않는다

    const ok = await phone.request('POST', `/api/pair/${id}/approve`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('set-cookie')).toBeNull();
    expect(phone.cookie).toBe(phoneCookie);

    const first = await requester.request('POST', '/api/auth/pair/poll', { id, pollSecret });
    expect(first.status).toBe(200);
    const fd = await data<{ status: string; csrfToken: string }>(first);
    expect(fd.status).toBe('approved');
    const set = first.headers.get('set-cookie') ?? '';
    expect(set).toMatch(/^rang_session=/);
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=Strict/i);
    expect(set).toMatch(/Max-Age=7776000/); // "로그인 유지" → persistent
    const session = await data<{ authenticated: boolean }>(await requester.request('GET', '/api/auth/session'));
    expect(session.authenticated).toBe(true);

    const again = await device(h).request('POST', '/api/auth/pair/poll', { id, pollSecret });
    expect(again.status).toBe(410);
    expect(again.headers.get('set-cookie')).toBeNull();

    // 감사 기록: 비밀은 남지 않는다
    const audits = h.db.raw
      .prepare(`SELECT action, target, detail FROM audit_log WHERE action LIKE 'auth.pair_%' ORDER BY id`)
      .all() as { action: string; target: string; detail: string }[];
    expect(audits.map((a) => a.action)).toEqual(['auth.pair_start', 'auth.pair_approve', 'auth.pair_login']);
    expect(JSON.stringify(audits)).not.toContain(pollSecret);
    const row = h.db.raw.prepare(`SELECT * FROM pairings WHERE id = ?`).get(id) as Record<string, unknown>;
    expect(JSON.stringify(row)).not.toContain(pollSecret);
    expect(row.status).toBe('consumed');
  });

  it('틀린 pollSecret 은 실패하고 쿠키가 없다', async () => {
    const h = await createHarness();
    const { id, pollSecret } = await start(h);
    const phone = device(h, 'p', '198.51.100.2');
    await phone.login();
    await phone.request('POST', `/api/pair/${id}/approve`);
    const bad = await device(h, 'evil', '198.51.100.9').request('POST', '/api/auth/pair/poll', {
      id,
      pollSecret: pollSecret.slice(0, -2) + 'xx',
    });
    expect(bad.status).toBe(404);
    expect(bad.headers.get('set-cookie')).toBeNull();
  });

  it('120초가 지나면 expired: poll 도 승인도 안 된다', async () => {
    const h = await createHarness();
    const { requester, id, pollSecret } = await start(h);
    const phone = device(h, 'p', '198.51.100.2');
    await phone.login();
    h.clock.now = new Date(h.clock.now.getTime() + 120_000);
    expect((await phone.request('POST', `/api/pair/${id}/approve`)).status).toBe(409);
    const poll = await requester.request('POST', '/api/auth/pair/poll', { id, pollSecret });
    expect(await data(poll)).toEqual({ status: 'expired' });
    expect(poll.headers.get('set-cookie')).toBeNull();
  });

  it('승인 뒤라도 만료 전에 가져가지 않으면 세션을 받지 못한다', async () => {
    const h = await createHarness();
    const { requester, id, pollSecret } = await start(h);
    const phone = device(h, 'p', '198.51.100.2');
    await phone.login();
    await phone.request('POST', `/api/pair/${id}/approve`);
    h.clock.now = new Date(h.clock.now.getTime() + 121_000);
    const poll = await requester.request('POST', '/api/auth/pair/poll', { id, pollSecret });
    expect(await data(poll)).toEqual({ status: 'expired' });
    expect(poll.headers.get('set-cookie')).toBeNull();
  });

  it('deny 후 poll 은 실패(denied), 이후 승인도 불가', async () => {
    const h = await createHarness();
    const { requester, id, pollSecret } = await start(h);
    const phone = device(h, 'p', '198.51.100.2');
    await phone.login();
    expect((await phone.request('POST', `/api/pair/${id}/deny`)).status).toBe(200);
    const poll = await requester.request('POST', '/api/auth/pair/poll', { id, pollSecret });
    expect(await data(poll)).toEqual({ status: 'denied' });
    expect(poll.headers.get('set-cookie')).toBeNull();
    expect((await phone.request('POST', `/api/pair/${id}/approve`)).status).toBe(409);
  });

  it(`시작 요청은 IP당 15분 ${PAIR_START_LIMIT}회, 넘으면 429`, async () => {
    const h = await createHarness();
    const d = device(h);
    for (let i = 0; i < PAIR_START_LIMIT; i++)
      expect((await d.request('POST', '/api/auth/pair/start', {})).status).toBe(200);
    expect((await d.request('POST', '/api/auth/pair/start', {})).status).toBe(429);
    // 다른 IP 는 영향 없음, 비밀번호 로그인 횟수와도 섞이지 않는다
    expect((await device(h, 'x', '198.51.100.3').request('POST', '/api/auth/pair/start', {})).status).toBe(200);
    expect((await d.login()).status).toBe(200);
  });

  it('만료된 행은 다음 시작 요청 때 지운다', async () => {
    const h = await createHarness();
    const { id } = await start(h);
    h.clock.now = new Date(h.clock.now.getTime() + 121_000);
    await start(h);
    expect(h.db.raw.prepare(`SELECT COUNT(*) AS n FROM pairings WHERE id = ?`).get(id)).toEqual({ n: 0 });
  });
});

describe('휴대폰으로 이어서', () => {
  async function handoff(h: H) {
    const pc = device(h);
    await pc.login();
    const res = await pc.request('POST', '/api/pair/handoff');
    expect(res.status).toBe(200);
    const d = await data<{ id: string; url: string; expiresAt: string }>(res);
    const [cid, secret] = new URL(d.url).hash.slice(1).split('.');
    return { pc, ...d, cid: cid!, secret: secret! };
  }

  it('세션 없이 만들면 401, CSRF 없이 403', async () => {
    const h = await createHarness();
    expect((await device(h).request('POST', '/api/pair/handoff')).status).toBe(401);
    const pc = device(h);
    await pc.login();
    pc.setCsrf('');
    expect((await pc.request('POST', '/api/pair/handoff')).status).toBe(403);
  });

  it('비밀은 프래그먼트(#)에만, claim 성공 시 비persistent 세션, 재사용 실패', async () => {
    const h = await createHarness();
    const { id, url, cid, secret, expiresAt } = await handoff(h);
    expect(url.startsWith(`${BASE}/pair/claim#`)).toBe(true);
    expect(new URL(url).search).toBe('');
    expect(cid).toBe(id);
    expect(new Date(expiresAt).getTime() - h.clock.now.getTime()).toBe(60_000);

    const phone = device(h, 'Android Chrome', '198.51.100.5');
    const res = await phone.request('POST', '/api/auth/pair/claim', { id, secret });
    expect(res.status).toBe(200);
    const set = res.headers.get('set-cookie') ?? '';
    expect(set).toMatch(/^rang_session=/);
    expect(set).toMatch(/Max-Age=43200/); // 12시간
    expect(set).toMatch(/SameSite=Strict/i);
    const row = h.db.raw
      .prepare(`SELECT s.persistent FROM sessions s ORDER BY created_at DESC, rowid DESC LIMIT 1`)
      .get() as { persistent: number };
    expect(row.persistent).toBe(0);
    expect(
      (await data<{ authenticated: boolean }>(await phone.request('GET', '/api/auth/session'))).authenticated,
    ).toBe(true);

    const again = await device(h, 'b', '198.51.100.6').request('POST', '/api/auth/pair/claim', { id, secret });
    expect(again.status).toBe(410);
    expect(again.headers.get('set-cookie')).toBeNull();
  });

  it('틀린 비밀·60초 만료·cancel 후에는 실패, 콘솔은 사용 여부를 볼 수 있다', async () => {
    const h = await createHarness();
    const a = await handoff(h);
    expect(
      (await device(h).request('POST', '/api/auth/pair/claim', { id: a.id, secret: a.secret.slice(0, -2) + 'zz' }))
        .status,
    ).toBe(410);

    h.clock.now = new Date(h.clock.now.getTime() + 60_000);
    expect((await device(h).request('POST', '/api/auth/pair/claim', { id: a.id, secret: a.secret })).status).toBe(410);
    expect((await data<{ status: string }>(await a.pc.request('GET', `/api/pair/${a.id}`))).status).toBe('expired');

    const b = await handoff(h);
    expect((await data<{ cancelled: boolean }>(await b.pc.request('POST', `/api/pair/${b.id}/cancel`))).cancelled).toBe(
      true,
    );
    expect((await device(h).request('POST', '/api/auth/pair/claim', { id: b.id, secret: b.secret })).status).toBe(410);

    const c = await handoff(h);
    await device(h, 'phone', '198.51.100.8').request('POST', '/api/auth/pair/claim', { id: c.id, secret: c.secret });
    expect((await data<{ status: string }>(await c.pc.request('GET', `/api/pair/${c.id}`))).status).toBe('consumed');
  });

  it('이어받기 ID 로는 로그인 승인이 되지 않는다', async () => {
    const h = await createHarness();
    const { pc, id } = await handoff(h);
    expect((await pc.request('POST', `/api/pair/${id}/approve`)).status).toBe(409);
  });
});

describe('모든 기기 로그아웃', () => {
  it('대기 중인 QR 로그인·이어받기 요청도 쓸 수 없게 된다', async () => {
    const h = await createHarness();
    const { requester, id, pollSecret } = await start(h);
    const pc = device(h, 'pc', '198.51.100.2');
    await pc.login();
    await pc.request('POST', `/api/pair/${id}/approve`);
    const ho = await data<{ id: string; url: string }>(await pc.request('POST', '/api/pair/handoff'));
    const secret = new URL(ho.url).hash.split('.')[1]!;

    expect((await pc.request('POST', '/api/auth/logout-all')).status).toBe(200);

    const poll = await requester.request('POST', '/api/auth/pair/poll', { id, pollSecret });
    expect(await data(poll)).toEqual({ status: 'expired' });
    expect(poll.headers.get('set-cookie')).toBeNull();
    expect((await device(h).request('POST', '/api/auth/pair/claim', { id: ho.id, secret })).status).toBe(410);
  });
});

describe('기기 요약', () => {
  it('UA 원문 대신 브라우저 · OS 만', () => {
    expect(
      uaSummary(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      ),
    ).toBe('Safari · iPhone');
    expect(
      uaSummary(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0',
      ),
    ).toBe('Edge · Windows');
    expect(uaSummary('Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36')).toBe(
      'Chrome · Android',
    );
    expect(uaSummary('')).toBe('');
  });
});
