// 이미 다른 카톡으로 오는 내용인가(D-84). 모닝브리핑과 HQ 가 직접 보내는 것을 랭이 한 번 더 보내지 않는다.
//   모닝브리핑(07:03): 날씨 · 고정비 · 증시 · 청약, 그리고 그 자료가 안 왔다는 표시
//   HQ(08:00 보고 · 큰 장애 즉시): 자동화 상태 · 장애 · 토큰 만료
// 겹치는 내용도 앱 안(알림·오늘 화면·대화)에는 그대로 남는다. 밖으로 보내는 것만 막는다.
import type { Via } from '../../../shared/alerts';

/** 오늘 모닝브리핑이 나가면서 "아직 안 옴"으로 이미 알린 누락(change_events.ref 에 적는다) */
export const TOLD_BY_BRIEF = 'told_by_brief';

export function coveredBy(c: { source: string; kind: string; title: string; ref?: string | null }): Via | null {
  if (c.source === 'fixedcost' || c.source === 'market' || c.source === 'cheongyak') return 'brief';
  // 모닝브리핑 자체가 안 돌았으면 아무 카톡도 없으므로 랭이 알린다
  if (c.source === 'brief') return c.ref === TOLD_BY_BRIEF ? 'brief' : null;
  // HQ 를 읽지 못하거나 HQ 의 카카오 연결이 끊긴 것은 HQ 가 스스로 알릴 수 없다
  if (c.source === 'hq') return c.kind === 'integration_error' || c.title.includes('카카오 재연결 필요') ? null : 'hq';
  return null;
}
