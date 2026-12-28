// 랭 서비스 워커: 앱 껍데기만 캐시한다. /api 응답(개인 데이터)은 절대 캐시하지 않는다.
const SHELL = 'rang-shell-v4';
// 공유 받기(랭 4.0): 다른 앱에서 공유한 글자·링크를 잠깐 보관했다가 생활 화면이 한 번 읽고 지운다(파일은 받지 않음)
const SHARE = 'rang-share';
const SHELL_URLS = ['/', '/manifest.webmanifest', '/favicon.svg', '/favicon.ico', '/icons/icon-192.png', '/fonts/Pretendard-Light.subset.woff2', '/fonts/Pretendard-Medium.subset.woff2'];

// 배포 직후에는 새 파일이 아직 퍼지지 않아 스크립트 자리에 HTML(앱 껍데기)이 오기도 한다. 그것을 저장하면 검은 화면이 계속된다(D-80)
const isReal = (res) => res.ok && !(res.headers.get('content-type') || '').includes('text/html');
const RETRY_MS = [0, 1000, 3000];
async function hashed(request) {
  const hit = await caches.match(request);
  if (hit && isReal(hit)) return hit;
  let res = await fetch(request);
  for (const ms of RETRY_MS) {
    if (isReal(res)) break;
    if (ms) await new Promise((r) => setTimeout(r, ms));
    res = await fetch(request.url, { cache: 'reload' }); // 브라우저에 잘못 저장된 것도 새로 받은 것으로 바꾼다
  }
  if (!isReal(res)) return new Response('', { status: 503, headers: { 'cache-control': 'no-store' } });
  const copy = res.clone();
  caches.open(SHELL).then((c) => c.put(request, copy));
  return res;
}

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_URLS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== SHARE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // 공유 대상: POST /share-target → 글자만 보관 → /life?shared=1 로 이동(사용자가 확인해야 Inbox 에 들어간다)
  if (e.request.method === 'POST' && url.origin === location.origin && url.pathname === '/share-target') {
    e.respondWith(
      (async () => {
        try {
          const form = await e.request.formData();
          const pick = (k) => String(form.get(k) || '').slice(0, 20000);
          const body = JSON.stringify({ title: pick('title'), text: pick('text'), url: pick('url'), at: Date.now() });
          const c = await caches.open(SHARE);
          await c.put('/__share', new Response(body, { headers: { 'content-type': 'application/json' } }));
        } catch {
          /* 읽지 못하면 빈 화면으로 */
        }
        return Response.redirect('/life?shared=1', 303);
      })(),
    );
    return;
  }
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  // MCP 연결 승인 화면은 서버가 그린다. 끊겼을 때 앱 껍데기로 바꾸지 않는다
  if (url.pathname === '/authorize') return;
  // 화면 이동: 네트워크 우선, 끊기면 껍데기
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).catch(() => caches.match('/')));
    return;
  }
  // 해시가 붙은 정적 파일: 캐시 우선
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/fonts/') || url.pathname.startsWith('/icons/')) {
    e.respondWith(hashed(e.request));
  }
});

// 내용 없는 푸시 → 대기 중인 알림을 가져와 보여 준다
self.addEventListener('push', (e) => {
  e.waitUntil(
    fetch('/api/push/pending', { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        const items = body && body.ok && Array.isArray(body.data) ? body.data : [];
        if (items.length === 0) return self.registration.showNotification('랭', { body: '새 알림이 있어요. 눌러서 확인하세요.', icon: '/icons/icon-192.png', tag: 'rang' });
        return Promise.all(
          items.map((n) => self.registration.showNotification('랭', { body: n.body, icon: '/icons/icon-192.png', tag: n.id, data: { url: n.url || '/' } })),
        );
      })
      .catch(() => self.registration.showNotification('랭', { body: '새 알림이 있어요.', icon: '/icons/icon-192.png', tag: 'rang' })),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((list) => {
      for (const c of list) if ('focus' in c) return c.navigate(url).then((w) => w && w.focus());
      return self.clients.openWindow(url);
    }),
  );
});
