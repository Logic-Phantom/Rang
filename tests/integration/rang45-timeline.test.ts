// R45-02 통합 타임라인·검색
import { describe, expect, it } from 'vitest';
import { answerText, createHarness } from '../helpers/harness';
import { parseIntent } from '../../worker/src/agent/parser';
import type { SearchResultDto, TimelinePageDto } from '../../shared/timeline';

const NOW = new Date('2026-12-18T01:00:00Z'); // 금 10:00 KST
const data = async <T>(r: Response | Promise<Response>) => {
  const res = await r;
  const j = (await res.json()) as { data: T; error?: { message: string } };
  if (!res.ok) throw new Error(`${res.status} ${j.error?.message}`);
  return j.data;
};

async function seeded() {
  const h = await createHarness({ now: NOW });
  await h.login();
  const life = (b: object) => data<{ id: string }>(h.request('POST', '/api/life/records', b));
  await life({ kind: 'purchase', name: '무선 이어폰', vendor: '테스트몰', amountMinor: 89000, dates: { date: '2025-06-03', warrantyEndDate: '2027-06-03' } });
  await life({ kind: 'purchase', name: '노트북 거치대 겸 노트북', vendor: '전자랜드', dates: { date: '2025-02-10', warrantyEndDate: '2026-02-10' } });
  await life({ kind: 'purchase', name: '겨울 코트', vendor: '옷가게', dates: { date: '2025-11-20', warrantyEndDate: '2027-11-20' } });
  await life({ kind: 'purchase', name: '태블릿', vendor: '전자랜드', dates: { date: '2026-12-01', returnDeadline: '2026-12-22', warrantyEndDate: '2027-12-01' } });
  const ins = (sql: string) => h.db.raw.exec(sql);
  // 작업: 내일 알림(예정), 완료된 캘린더 승인(일정으로 접힘)
  ins(`INSERT INTO tasks (id,title,status,risk,tool,plan_json,what,target,reversible,created_at,updated_at,due_at) VALUES
    ('t1','알림: 약 먹기','planned','A1','reminder','{}','알림','나','취소 가능','2026-12-17T00:00:00Z','2026-12-17T00:00:00Z','2026-12-19T00:00:00Z'),
    ('t2','캘린더: 치과','done','A3','calendar_create','{}','일정 추가','캘린더','삭제 가능','2026-12-10T00:00:00Z','2026-12-10T01:00:00Z',NULL)`);
  h.db.raw.exec(`UPDATE tasks SET result_json='{"ok":true,"eventId":"ev9"}' WHERE id='t2'`);
  // 여러 단계 작업: 11월 실패 후 복구 안 됨 / 11월 실패 후 12월 성공(복구됨) / 9월 실패
  const ag = (id: string, title: string, type: string, status: string, at: string) =>
    ins(`INSERT INTO agent_tasks (id,title,description,task_type,status,priority,source,created_at,updated_at,completed_at,total_steps,idempotency_key,last_activity_at) VALUES ('${id}','${title}','','${type}','${status}',2,'chat','${at}','${at}','${at}',1,'k-${id}','${at}')`);
  ag('a1', '블로그 백업 점검', 'automation_check', 'failed', '2026-11-12T03:00:00Z');
  ag('a2', '주간 일정 정리', 'week_schedule', 'failed', '2026-11-20T03:00:00Z');
  ag('a3', '주간 일정 정리', 'week_schedule', 'completed', '2026-12-02T03:00:00Z');
  ag('a4', '사진 정리', 'ai_plan', 'failed', '2026-09-05T03:00:00Z');
  // 같은 작업의 활동 기록 3줄 → 한 줄로 접힘
  for (const [i, k] of [['1', 'task_created'], ['2', 'step_retry'], ['3', 'task_failed']] as const)
    ins(`INSERT INTO activity_log (at,kind,actor,task_id,summary) VALUES ('2026-11-12T0${i}:00:00Z','${k}','rang','a1','블로그 백업 점검 ${k}')`);
  ins(`INSERT INTO activity_log (at,kind,actor,summary) VALUES ('2026-12-05T00:00:00Z','restore','user','백업 복원 3건')`);
  // 기억: 하나는 만료
  ins(`INSERT INTO memories (id,kind,text,source,pinned,created_at,updated_at,expires_at) VALUES
    ('m1','fact','이어폰은 왼쪽이 자주 끊김','user_said',0,'2026-10-01T00:00:00Z','2026-10-01T00:00:00Z',NULL),
    ('m2','fact','이어폰 임시 비밀 메모','user_said',0,'2026-10-01T00:00:00Z','2026-10-01T00:00:00Z','2026-11-01T00:00:00Z')`);
  return h;
}

describe('R45-02 통합 타임라인', () => {
  it('날짜순·예정/완료 구분·같은 사건 접기·마감은 현지 날짜', async () => {
    const h = await seeded();
    const p = await data<TimelinePageDto>(h.request('GET', '/api/timeline?from=2026-11-01&to=2026-12-31&limit=100'));
    const by = (k: string) => p.items.find((e) => e.key === k)!;
    expect(by('task:t1')).toMatchObject({ category: 'task', phase: 'planned' });
    expect(by('cal:ev9')).toMatchObject({ category: 'schedule', phase: 'done' });
    const a1 = by('agent:a1');
    expect(a1).toMatchObject({ category: 'run', phase: 'failed', source: '여러 단계 작업', folded: 3 });
    expect(p.items.filter((e) => e.key === 'agent:a1')).toHaveLength(1);
    const ret = p.items.find((e) => e.title === '태블릿 반품 기한')!;
    expect(ret).toMatchObject({ category: 'deadline', phase: 'planned', date: '2026-12-22' });
    const sorted = [...p.items].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    expect(p.items.map((e) => e.at)).toEqual(sorted.map((e) => e.at));
  });

  it('분류·상태 필터와 커서(빠짐·중복 없음)', async () => {
    const h = await seeded();
    const all = await data<TimelinePageDto>(h.request('GET', '/api/timeline?from=2026-01-01&to=2027-01-31&limit=100'));
    const keys: string[] = [];
    let cursor: string | null = null;
    do {
      const page: TimelinePageDto = await data<TimelinePageDto>(h.request('GET', `/api/timeline?from=2026-01-01&to=2027-01-31&limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`));
      keys.push(...page.items.map((e) => e.key));
      cursor = page.nextCursor;
    } while (cursor);
    expect(keys).toEqual(all.items.map((e) => e.key));
    expect(new Set(keys).size).toBe(keys.length);
    const failed = await data<TimelinePageDto>(h.request('GET', '/api/timeline?from=2026-01-01&to=2026-12-31&categories=run&phases=failed'));
    expect(failed.items.map((e) => e.key).sort()).toEqual(['agent:a1', 'agent:a2', 'agent:a4']);
    expect((await h.request('GET', '/api/timeline?from=2026-12-31&to=2026-01-01')).status).toBe(400);
    expect((await h.request('GET', '/api/timeline?categories=nope')).status).toBe(400);
  });
});

describe('R45-02 통합 검색', () => {
  it('“작년에 산 전자제품 중 아직 보증 남은 거”', async () => {
    const h = await seeded();
    const r = await data<SearchResultDto>(h.request('GET', `/api/search?q=${encodeURIComponent('작년에 산 전자제품 중 아직 보증 남은 거')}`));
    expect(r.hits.map((x) => x.title)).toEqual(['무선 이어폰 · 테스트몰']);
    expect(r.hits[0]!.reason).toBe('보증 2027-06-03까지');
    expect(r.scope.range?.label).toBe('작년(2025년)');
    expect(r.scope.conditions).toEqual(['보증 남음']);
    expect(r.scope.types).toEqual(['life']);
  });

  it('“지난달에 실패하고 아직 복구 안 된 작업”', async () => {
    const h = await seeded();
    const r = await data<SearchResultDto>(h.request('GET', `/api/search?q=${encodeURIComponent('지난달에 실패하고 아직 복구 안 된 작업')}`));
    expect(r.hits.map((x) => x.id)).toEqual(['a1']);
    expect(r.hits[0]!.reason).toBe('실패 · 이후 성공 없음');
    expect(r.scope.range?.label).toBe('지난달(2026년 11월)');
  });

  it('조사·동의어, 만료된 기억 숨김, 캘린더 미연결은 범위 제한으로 표시, 검색은 쓰기 0', async () => {
    const h = await seeded();
    const before = h.db.raw.prepare(`SELECT (SELECT COUNT(*) FROM sqlite_master) + (SELECT COUNT(*) FROM audit_log) AS n`).get() as { n: number };
    const r = await data<SearchResultDto>(h.request('GET', `/api/search?q=${encodeURIComponent('이어폰은')}`));
    expect(r.hits.some((x) => x.type === 'memory' && x.id === 'm1')).toBe(true);
    expect(r.hits.some((x) => x.id === 'm2')).toBe(false);
    expect(r.hits.some((x) => x.type === 'life')).toBe(true);
    expect(r.scope.excluded.join(' ')).toContain('캘린더가 연결돼 있지 않아요');
    const after = h.db.raw.prepare(`SELECT (SELECT COUNT(*) FROM sqlite_master) + (SELECT COUNT(*) FROM audit_log) AS n`).get() as { n: number };
    expect(after.n).toBe(before.n);
  });

  it('롤백 플래그로 끄면 404, 빈 질문은 400', async () => {
    const h = await seeded();
    expect((await h.request('GET', '/api/search?q=')).status).toBe(400);
    await h.request('PUT', '/api/features/timeline', { on: false });
    expect((await h.request('GET', '/api/timeline')).status).toBe(404);
  });
});

describe('R45-02 대화로 기록 찾기', () => {
  it('"…찾아줘"는 기록 검색으로 가고, 웹 조사·기존 생활 조회는 그대로', () => {
    const tool = (t: string) => {
      const p = parseIntent(t, NOW);
      return p.kind === 'tool' ? p.tool : p.kind;
    };
    expect(tool('작년에 산 전자제품 중 아직 보증 남은 거 찾아줘')).toBe('history_search');
    expect(tool('지난달 실패하고 복구 안 된 작업 찾아줘')).toBe('history_search');
    expect(tool('내가 저장한 이어폰 기록 찾아 줘')).toBe('history_search');
    // 바뀌면 안 되는 말
    expect(tool('보증 기간 남은 제품 알려줘')).toBe('life_query');
    expect(tool('최신 이어폰 리뷰 찾아줘')).toBe('claude_ask');
    expect(tool('실패한 작업 뭐 있어?')).toBe('activity_query');
  });

  it('대화 답에 찾은 항목·해석한 범위·기록 화면 링크가 나온다', async () => {
    const h = await seeded();
    const ev = await h.chat('작년에 산 전자제품 중 아직 보증 남은 거 찾아줘');
    const text = answerText(ev);
    expect(text).toContain('무선 이어폰');
    expect(text).not.toContain('겨울 코트'); // 전자제품 아님
    expect(text).not.toContain('노트북 거치대'); // 보증 끝남
    expect(text).toContain('작년(2025년)');
    const src = ev.find((e) => e.type === 'sources') as unknown as { sources: { href: string }[] };
    expect(src.sources.some((s) => s.href === '/history')).toBe(true);

    const none = answerText(await h.chat('지난주에 산 냉장고 찾아줘'));
    expect(none).toMatch(/찾지 못했어요|못 찾았어/);
  });
});
