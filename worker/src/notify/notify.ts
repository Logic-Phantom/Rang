// "나에게 알리기" 한 곳: notifications 기록 → 페이로드 없는 웹 푸시 → 카카오 나에게 보내기.
// 리마인더·루틴·변화 감지·실행 결과가 모두 이 함수를 쓴다(채널을 새로 만들지 않는다). 남에게 보내는 경로는 없다(A4).
import { modePolicy } from '../personal/modes';
import { logSafe } from '../privacy/policy';
import { DEFAULT_NOTIFY_PREFS, type NotifyPrefsDto } from '../../../shared/types';
import { sendPushAll } from '../agenda/webpush';
import { sendKakaoToMe } from '../connectors/kakao';
import type { KakaoItem } from './kakaoText';
import type { AppDeps, Env } from '../env';
import { run } from '../lib/db';
import { getSetting, putSetting } from '../lib/kv';
import { kstParts } from '../lib/time';
import { newId } from '../lib/time';
import { featureOn } from '../lib/features';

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
  /** 제공자가 접수한 웹 푸시 수(기기 수신은 아님) */
  pushed: number;
  /** 카카오가 접수함(수신 확인 아님) */
  kakao: boolean;
  /** notifications 행 id(실제 수신은 delivered_at) */
  id?: string;
}

/** 나에게 한 건 보낸다. 실패해도 예외를 던지지 않는다(다른 기능으로 장애가 번지지 않게). kakaoBody: 카톡에는 body 대신 이것으로 보낸다 */
export async function notifyMe(env: Env, deps: AppDeps, body: string, path = '/tasks', kakaoBody?: string | KakaoItem[]): Promise<Delivery> {
  const now = deps.now();
  const id = newId('ntf');
  // 랭 5.0(R50-04): 프라이버시 모드면 잠금 화면·카톡에 내용이 보이지 않게 가린다(내용은 랭 안에서 확인)
  if ((await modePolicy(env, now)).maskNotify) {
    body = '새 알림이 있어요(프라이버시 모드 — 랭에서 확인)';
    kakaoBody = undefined;
  }
  try {
    await run(env.DB, `INSERT INTO notifications (id, body, url, created_at) VALUES (?,?,?,?)`, id, body.slice(0, 500), path, now.toISOString());
  } catch (err) {
    console.error('notify_record_failed', logSafe((err as Error)?.message ?? String(err)));
  }
  let pushErr = '';
  const pushed = await sendPushAll(env, deps).catch((e) => {
    pushErr = `push: ${(e as Error).message}`;
    return 0;
  });
  let kakaoErr = '';
  const kakao = await sendKakaoToMe(env, deps, kakaoBody ?? body, env.PUBLIC_BASE_URL ? `${env.PUBLIC_BASE_URL}${path}` : null).catch((e) => {
    kakaoErr = `kakao: ${(e as Error).message}`;
    return false;
  });
  // 랭 4.1: 발송 요청(행) → 제공자 접수(이 열) → 실제 수신(기기가 내용을 가져간 delivered_at)을 따로 남긴다
  if (await featureOn(env.DB, 'verify'))
    await run(env.DB, `UPDATE notifications SET push_accepted = ?, kakao_accepted = ?, error = ? WHERE id = ?`, pushed, kakao ? 1 : 0, [pushErr, kakaoErr].filter(Boolean).join(' / ').slice(0, 200) || null, id).catch(() => undefined);
  return { pushed, kakao, id };
}
