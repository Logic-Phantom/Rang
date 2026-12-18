// R45-02 통합 검색: 기억·대화 요약·장부·Inbox·작업·실행·일정·활동·사람.
// - 질문에서 기간(작년·지난달·최근 N일…)·종류(산 것·작업·일정…)·조건(보증 남은·실패·복구 안 된)을 먼저 뽑아 후보를 줄인다
// - 나머지 낱말은 기존 한국어 정규화(조사 제거)·바이그램 유사도 + 동의어(전자제품 → 이어폰·노트북 …)로 맞춘다
// - 암호화된 원문은 이 요청 안에서만 풀어 비교한다(평문 색인을 만들지 않음). 삭제·보관·만료된 항목은 내보내지 않는다
// - 못 찾아본 곳(캘린더 미연결·기간 초과·키 없음)은 scope.excluded 로 결과에 함께 보여 준다
import type { SearchHitDto, SearchResultDto, SearchScopeDto, SearchType } from '../../../shared/timeline';
import type { AppDeps, Env } from '../env';
import { all } from '../lib/db';
import { addDays, todayKst } from '../life/dates';
import { listInbox, listLife, listPeople } from '../life/store';
import { normalizeMemory, queryTerms, similarity } from '../memory/memory2';
import { calendarStatus, listEvents } from '../connectors/gcal';

const SYNONYMS: Record<string, string[]> = {
  전자제품: ['이어폰', '헤드폰', '헤드셋', '노트북', '랩톱', '휴대폰', '핸드폰', '스마트폰', '아이폰', '갤럭시', '태블릿', '아이패드', '모니터', '키보드', '마우스', 'tv', '티비', '청소기', '카메라', '충전기', '스피커', '워치', '에어팟', '버즈', '냉장고', '세탁기', '건조기', '전자레인지', '공기청정기', '가습기', '드라이기', '프린터', '게임기', '닌텐도', '플스', '컴퓨터', 'pc', '맥북', '그램'],
  가전: ['tv', '티비', '청소기', '냉장고', '세탁기', '건조기', '전자레인지', '공기청정기', '가습기', '에어컨', '선풍기', '드라이기'],
  옷: ['셔츠', '바지', '자켓', '재킷', '코트', '신발', '운동화', '니트', '후드'],
  구독: ['넷플릭스', '유튜브', '스포티파이', '멜론', '디즈니', '쿠팡플레이', '티빙', '웨이브'],
};

export interface ParsedQuery {
  range: { from: string; to: string; label: string } | null;
  types: SearchType[];
  conditions: ('warranty_left' | 'failed' | 'unrecovered' | 'upcoming')[];
  terms: string[];
  expanded: string[][];
}

const KIND_WORDS: [RegExp, SearchType[]][] = [
  [/(산\s|샀|구매|구입|주문)/, ['life', 'inbox']],
  [/(작업|워크플로|실행|자동화)/, ['task', 'run', 'activity']],
  [/(일정|약속|회의|미팅)/, ['schedule', 'task']],
  [/(기억)/, ['memory']],
  [/(대화)/, ['conversation']],
  [/(생일|기념일|사람|친구)/, ['person', 'date']],
  [/(구독|보험|계약|보증|반품|영수증)/, ['life', 'inbox']],
];
const NOISE = /(작년에?|올해|지난\s*달에?|이번\s*달에?|지난\s*주에?|이번\s*주에?|어제|오늘|최근\s*\d+\s*(일|주|달|개월)\s*(동안)?|중에서?|중|아직|남은|남아\s*있는|거|것|목록|찾아\s*줘|찾아|보여\s*줘|알려\s*줘|검색|해\s*줘|있는|된|하고|실패(하고|한|했던)?|복구\s*안\s*된|안\s*고친|해결\s*안\s*된|보증(\s*기간)?|산|샀던|산\s*것|구매한|주문한|작업|일정)/g;

export function parseQuery(q: string, now: Date): ParsedQuery {
  const today = todayKst(now);
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const pad = (n: number) => String(n).padStart(2, '0');
  let range: ParsedQuery['range'] = null;
  const recent = /최근\s*(\d+)\s*(일|주|달|개월)/.exec(q);
  if (/작년/.test(q)) range = { from: `${y - 1}-01-01`, to: `${y - 1}-12-31`, label: `작년(${y - 1}년)` };
  else if (/올해/.test(q)) range = { from: `${y}-01-01`, to: `${y}-12-31`, label: `올해(${y}년)` };
  else if (/지난\s*달/.test(q)) {
    const pm = m === 1 ? 12 : m - 1;
    const py = m === 1 ? y - 1 : y;
    range = { from: `${py}-${pad(pm)}-01`, to: addDays(`${y}-${pad(m)}-01`, -1), label: `지난달(${py}년 ${pm}월)` };
  } else if (/이번\s*달/.test(q)) range = { from: `${y}-${pad(m)}-01`, to: addDays(m === 12 ? `${y + 1}-01-01` : `${y}-${pad(m + 1)}-01`, -1), label: `이번 달(${m}월)` };
  else if (/지난\s*주/.test(q) || /이번\s*주/.test(q)) {
    const dow = (new Date(`${today}T12:00:00+09:00`).getUTCDay() + 6) % 7; // 월=0
    const mon = addDays(today, -dow - (/지난\s*주/.test(q) ? 7 : 0));
    range = { from: mon, to: addDays(mon, 6), label: /지난\s*주/.test(q) ? '지난주' : '이번 주' };
  } else if (/어제/.test(q)) range = { from: addDays(today, -1), to: addDays(today, -1), label: '어제' };
  else if (/오늘/.test(q)) range = { from: today, to: today, label: '오늘' };
  else if (recent) {
    const n = Number(recent[1]) * (recent[2] === '일' ? 1 : recent[2] === '주' ? 7 : 30);
    range = { from: addDays(today, -n), to: today, label: `최근 ${recent[1]}${recent[2]}` };
  }
  const conditions: ParsedQuery['conditions'] = [];
  if (/보증.{0,6}(남은|남아|안\s*끝난|유효)|(남은|남아\s*있는).{0,4}보증/.test(q)) conditions.push('warranty_left');
  if (/실패/.test(q)) conditions.push('failed');
  if (/(복구|해결|고치).{0,3}(안|못)\s*(된|한|했)|(안|못)\s*(고친|복구)/.test(q)) conditions.push('unrecovered');
  if (/(다가오는|앞으로|곧)/.test(q)) conditions.push('upcoming');
  let types: SearchType[] = [];
  for (const [re, t] of KIND_WORDS) if (re.test(q + ' ')) types.push(...t);
  if (conditions.includes('warranty_left')) types = ['life'];
  if (conditions.includes('failed') || conditions.includes('unrecovered')) types = [...new Set<SearchType>([...types.filter((t) => t === 'task' || t === 'run' || t === 'activity'), 'task', 'run'])];
  types = [...new Set(types)];
  const rest = q.replace(NOISE, ' ');
  const terms = queryTerms(rest).filter((t) => !/^(작년|올해|지난|이번|최근|중에|아직)$/.test(t));
  const expanded = terms.map((t) => [t, ...(SYNONYMS[t] ?? [])]);
  return { range, types, conditions, terms, expanded };
}

const inRange = (p: ParsedQuery, iso: string | null | undefined) => {
  if (!p.range) return true;
  if (!iso) return false;
  const day = iso.length === 10 ? iso : todayKst(new Date(iso));
  return day >= p.range.from && day <= p.range.to;
};

/** 낱말(동의어 포함) 점수: 각 낱말 묶음마다 하나라도 들어 있으면 3, 아니면 유사도. 낱말이 없으면 1(조건만으로 찾기) */
function textScore(p: ParsedQuery, text: string): number {
  if (!p.expanded.length) return 1;
  const norm = normalizeMemory(text).toLowerCase();
  let s = 0;
  let missed = 0;
  for (const group of p.expanded) {
    if (group.some((w) => norm.includes(w.toLowerCase()))) s += 3;
    else {
      const sim = similarity(group[0]!, text);
      if (sim < 0.34) missed++;
      s += sim * 2;
    }
  }
  return missed === p.expanded.length ? 0 : Math.round(s * 100) / 100;
}

export async function searchAll(env: Env, deps: AppDeps, q: string): Promise<SearchResultDto> {
  const now = deps.now();
  const today = todayKst(now);
  const p = parseQuery(q, now);
  const want = (t: SearchType) => !p.types.length || p.types.includes(t);
  const hits: SearchHitDto[] = [];
  const excluded: string[] = [];
  const add = (h: Omit<SearchHitDto, 'score'>, text: string, bonus = 0) => {
    const s = textScore(p, text);
    if (s > 0) hits.push({ ...h, score: Math.round((s + bonus) * 100) / 100 });
  };
  const condOnlyTask = p.conditions.includes('failed') || p.conditions.includes('unrecovered');

  if (want('memory') && !condOnlyTask) {
    const rows = await all<{ id: string; text: string; updated_at: string; expires_at: string | null }>(env.DB, `SELECT id, text, updated_at, expires_at FROM memories WHERE expires_at IS NULL OR expires_at > ? LIMIT 2000`, now.toISOString());
    for (const r of rows) if (inRange(p, r.updated_at)) add({ type: 'memory', id: r.id, title: r.text.slice(0, 80), snippet: null, at: r.updated_at, href: '/memory', reason: null }, r.text);
  }
  if (want('conversation') && !condOnlyTask && p.types.includes('conversation')) {
    // 7일 지난 대화는 의도 이름·횟수만 남는다(원문 없음)
    const rows = await all<{ day: string; summary: string }>(env.DB, `SELECT day, summary FROM conversation_days ORDER BY day DESC LIMIT 400`);
    for (const r of rows) if (inRange(p, r.day)) add({ type: 'conversation', id: r.day, title: `${r.day} 대화`, snippet: r.summary, at: `${r.day}T00:00:00+09:00`, href: null, reason: '대화는 7일 뒤 요약(의도·횟수)만 남아요' }, r.summary);
  }
  if ((want('life') || want('inbox')) && !condOnlyTask) {
    try {
      if (want('life'))
        for (const r of await listLife(env, { includeEnded: true })) {
          if (r.status === 'archived') continue;
          const bought = r.dates.date ?? r.createdAt;
          if (!inRange(p, bought)) continue;
          let reason: string | null = null;
          if (p.conditions.includes('warranty_left')) {
            const w = r.dates.warrantyEndDate;
            if (!w || w < today) continue;
            reason = `보증 ${w}까지`;
          }
          if (p.conditions.includes('upcoming') && !(r.nextDueDate && r.nextDueDate >= today)) continue;
          add({ type: 'life', id: r.id, title: r.vendor ? `${r.name} · ${r.vendor}` : r.name, snippet: r.notes ?? null, at: bought.length === 10 ? `${bought}T00:00:00+09:00` : bought, href: '/life', reason }, [r.name, r.vendor, r.notes, r.kind, r.url].filter(Boolean).join(' '), reason ? 1 : 0);
        }
      if (want('inbox') && !p.conditions.includes('warranty_left'))
        for (const it of await listInbox(env, { limit: 500 })) {
          if (it.status === 'archived' || !inRange(p, it.createdAt)) continue;
          add({ type: 'inbox', id: it.id, title: it.title, snippet: it.summary, at: it.createdAt, href: '/life', reason: it.status === 'linked' ? '이미 옮김' : null }, `${it.title} ${it.summary ?? ''}`);
        }
    } catch {
      excluded.push('생활 장부·Inbox: 암호화 키가 없어 열지 못했어요.');
    }
  }
  if (want('task')) {
    const rows = await all<{ id: string; title: string; status: string; tool: string; updated_at: string; what: string }>(env.DB, `SELECT id, title, status, tool, updated_at, what FROM tasks ${p.conditions.includes('failed') ? `WHERE status = 'failed'` : ''} ORDER BY updated_at DESC LIMIT 1000`);
    for (const r of rows) if (inRange(p, r.updated_at)) add({ type: 'task', id: r.id, title: r.title, snippet: r.what, at: r.updated_at, href: '/tasks', reason: r.status === 'failed' ? '실패' : null }, `${r.title} ${r.what}`);
  }
  if (want('run')) {
    const ag = await all<{ id: string; title: string; task_type: string; status: string; updated_at: string; completed_at: string | null }>(env.DB, `SELECT id, title, task_type, status, updated_at, completed_at FROM agent_tasks ORDER BY updated_at DESC LIMIT 1000`);
    const ex = await all<{ execution_id: string; workflow_id: string; workflow_name: string; status: string; requested_at: string; completed_at: string | null; error_message: string | null }>(
      env.DB,
      `SELECT execution_id, workflow_id, workflow_name, status, requested_at, completed_at, error_message FROM workflow_executions ORDER BY requested_at DESC LIMIT 1000`,
    );
    const failedSet = new Set(['failed', 'timed_out', 'expired']);
    for (const r of ag) {
      const at = r.completed_at ?? r.updated_at;
      if (!inRange(p, at)) continue;
      if (p.conditions.includes('failed') && !failedSet.has(r.status)) continue;
      // 복구 안 됨: 같은 종류·제목의 더 나중 성공이 없다
      if (p.conditions.includes('unrecovered') && ag.some((o) => o.id !== r.id && o.status === 'completed' && (o.task_type === r.task_type && o.title === r.title) && (o.completed_at ?? o.updated_at) > at)) continue;
      add({ type: 'run', id: r.id, title: r.title, snippet: null, at, href: '/tasks', reason: failedSet.has(r.status) ? (p.conditions.includes('unrecovered') ? '실패 · 이후 성공 없음' : '실패') : null }, r.title, failedSet.has(r.status) ? 0.5 : 0);
    }
    for (const r of ex) {
      const at = r.completed_at ?? r.requested_at;
      const failed = failedSet.has(r.status) || r.status === 'cancelled';
      if (!inRange(p, at)) continue;
      if (p.conditions.includes('failed') && !failed) continue;
      if (p.conditions.includes('unrecovered') && ex.some((o) => o.workflow_id === r.workflow_id && o.status === 'completed' && (o.completed_at ?? o.requested_at) > at)) continue;
      add({ type: 'run', id: r.execution_id, title: `${r.workflow_name} 실행`, snippet: r.error_message, at, href: '/tasks', reason: failed ? (p.conditions.includes('unrecovered') ? '실패 · 이후 성공 없음' : '실패') : null }, `${r.workflow_name} ${r.error_message ?? ''}`, failed ? 0.5 : 0);
    }
  }
  if (want('activity') && !p.conditions.length) {
    const rows = await all<{ id: number; at: string; summary: string }>(env.DB, `SELECT id, at, summary FROM activity_log ORDER BY at DESC LIMIT 1000`);
    for (const r of rows) if (inRange(p, r.at)) add({ type: 'activity', id: String(r.id), title: r.summary.slice(0, 80), snippet: null, at: r.at, href: '/tasks', reason: null }, r.summary);
  }
  if ((want('person') || want('date')) && !p.conditions.length) {
    try {
      for (const ps of await listPeople(env, now)) add({ type: 'person', id: ps.id, title: ps.displayName, snippet: ps.dates.map((d) => `${d.label} ${d.month}/${d.day}`).join(', ') || null, at: ps.updatedAt, href: '/life', reason: null }, `${ps.displayName} ${ps.notes ?? ''} ${ps.dates.map((d) => d.label).join(' ')}`);
    } catch {
      excluded.push('사람·날짜: 암호화 키가 없어 열지 못했어요.');
    }
  }
  if (want('schedule') && !condOnlyTask && p.terms.length) {
    const st = await calendarStatus(env).catch(() => null);
    if (!st?.connected) excluded.push('일정: 캘린더가 연결돼 있지 않아요.');
    else {
      const from = p.range?.from ?? addDays(today, -30);
      const to = p.range?.to ?? addDays(today, 30);
      const span = (new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86400_000;
      if (span > 62) excluded.push(`일정: 캘린더는 62일 이하 기간만 찾아요(${p.range?.label ?? '기간'}은 제외).`);
      else
        try {
          for (const e of await listEvents(env, deps, new Date(`${from}T00:00:00+09:00`), new Date(`${addDays(to, 1)}T00:00:00+09:00`))) add({ type: 'schedule', id: e.id, title: e.title, snippet: e.location, at: e.start, href: e.href, reason: null }, `${e.title} ${e.location ?? ''}`);
        } catch {
          excluded.push('일정: 캘린더를 읽지 못했어요.');
        }
    }
  } else if (want('schedule') && !p.terms.length && p.types.includes('schedule')) excluded.push('일정: 찾을 낱말이 있어야 캘린더를 봐요.');

  hits.sort((a, b) => b.score - a.score || (b.at ?? '').localeCompare(a.at ?? ''));
  const scope: SearchScopeDto = { range: p.range, types: p.types, conditions: p.conditions.map((c) => ({ warranty_left: '보증 남음', failed: '실패', unrecovered: '복구 안 됨', upcoming: '다가오는 것' })[c]), terms: p.terms, excluded };
  return { hits: hits.slice(0, 50), scope };
}
