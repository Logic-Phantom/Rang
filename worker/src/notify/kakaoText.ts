// 카카오 "나에게 보내기" 본문 다듬기. 카카오 텍스트 템플릿은 200자까지라, 앱 알림 원문을
// 그대로 자르면 한 줄로 이어지다 중간에서 끊긴다. 보내기 직전에 "제목 한 줄 + 핵심 몇 줄"로 바꾼다.
// 원문(notifications.body)은 그대로 두고 카톡 문구만 바꾼다. 내용을 지어내지 않고 순서·줄바꿈·생략만 한다.

export const KAKAO_TEXT_LIMIT = 200;
const LINE_MAX = 64; // 휴대폰 말풍선 두세 줄을 넘지 않게
const MAX_ITEMS = 4;

interface Shaped {
  title: string;
  lead?: string;
  items: string[];
  numbered?: boolean;
  /** 문장을 나눈 것이라 글머리표 없이 줄만 바꾼다 */
  plain?: boolean;
}

/** 마크다운·군더더기 공백 걷기 */
function clean(s: string): string {
  return s
    .replace(/\*\*|__|`/g, '')
    .replace(/^#+\s*/gm, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function clip(s: string, max = LINE_MAX): string {
  const t = s.trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

/** 문장 단위로 나누기(한국어 "~요." "~다." 와 마침표·물음표) */
function sentences(s: string): string[] {
  return clean(s)
    .split(/(?<=[.!?…])\s+|\n+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/** "[가장 중요한 일]" 처럼 칸이 나뉜 긴 요약(루틴 브리핑 등) */
function shapeDigest(raw: string): Shaped {
  const lines = raw.split(/\r?\n/).map((l) => clean(l));
  const first = lines.shift() ?? '';
  const m = /^([^:]{1,24}):\s*(.*)$/.exec(first);
  const title = m ? m[1]! : '알림';
  const lead = m ? m[2] : first;
  // 칸별 항목 모으기. "— 없음" 과 데이터 상태 칸은 버린다
  const sections: { name: string; items: string[] }[] = [];
  for (const l of lines) {
    if (!l) continue;
    const h = /^\[(.+)\]$/.exec(l);
    if (h) sections.push({ name: h[1]!, items: [] });
    else if (sections.length) {
      // 항목 뒤 " · 설명" 은 빼고 핵심만
      const item = l.replace(/^(—|-|·|•|\d+\.)\s*/, '').split(/\s+·\s+/)[0]!.replace(/\[[^\]]+\]\s*/g, '').trim();
      if (item && item !== '없음') sections[sections.length - 1]!.items.push(item);
    }
  }
  const useful = sections.filter((s) => s.items.length && !/데이터 상태/.test(s.name));
  const top = useful[0];
  // 첫 칸(대개 "가장 중요한 일")만 보낸다. 나머지 칸 개수는 첫 줄 요약에 이미 있다
  return { title, lead: lead || undefined, items: top ? top.items : [], numbered: top ? /중요/.test(top.name) : false };
}

function shape(raw: string, hint?: string): Shaped {
  const text = raw.trim();
  if (/\n\s*\[[^\]]+\]\s*\n/.test(`\n${text}\n`)) return shapeDigest(text);
  const flat = clean(text.replace(/\r?\n+/g, ' '));
  let m: RegExpExecArray | null;
  // 변화 묶음: "변화 3건: a / b / c …"
  if ((m = /^(변화 \d+건):\s*(.+)$/.exec(flat))) {
    const all = m[2]!.replace(/\s*…$/, '').split(/\s+\/\s+/).map((x) => x.trim()).filter(Boolean);
    // "청약 마감 임박: X" 와 "청약 신규: X" 처럼 같은 대상은 하나만
    const seen = new Set<string>();
    const items = all.filter((x) => {
      const key = x.replace(/^[^:]{1,16}:\s*/, '').replace(/\s*(D-day|D-\d+)$/, '');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return { title: m[1]!, items };
  }
  // 중요 알림: "중요: 제목 · 설명"
  if ((m = /^중요:\s*(.+)$/.exec(flat))) {
    const [head, ...more] = m[1]!.split(/\s+·\s+/);
    // "새 장애: [이상 징후] 내용" → 제목 "중요 · 새 장애", 본문은 내용만
    const k = /^([^:[]{1,12}):\s*(?:\[[^\]]+\]\s*)?(.+)$/.exec(head!);
    return k ? { title: `중요 · ${k[1]}`, items: [k[2]!, ...more] } : { title: '중요', items: [head!, ...more] };
  }
  // Claude 결과
  if ((m = /^Claude 가 찾았어요:\s*(.+)$/.exec(flat))) return { title: 'Claude 답변', items: sentences(m[1]!), plain: true };
  if ((m = /^Claude 작업(?:을)? (?:실패|못 했어요):?\s*(.+)$/.exec(flat))) return { title: 'Claude 작업 실패', items: sentences(m[1]!), plain: true };
  // 작업 엔진: 작업 “제목”: 확인이 필요해요. / 작업 “제목”을(를) 끝냈어요.
  if ((m = /^작업 “(.+?)”(?::\s*|이\(가\)\s*|을\(를\)\s*)(.+)$/.exec(flat))) {
    const state = /확인/.test(m[2]!) ? '확인 필요' : /실패/.test(m[2]!) ? '실패' : /끝냈/.test(m[2]!) ? '완료' : m[2]!.replace(/[.。]$/, '');
    return { title: `작업 ${state}`, items: [`“${m[1]}”`] };
  }
  // "제목: 내용" (루틴·리마인더 등)
  if ((m = /^([^:]{1,24}):\s*(.+)$/.exec(flat))) {
    const parts = m[2]!.split(/\s+·\s+/);
    return parts.length > 1 ? { title: m[1]!, items: parts } : { title: m[1]!, items: sentences(m[2]!), plain: true };
  }
  return { title: hint ?? '알림', items: sentences(flat), plain: true };
}

/** 200자 안에서 제목 → 한 줄 요약 → 항목 순으로 넣고, 못 넣은 항목 수를 끝에 적는다 */
export function formatKakaoText(raw: string, hint?: string): string {
  const s = shape(raw, hint);
  const head = `[랭] ${clip(s.title, 30)}`;
  const out: string[] = [head];
  let used = head.length;
  const fits = (line: string, reserve = 0) => used + 1 + line.length + reserve <= KAKAO_TEXT_LIMIT;
  if (s.lead) {
    const lead = clip(s.lead, 90);
    if (fits(lead)) {
      out.push(lead);
      used += 1 + lead.length;
    }
  }
  if (s.items.length) {
    // 요약 줄과 항목 사이에 빈 줄 하나(요약이 있을 때만)
    if (s.lead && out.length > 1 && fits('', 8)) {
      out.push('');
      used += 1;
    }
    const items = s.items.slice(0, MAX_ITEMS);
    let shown = 0;
    for (let i = 0; i < items.length; i++) {
      const left = s.items.length - shown - 1;
      const mark = s.numbered ? `${i + 1}. ` : s.plain || s.items.length === 1 ? '' : '· ';
      // 항목이 하나뿐이면 길게 둔다(자를 이유가 없다)
      const line = `${mark}${clip(items[i]!, s.items.length === 1 ? 150 : LINE_MAX)}`;
      if (!fits(line, left > 0 ? 8 : 0)) break;
      out.push(line);
      used += 1 + line.length;
      shown++;
    }
    const hidden = s.items.length - shown;
    if (hidden > 0) {
      const more = `외 ${hidden}건`;
      if (fits(more)) out.push(more);
    }
  }
  const text = out.join('\n');
  return text.length <= KAKAO_TEXT_LIMIT ? text : `${text.slice(0, KAKAO_TEXT_LIMIT - 1)}…`;
}
