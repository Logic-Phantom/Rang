// "나에게 알리기" 한 곳: notifications 기록 → 페이로드 없는 웹 푸시 → 카카오 나에게 보내기.
// 리마인더·루틴·변화 감지·실행 결과가 모두 이 함수를 쓴다(채널을 새로 만들지 않는다). 남에게 보내는 경로는 없다(A4).
import { DEFAULT_NOTIFY_PREFS, type NotifyPrefsDto } from '../../../shared/types';
import { sendPushAll } from '../agenda/webpush';
import { sendKakaoToMe } from '../connectors/kakao';
import type { AppDeps, Env } from '../env';
import { run } from '../lib/db';
import { getSetting, putSetting } from '../lib/kv';
import { kstParts } from '../lib/time';
import { newId } from '../lib/time';

export const NOTIFY_PREFS_KEY = 'notify.prefs';

export async function getNotifyPrefs(env: Env): Promise<NotifyPrefsDto> {
  const saved = await getSetting<Partial<NotifyPrefsDto>>(env.DB, NOTIFY_PREFS_KEY, {});
  return { ...DEFAULT_NOTIFY_PREFS, ...saved, categories: { ...DEFAULT_NOTIFY_PREFS.categories, ...(saved.categories ?? {}) } };
}

export type NotifyPrefsPatch = Omit<Partial<NotifyPrefsDto>, 'categories'> & { categories?: Partial<NotifyPrefsDto['categories']> };
export async function putNotifyPrefs(env: Env, now: Date, patch: NotifyPrefsPatch): Promise<NotifyPrefsDto> {
  const cur = await getNotifyPrefs(env);
  const next: NotifyPrefsDto = { ...cur, ...patch, categories: { ...cur.categories, ...(patch.categories ?? {}) } };
  await putSetting(env.DB, NOTIFY_PREFS_KEY, next, now);
  return next;
}

/** 조용한 시간(KST)인지. start > end 면 자정을 넘긴다(예: 23~7) */
export function isQuietHour(now: Date, prefs: Pick<NotifyPrefsDto, 'quietEnabled' | 'quietStart' | 'quietEnd'>): boolean {
  if (!prefs.quietEnabled || prefs.quietStart === prefs.quietEnd) return false;
  const h = kstParts(now).h;
  return prefs.quietStart < prefs.quietEnd ? h >= prefs.quietStart && h < prefs.quietEnd : h >= prefs.quietStart || h < prefs.quietEnd;
}

export interface Delivery {
  pushed: number;
  kakao: boolean;
}

/** 나에게 한 건 보낸다. 실패해도 예외를 던지지 않는다(다른 기능으로 장애가 번지지 않게). */
export async function notifyMe(env: Env, deps: AppDeps, body: string, path = '/tasks'): Promise<Delivery> {
  const now = deps.now();
  try {
    await run(env.DB, `INSERT INTO notifications (id, body, url, created_at) VALUES (?,?,?,?)`, newId('ntf'), body.slice(0, 500), path, now.toISOString());
  } catch (err) {
    console.error('notify_record_failed', (err as Error).message);
  }
  const pushed = await sendPushAll(env, deps).catch(() => 0);
  const kakao = await sendKakaoToMe(env, deps, body, env.PUBLIC_BASE_URL ? `${env.PUBLIC_BASE_URL}${path}` : null).catch(() => false);
  return { pushed, kakao };
}
