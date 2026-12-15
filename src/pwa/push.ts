// 웹 푸시 구독. 서버는 내용 없는 푸시만 보내고(암호화 페이로드 생략), 서비스 워커가 /api/push/pending 으로 내용을 가져온다.
import { api } from '@/lib/api';

const b64ToBytes = (b64: string) => {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

async function registration() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;
  return navigator.serviceWorker.ready;
}

export async function pushState(): Promise<string> {
  const reg = await registration();
  if (!reg) return '이 브라우저는 지원하지 않음';
  if (Notification.permission === 'denied') return '브라우저에서 차단됨';
  const sub = await reg.pushManager.getSubscription();
  return sub ? '켜짐' : '꺼짐';
}

export async function subscribePush(): Promise<string> {
  const reg = await registration();
  if (!reg) return '이 브라우저는 지원하지 않음';
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return '권한 거부됨';
  const { publicKey } = await api<{ publicKey: string }>('/api/push/key');
  if (!publicKey) return '서버에 VAPID 키가 없음';
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
  await api('/api/push/subscribe', { method: 'POST', body: sub.toJSON() });
  return '켜짐';
}

export async function unsubscribePush(): Promise<string> {
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } });
    await sub.unsubscribe();
  }
  return '꺼짐';
}

export function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('sw_register_failed', e));
  });
}
