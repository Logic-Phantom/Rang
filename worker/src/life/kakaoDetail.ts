// 카카오(외부 서버)에는 생활 정보의 분류와 건수만 보낸다. 이름·날짜·금액은 설정
// "카카오 알림에 상세 내용 넣기"(LifePrefs.kakaoDetail)를 켠 경우만 보낸다(D-45).
// 생활 정보가 섞일 수 있는 카톡은 모두 여기를 거친다: 알림 한 건·묶음(alerts/deliver), 모드 끝 요약(personal/modes), 계획 루틴(routines/actions).
import type { Env } from '../env';
import { getLifePrefs } from './store';

/** 알림 종류(alert_items.kind)와 계획 항목 종류(PlanItemDto.kind) → 카톡에 적을 분류 */
const LABEL: Record<string, string> = { life_due: '생활 마감', life_date: '기념일', price: '가격 알림' };

/** 설정이 꺼져 있으면 생활 항목을 분류마다 "생활 마감 2건 — 랭에서 확인" 한 줄로 합친다(첫 항목 자리). 설정을 못 읽으면 가린다 */
export async function lifeForKakao<T extends { kind: string; title: string }>(env: Env, items: T[]): Promise<T[]> {
  if (!items.some((i) => LABEL[i.kind])) return items;
  if (await getLifePrefs(env).then((p) => p.kakaoDetail, () => false)) return items;
  const seen = new Set<string>();
  return items.flatMap((i) => {
    const label = LABEL[i.kind];
    if (!label) return [i];
    if (seen.has(i.kind)) return [];
    seen.add(i.kind);
    return [{ ...i, title: `${label} ${items.filter((x) => x.kind === i.kind).length}건 — 랭에서 확인`, detail: null }];
  });
}
