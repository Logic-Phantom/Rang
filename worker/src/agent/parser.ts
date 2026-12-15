// 규칙 기반 의도 파서. 자주 쓰는 요청은 LLM 없이 바로 처리한다(비용 0, 가장 빠름, LLM 한도가 끝나도 동작).
import { blockedReason } from './policy';
import { parseWhen } from './timeparse';
import { reminderMessage } from './tools/registry';

export type Parsed =
  | { kind: 'tool'; tool: string; args: Record<string, unknown>; intent: string }
  | { kind: 'blocked'; reason: string; intent: 'blocked' }
  | { kind: 'none' };

const RULES: { intent: string; tool: string; re: RegExp; args?: (text: string) => Record<string, unknown> | null }[] = [
  { intent: 'help', tool: 'help', re: /(뭐\s*할\s*수\s*있|할\s*수\s*있는\s*(거|것|일)|도움말|사용법|뭘\s*할\s*수)/ },
  { intent: 'memory_recall', tool: 'memory_recall', re: /(내가\s*(전에|예전에)?.{0,20}(뭐라고|말했|기억)|기억\s*(나|해\s*둔|한\s*거)|뭐\s*기억)/ },
  { intent: 'calendar', tool: 'calendar_create', re: /(일정|약속|캘린더).{0,10}(잡아|등록|추가|넣어|만들어)/, args: (t) => ({ title: t.replace(/(일정|약속|캘린더).{0,10}(잡아|등록|추가|넣어|만들어).*$/, '').trim() || '일정', when: t }) },
  { intent: 'handoff', tool: 'handoff', re: /(해지|해약|탈퇴|구독\s*취소|예매|구매|주문|가입).{0,8}(하고\s*싶|해\s*줘|해줘|할래|하려|방법|어떻게)/, args: (t) => ({ topic: t }) },
  { intent: 'call', tool: 'call_script', re: /전화\s*(해|걸어|좀)/, args: (t) => ({ who: /([가-힣A-Za-z]+?)(에|한테|에게)\s/.exec(t)?.[1] ?? '상대방', purpose: t.replace(/전화.*$/, '').trim() || t }) },
  {
    intent: 'rerun',
    tool: 'workflow_rerun',
    re: /(다시\s*(돌려|실행|돌리)|재실행)/,
    args: (t) => {
      const known: Record<string, RegExp> = { chiply: /칩플리|chiply/i, morningbrief: /아침\s*브리핑|모닝\s*브리프|morningbrief/i, jarvis: /자비스|jarvis/i, fixedcost: /고정비/i, cheongyak: /청약/i };
      const key = Object.entries(known).find(([, re]) => re.test(t))?.[0];
      return { key: key ?? t.split(/\s/)[0] ?? '' };
    },
  },
  {
    intent: 'research',
    tool: 'research',
    re: /https:\/\/\S+/,
    args: (t) => ({ url: /https:\/\/\S+/.exec(t)![0].replace(/[)>.,]+$/, ''), question: t.replace(/https:\/\/\S+/, '').trim() }),
  },
  { intent: 'hq', tool: 'hq_status', re: /(HQ|에이치큐|자동화\s*(상태|현황)|쇼츠|릴스|게시\s*(기록|됐|잘)|업로드\s*(됐|잘)|올라갔|운영\s*상태|장애)/i },
  { intent: 'holdings', tool: 'holdings', re: /(평단|보유\s*(종목|주식)|내\s*주식|수익률|손익|물렸|하이닉스|삼성전자|주가)/ },
  { intent: 'fixedcost', tool: 'fixed_cost', re: /(고정비|구독료|결제\s*예정|카드\s*값|카드값|나갈\s*돈|이번\s*달\s*(지출|돈))/ },
  { intent: 'cheongyak', tool: 'cheongyak', re: /청약/ },
  { intent: 'market', tool: 'market', re: /(SOX|반도체\s*(지수|어때)|나스닥|증시|미장|미국\s*시장|S&P)/i },
  { intent: 'weather', tool: 'weather', re: /(날씨|우산|비\s*(와|오|올)|기온|몇\s*도|옷\s*(뭐|어떻게)|추워|더워)/ },
  { intent: 'briefing', tool: 'briefing_today', re: /(오늘\s*브리핑|브리핑|뭐\s*챙겨|챙길\s*(거|것)|오늘\s*(뭐|어때|요약)|아침\s*요약)/ },
];

export function parseIntent(raw: string, now: Date): Parsed {
  const text = raw.trim();
  const blocked = blockedReason(text);
  if (blocked) return { kind: 'blocked', reason: blocked, intent: 'blocked' };

  // 기억해: ○○ — 저장하지 않고 확인 카드만
  const mem = /^(?:랭아?,?\s*)?기억\s*해\s*(?:줘|둬|두세요|주세요)?\s*[:：,]?\s*(.+)$/.exec(text);
  if (mem && mem[1]!.trim().length > 1) return { kind: 'tool', tool: 'memory_propose', args: { text: mem[1]!.trim() }, intent: 'memory_save' };

  // 예약 알림: "알려줘/알림/깨워" + 해석 가능한 시각
  if (/(알려\s*줘|알려\s*주세요|알림\s*(줘|해|맞춰)|리마인드|깨워\s*줘)/.test(text) && !/(일정|약속).{0,6}(잡아|등록)/.test(text)) {
    const when = parseWhen(text, now);
    if (when) return { kind: 'tool', tool: 'reminder', args: { when: when.phrase, message: reminderMessage(text, when.phrase) }, intent: 'reminder' };
  }

  for (const r of RULES) {
    if (!r.re.test(text)) continue;
    const args = r.args ? r.args(text) : {};
    if (args === null) continue;
    return { kind: 'tool', tool: r.tool, args, intent: r.intent };
  }
  return { kind: 'none' };
}
