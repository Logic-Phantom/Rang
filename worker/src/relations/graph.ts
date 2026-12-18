// R60-03 관계 조회. 이미 저장된 명시적 연결(프로젝트→목표, 목표→작업, Inbox→기록, 사람→날짜)을 먼저 쓰고,
// relations 표에는 사용자가 직접 이은 것과 끊은 표시만 둔다. 이름이 같다는 이유로 잇거나 합치지 않는다.
// 연결된 원본마다 삭제·만료·기능 꺼짐을 다시 확인한다. 깊이 2, 전체 30개, 한 원본당 10개까지.
import { NODE_LABEL, type NodeType, type RelEdgeDto, type RelGraphDto, type RelNodeDto, type RelType } from '../../../shared/relations';
import type { AppDeps, Env } from '../env';
import { listInbox, getInbox, getLife, listDates, listLife, listPeople, listPrice } from '../life/store';
import { all, first, run } from '../lib/db';
import { featureOn } from '../lib/features';
import { getMemory } from '../agent/repo';
import { workflowList } from '../workflows/tracker';

export class RelationError extends Error {}
export const MAX_DEPTH = 2;
export const MAX_NODES = 30;
export const MAX_PER_NODE = 10;

type Ref = { type: NodeType; id: string };
const refKey = (r: Ref) => `${r.type}:${r.id}`;
const edgeKey = (t: RelType, a: Ref, b: Ref) => `${t}|${refKey(a)}|${refKey(b)}`;

/** 원본을 다시 읽는다. null = 지워졌거나 만료·보관·기능 꺼짐. gone 이면 원본이 아예 없음(연결 줄도 정리) */
async function loadNode(env: Env, deps: AppDeps, r: Ref): Promise<{ node: Omit<RelNodeDto, 'depth'> } | { node: null; gone: boolean }> {
  const now = deps.now();
  const ok = (title: string, href: string) => ({ node: { ...r, title: title.slice(0, 80) || '이름 없음', href } });
  const no = (gone: boolean) => ({ node: null, gone });
  switch (r.type) {
    case 'project': {
      if (!(await featureOn(env.DB, 'projects'))) return no(false);
      const x = await first<{ name: string }>(env.DB, `SELECT name FROM projects WHERE id = ?`, r.id);
      return x ? ok(x.name, '/tasks#projects') : no(true);
    }
    case 'goal': {
      const x = await first<{ title: string }>(env.DB, `SELECT title FROM goals WHERE id = ?`, r.id);
      return x ? ok(x.title, '/tasks#goaltrack') : no(true);
    }
    case 'task': {
      const x = await first<{ title: string }>(env.DB, `SELECT title FROM agent_tasks WHERE id = ?`, r.id);
      return x ? ok(x.title, '/tasks') : no(true);
    }
    case 'life': {
      const x = await getLife(env, r.id);
      return !x ? no(true) : x.status === 'archived' ? no(false) : ok(x.name, '/life');
    }
    case 'price': {
      const x = (await listPrice(env, now)).find((p) => p.id === r.id);
      return x ? ok(x.name, '/life') : no(true);
    }
    case 'person': {
      const x = (await listPeople(env, now)).find((p) => p.id === r.id);
      return x ? ok(x.displayName, '/life') : no(true);
    }
    case 'date': {
      const x = (await listDates(env, now)).find((d) => d.id === r.id);
      return x ? ok(x.label, '/life') : no(true);
    }
    case 'memory': {
      const x = await getMemory(env.DB, r.id);
      return !x ? no(true) : x.expiresAt && x.expiresAt <= now.toISOString() ? no(false) : ok(x.text, '/memory');
    }
    case 'inbox': {
      const x = await getInbox(env, r.id);
      return !x ? no(true) : x.status === 'archived' ? no(false) : ok(x.title, '/life');
    }
    case 'workflow': {
      const x = workflowList(env).find((w) => w.key === r.id);
      return x ? ok(x.label, '/tasks') : no(false);
    }
  }
}

interface RelRow {
  id: string;
  rel_type: RelType;
  a_type: NodeType;
  a_id: string;
  b_type: NodeType;
  b_id: string;
  evidence: string;
  confirmed: number;
  state: 'linked' | 'cut';
  valid_until: string | null;
}
const rowEdge = (r: RelRow): RelEdgeDto => ({ relType: r.rel_type, a: { type: r.a_type, id: r.a_id }, b: { type: r.b_type, id: r.b_id }, evidence: r.evidence, confirmed: !!r.confirmed, validUntil: r.valid_until });
const rowsOf = (env: Env, r: Ref) => all<RelRow>(env.DB, `SELECT * FROM relations WHERE (a_type = ? AND a_id = ?) OR (b_type = ? AND b_id = ?) ORDER BY created_at DESC LIMIT 100`, r.type, r.id, r.type, r.id);

/** 저장된 명시적 연결(표 이름이 곧 근거) */
async function explicitEdges(env: Env, r: Ref): Promise<RelEdgeDto[]> {
  const out: RelEdgeDto[] = [];
  const add = (relType: RelType, a: Ref, b: Ref, evidence: string) => out.push({ relType, a, b, evidence, confirmed: true, validUntil: null });
  const n = MAX_PER_NODE + 1;
  if (r.type === 'project' || r.type === 'goal' || r.type === 'workflow') {
    const col = r.type === 'project' ? 'id' : r.type === 'goal' ? 'goal_id' : 'workflow_key';
    for (const p of await all<{ id: string; goal_id: string | null; workflow_key: string | null }>(env.DB, `SELECT id, goal_id, workflow_key FROM projects WHERE ${col} = ? LIMIT ${n}`, r.id)) {
      if (p.goal_id && r.type !== 'workflow') add('project_goal', { type: 'project', id: p.id }, { type: 'goal', id: p.goal_id }, '프로젝트 설정에서 고른 목표');
      if (p.workflow_key && r.type !== 'goal') add('project_workflow', { type: 'project', id: p.id }, { type: 'workflow', id: p.workflow_key }, '프로젝트 설정에서 고른 자동화');
    }
  }
  if (r.type === 'goal' || r.type === 'task') {
    const g = r.type === 'goal';
    for (const t of await all<{ id: string; goal_id: string }>(env.DB, `SELECT id, goal_id FROM agent_tasks WHERE goal_id IS NOT NULL AND ${g ? 'goal_id' : 'id'} = ? ORDER BY created_at DESC LIMIT ${n}`, r.id)) add('goal_task', { type: 'goal', id: t.goal_id }, { type: 'task', id: t.id }, '목표에서 만든 작업 기록');
    for (const s of await all<{ goal_id: string; task_id: string; title: string }>(env.DB, `SELECT goal_id, task_id, title FROM goal_steps WHERE task_id IS NOT NULL AND ${g ? 'goal_id' : 'task_id'} = ? LIMIT ${n}`, r.id)) add('step_task', { type: 'goal', id: s.goal_id }, { type: 'task', id: s.task_id }, `단계 “${s.title}”에 연결한 작업`);
  }
  const fromInbox = ['life', 'price', 'date', 'memory'].includes(r.type);
  if (r.type === 'inbox' || fromInbox) {
    const where = r.type === 'inbox' ? 'inbox_id = ?' : 'result_id = ? AND target = ?';
    const args = r.type === 'inbox' ? [r.id] : [r.id, r.type];
    for (const l of await all<{ inbox_id: string; target: string; result_id: string }>(env.DB, `SELECT inbox_id, target, result_id FROM inbox_links WHERE status = 'done' AND result_id IS NOT NULL AND target IN ('life','price','date','memory') AND ${where} LIMIT ${n}`, ...args)) add('inbox_result', { type: 'inbox', id: l.inbox_id }, { type: l.target as NodeType, id: l.result_id }, 'Inbox 에서 확인하고 저장한 기록');
    // 4.0 방식의 단일 연결
    const w2 = r.type === 'inbox' ? 'id = ?' : 'linked_id = ? AND linked_type = ?';
    for (const l of await all<{ id: string; linked_type: string; linked_id: string }>(env.DB, `SELECT id, linked_type, linked_id FROM inbox_items WHERE linked_id IS NOT NULL AND linked_type IN ('life','price','date','memory') AND ${w2} LIMIT ${n}`, ...args)) add('inbox_result', { type: 'inbox', id: l.id }, { type: l.linked_type as NodeType, id: l.linked_id }, 'Inbox 에서 확인하고 저장한 기록');
  }
  if (r.type === 'person' || r.type === 'date') for (const d of await all<{ id: string; person_id: string }>(env.DB, `SELECT id, person_id FROM important_dates WHERE person_id IS NOT NULL AND ${r.type === 'person' ? 'person_id' : 'id'} = ? LIMIT ${n}`, r.id)) add('person_date', { type: 'person', id: d.person_id }, { type: 'date', id: d.id }, '사람에 적어 둔 날짜');
  return out;
}

/** depth 0 부터 MAX_DEPTH 까지. 이미 본 원본은 다시 펼치지 않는다(순환 안전) */
export async function relationGraph(env: Env, deps: AppDeps, root: Ref, depth = MAX_DEPTH): Promise<RelGraphDto> {
  const rootLoad = await loadNode(env, deps, root);
  if (!rootLoad.node) throw new RelationError('원본이 지워졌거나 만료돼 관계를 볼 수 없어요.');
  const today = deps.now().toISOString();
  const nodes = new Map<string, RelNodeDto>([[refKey(root), { ...rootLoad.node, depth: 0 }]]);
  const edges = new Map<string, RelEdgeDto>();
  const dead = new Set<string>();
  const cut: RelGraphDto['cut'] = [];
  let truncated = false;
  let frontier: Ref[] = [root];
  for (let d = 1; d <= Math.min(depth, MAX_DEPTH); d++) {
    const next: Ref[] = [];
    for (const r of frontier) {
      const rows = await rowsOf(env, r);
      const cuts = new Map(rows.filter((x) => x.state === 'cut').map((x) => [edgeKey(x.rel_type, { type: x.a_type, id: x.a_id }, { type: x.b_type, id: x.b_id }), x]));
      const found = [...(await explicitEdges(env, r)), ...rows.filter((x) => x.state === 'linked' && (!x.valid_until || x.valid_until > today)).map(rowEdge)];
      const uniq = [...new Map(found.map((e) => [edgeKey(e.relType, e.a, e.b), e])).entries()];
      let n = 0;
      for (const [k, e] of uniq) {
        if (cuts.has(k) || edges.has(k)) continue;
        const other = refKey(e.a) === refKey(r) ? e.b : e.a;
        const ok = refKey(other);
        if (dead.has(ok)) continue;
        if (!nodes.has(ok)) {
          if (n >= MAX_PER_NODE || nodes.size >= MAX_NODES) {
            truncated = true;
            continue;
          }
          const l = await loadNode(env, deps, other);
          if (!l.node) {
            dead.add(ok);
            // 원본이 사라진 연결 줄은 남겨 두지 않는다
            if (l.gone) await run(env.DB, `DELETE FROM relations WHERE (a_type = ? AND a_id = ?) OR (b_type = ? AND b_id = ?)`, other.type, other.id, other.type, other.id);
            continue;
          }
          nodes.set(ok, { ...l.node, depth: d });
          next.push(other);
          n++;
        }
        edges.set(k, e);
      }
      if (d === 1)
        for (const x of cuts.values()) {
          const e = rowEdge(x);
          const l = await loadNode(env, deps, refKey(e.a) === refKey(r) ? e.b : e.a);
          if (l.node) cut.push({ ...e, title: `${NODE_LABEL[l.node.type]} · ${l.node.title}` });
        }
    }
    frontier = next;
  }
  const [rootNode, ...rest] = [...nodes.values()];
  return { root: rootNode!, nodes: rest, edges: [...edges.values()], truncated, hidden: dead.size, cut };
}

const relId = (t: RelType, a: Ref, b: Ref) => `rel:${edgeKey(t, a, b)}`;
async function upsert(env: Env, now: Date, t: RelType, a: Ref, b: Ref, evidence: string, state: 'linked' | 'cut', validUntil: string | null) {
  await run(
    env.DB,
    `INSERT INTO relations (id, rel_type, a_type, a_id, b_type, b_id, evidence, confirmed, state, valid_until, created_at) VALUES (?,?,?,?,?,?,?,1,?,?,?) ON CONFLICT(rel_type, a_type, a_id, b_type, b_id) DO UPDATE SET evidence = excluded.evidence, confirmed = 1, state = excluded.state, valid_until = excluded.valid_until`,
    relId(t, a, b),
    t,
    a.type,
    a.id,
    b.type,
    b.id,
    evidence.slice(0, 200),
    state,
    validUntil,
    now.toISOString(),
  );
}

/** 사용자가 직접 잇기. 양 끝을 모두 다시 읽어 있는 것만 잇는다(방향 없음 → 작은 키를 앞에) */
export async function linkRelation(env: Env, deps: AppDeps, x: Ref, y: Ref, evidence: string, validUntil: string | null = null): Promise<void> {
  if (refKey(x) === refKey(y)) throw new RelationError('자기 자신과는 이을 수 없어요.');
  for (const r of [x, y]) if (!(await loadNode(env, deps, r)).node) throw new RelationError(`${NODE_LABEL[r.type]} 원본을 찾지 못했어요.`);
  const [a, b] = refKey(x) < refKey(y) ? [x, y] : [y, x];
  await upsert(env, deps.now(), 'related', a, b, evidence, 'linked', validUntil);
}

/** 끊기: 직접 이은 것은 지우고, 원래 있던 연결은 끊은 표시를 남긴다. 설정값인 연결(목표·자동화·단계 작업)은 그 설정도 비운다 */
export async function cutRelation(env: Env, deps: AppDeps, t: RelType, a: Ref, b: Ref): Promise<void> {
  const now = deps.now();
  if (t === 'related') {
    if (!(await run(env.DB, `DELETE FROM relations WHERE id = ?`, relId(t, a, b))).meta.changes) throw new RelationError('이미 끊은 연결이에요.');
    return;
  }
  const e = (await explicitEdges(env, a)).find((x) => edgeKey(x.relType, x.a, x.b) === edgeKey(t, a, b));
  if (!e) throw new RelationError('이미 없는 연결이에요.');
  await upsert(env, now, t, a, b, e.evidence, 'cut', null);
  await applySource(env, now, t, a, b, false);
}

/** 되돌리기: 끊은 표시를 지우고 설정값을 되살린다. 그사이 다른 값을 골랐으면 덮어쓰지 않는다 */
export async function restoreRelation(env: Env, deps: AppDeps, t: RelType, a: Ref, b: Ref): Promise<void> {
  const r = await first<RelRow>(env.DB, `SELECT * FROM relations WHERE rel_type = ? AND a_type = ? AND a_id = ? AND b_type = ? AND b_id = ? AND state = 'cut'`, t, a.type, a.id, b.type, b.id);
  if (!r) throw new RelationError('끊어 둔 연결이 아니에요.');
  for (const x of [a, b]) if (!(await loadNode(env, deps, x)).node) throw new RelationError(`${NODE_LABEL[x.type]} 원본이 없어 되돌릴 수 없어요.`);
  if (!(await applySource(env, deps.now(), t, a, b, true, r.evidence))) throw new RelationError('그사이 다른 것으로 바꿔서 되돌리지 않았어요. 설정에서 직접 골라 주세요.');
  await run(env.DB, `DELETE FROM relations WHERE id = ?`, r.id);
}

async function applySource(env: Env, now: Date, t: RelType, a: Ref, b: Ref, on: boolean, evidence = ''): Promise<boolean> {
  const at = now.toISOString();
  if (t === 'project_goal' || t === 'project_workflow') {
    const col = t === 'project_goal' ? 'goal_id' : 'workflow_key';
    const r = on ? await run(env.DB, `UPDATE projects SET ${col} = ?, updated_at = ? WHERE id = ? AND (${col} IS NULL OR ${col} = ?)`, b.id, at, a.id, b.id) : await run(env.DB, `UPDATE projects SET ${col} = NULL, updated_at = ? WHERE id = ? AND ${col} = ?`, at, a.id, b.id);
    return r.meta.changes > 0;
  }
  if (t === 'step_task') {
    if (!on) await run(env.DB, `UPDATE goal_steps SET task_id = NULL WHERE goal_id = ? AND task_id = ?`, a.id, b.id);
    else {
      const title = /단계 “(.+)”에 연결한/.exec(evidence)?.[1];
      return (await run(env.DB, `UPDATE goal_steps SET task_id = ? WHERE goal_id = ? AND title = ? AND task_id IS NULL`, b.id, a.id, title ?? '')).meta.changes > 0;
    }
  }
  return true;
}

/** 직접 이을 때 고를 목록(종류별 최근 50개). 같은 이름도 합치지 않고 따로 보인다 */
export async function relationCandidates(env: Env, deps: AppDeps, type: NodeType): Promise<{ id: string; title: string }[]> {
  const now = deps.now();
  const t = async (sql: string) => all<{ id: string; title: string }>(env.DB, sql);
  switch (type) {
    case 'project':
      return (await featureOn(env.DB, 'projects')) ? t(`SELECT id, name AS title FROM projects ORDER BY updated_at DESC LIMIT 50`) : [];
    case 'goal':
      return t(`SELECT id, title FROM goals ORDER BY updated_at DESC LIMIT 50`);
    case 'task':
      return t(`SELECT id, title FROM agent_tasks ORDER BY created_at DESC LIMIT 50`);
    case 'memory':
      return (await all<{ id: string; title: string }>(env.DB, `SELECT id, text AS title FROM memories WHERE expires_at IS NULL OR expires_at > ? ORDER BY updated_at DESC LIMIT 50`, now.toISOString())).map((m) => ({ id: m.id, title: m.title.slice(0, 80) }));
    case 'life':
      return (await listLife(env, { includeEnded: true })).slice(0, 50).map((x) => ({ id: x.id, title: x.vendor ? `${x.name} · ${x.vendor}` : x.name }));
    case 'price':
      return (await listPrice(env, now)).slice(0, 50).map((x) => ({ id: x.id, title: `${x.name} · ${x.domain}` }));
    case 'person':
      return (await listPeople(env, now)).slice(0, 50).map((x) => ({ id: x.id, title: x.displayName }));
    case 'date':
      return (await listDates(env, now)).slice(0, 50).map((x) => ({ id: x.id, title: x.label }));
    case 'inbox':
      return (await listInbox(env, { limit: 50 })).filter((x) => x.status !== 'archived').map((x) => ({ id: x.id, title: x.title }));
    case 'workflow':
      return workflowList(env).map((w) => ({ id: w.key, title: w.label }));
  }
}

export function graphText(g: RelGraphDto): string {
  if (!g.nodes.length) return `“${g.root.title}”에 연결된 것이 없어요. 이름이 같다는 이유로 잇지 않아요.`;
  const by = new Map(g.nodes.map((n) => [`${n.type}:${n.id}`, n]));
  const name = (r: Ref) => by.get(refKey(r)) ?? (refKey(r) === refKey(g.root) ? g.root : null);
  const out = [`“${g.root.title}”에 연결된 것 ${g.nodes.length}개`];
  for (const e of g.edges.slice(0, 12)) {
    const a = name(e.a);
    const b = name(e.b);
    if (a && b) out.push(`— ${NODE_LABEL[a.type]} “${a.title}” ↔ ${NODE_LABEL[b.type]} “${b.title}” (${e.evidence})`);
  }
  if (g.truncated) out.push('더 있지만 가까운 것부터 일부만 보여 드려요.');
  if (g.hidden) out.push(`지워졌거나 만료된 연결 ${g.hidden}개는 뺐어요.`);
  return out.join('\n');
}

/** 하루 정리: 원본이 지워진 연결과 기간이 끝난 직접 연결을 지운다(근거 글이 남지 않게) */
export async function pruneRelations(env: Env, deps: AppDeps): Promise<number> {
  let n = (await run(env.DB, `DELETE FROM relations WHERE valid_until IS NOT NULL AND valid_until <= ?`, deps.now().toISOString())).meta.changes;
  const gone = new Map<string, boolean>();
  for (const r of await all<RelRow>(env.DB, `SELECT * FROM relations LIMIT 500`)) {
    for (const x of [{ type: r.a_type, id: r.a_id }, { type: r.b_type, id: r.b_id }] as Ref[]) {
      const k = refKey(x);
      if (!gone.has(k)) {
        const l = await loadNode(env, deps, x);
        gone.set(k, !l.node && l.gone);
      }
      if (gone.get(k)) {
        n += (await run(env.DB, `DELETE FROM relations WHERE id = ?`, r.id)).meta.changes;
        break;
      }
    }
  }
  return n;
}
