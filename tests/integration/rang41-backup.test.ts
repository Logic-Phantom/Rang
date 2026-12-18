// R41-04: 내보내기 → 기기 암호화 → 새 DB(다른 서버 키)에 복원 → 새 키로 다시 잠김. 변조·중단 시 기존 데이터 불변. 범위 삭제
import { describe, expect, it } from 'vitest';
import { createHarness } from '../helpers/harness';
import { decryptBackup, encryptBackup, MIN_ITERATIONS } from '../../shared/backupCrypto';
import { canonical, sha256hex } from '../../worker/src/lib/hash';
import { decryptSecret } from '../../worker/src/security/crypto';

const NOW = new Date('2026-12-18T00:00:00Z');
const PW = 'my-recovery-pass';
type Payload = { tables: Record<string, Record<string, unknown>[]>; checksum: string; scopes: string[]; counts: Record<string, number> };
const data = async <T>(r: Response | Promise<Response>) => ((await (await r).json()) as { data: T }).data;

async function seeded() {
  const h = await createHarness({ now: NOW });
  await h.login();
  const at = NOW.toISOString();
  h.db.raw.exec(`INSERT INTO memories (id, kind, text, source, pinned, created_at, updated_at) VALUES ('m1','preference','아침엔 커피','user_said',0,'${at}','${at}')`);
  await h.request('POST', '/api/holdings', { code: '000660', name: 'SK하이닉스', qty: 37, avg: 154321 });
  await h.request('POST', '/api/people', { displayName: '할머니', relationship: 'family' });
  await h.request('POST', '/api/routines', { title: '퇴근 알림', action: 'message', message: '퇴근', schedule: { type: 'weekdays', time: '18:00' } });
  h.db.raw.exec(`INSERT INTO agent_tasks (id, title, task_type, status, source, created_at, updated_at, idempotency_key, last_activity_at) VALUES ('t1','주간 점검','automation_check','queued','chat','${at}','${at}','k1','${at}')`);
  h.db.raw.exec(`INSERT INTO settings (key, value, updated_at) VALUES ('gcal.tokens','v1.secret.token','${at}'), ('agent.autoAllowed','["calendar_create"]','${at}'), ('user.style','{"tone":"polite"}','${at}')`);
  return h;
}

describe('R41-04 백업과 복구', () => {
  it('비밀·세션·승인 권한은 빠지고, 잠긴 칸은 풀어서 담긴다', async () => {
    const h = await seeded();
    const p = await data<Payload>(h.request('POST', '/api/backup/export', { scopes: ['memories', 'holdings', 'life', 'tasks', 'routines', 'settings'] }));
    const text = JSON.stringify(p);
    expect(text).not.toContain('gcal.tokens');
    expect(text).not.toContain('autoAllowed');
    expect(text).not.toContain('payload_enc');
    expect(Object.keys(p.tables)).not.toContain('sessions');
    expect(p.tables.settings!.map((r) => r.key)).toContain('user.style');
    expect(text).toContain('SK하이닉스');
    expect(h.db.count('backup_log', "kind = 'export' AND ok = 1")).toBe(1);
  });

  it('원래 서버 키 없이 새 DB 에서 복원 → 새 키로 다시 잠김, 루틴 멈춤·작업 일시정지', async () => {
    const a = await seeded();
    const file = await encryptBackup(await data<Payload>(a.request('POST', '/api/backup/export', { scopes: ['memories', 'holdings', 'life', 'tasks', 'routines'] })), PW, { iterations: MIN_ITERATIONS });
    const b = await createHarness({ now: NOW }); // 다른 RANG_ENCRYPTION_KEY
    expect(b.env.RANG_ENCRYPTION_KEY).not.toBe(a.env.RANG_ENCRYPTION_KEY);
    await b.login();
    const payload = await decryptBackup(file, PW);
    const pre = await data<{ perTable: Record<string, { add: number; conflict: number }> }>(b.request('POST', '/api/backup/restore/preview', { payload }));
    expect(pre.perTable.holdings).toMatchObject({ add: 1, conflict: 0 });
    const res = await b.request('POST', '/api/backup/restore', { payload });
    expect(res.status).toBe(200);
    const holdings = await data<{ name: string }[]>(b.request('GET', '/api/holdings'));
    expect(holdings.map((x) => x.name)).toEqual(['SK하이닉스']);
    const people = await data<{ displayName: string }[]>(b.request('GET', '/api/people'));
    expect(people.map((x) => x.displayName)).toContain('할머니');
    // 새 키로 잠겼다(옛 키로는 안 풀린다)
    const enc = b.db.get<{ payload: string }>(`SELECT payload FROM holdings`)!.payload;
    await expect(decryptSecret({ current: b.env.RANG_ENCRYPTION_KEY }, enc, 'rang-holding')).resolves.toContain('SK하이닉스');
    await expect(decryptSecret({ current: a.env.RANG_ENCRYPTION_KEY }, enc, 'rang-holding')).rejects.toThrow();
    expect(b.db.get<{ paused: number; next_run_at: string | null }>(`SELECT paused, next_run_at FROM routines`)).toEqual({ paused: 1, next_run_at: null });
    expect(b.db.get<{ status: string }>(`SELECT status FROM agent_tasks WHERE id = 't1'`)!.status).toBe('paused');
    expect(b.db.count('tasks', '1=1')).toBe(0); // 승인 카드는 옮기지 않는다
  });

  it('충돌은 기본 건너뛰기(지금 값 유지), 고른 항목만 바꾸기', async () => {
    const h = await seeded();
    const payload = await data<Payload>(h.request('POST', '/api/backup/export', { scopes: ['memories'] }));
    h.db.raw.exec(`UPDATE memories SET text = '아침엔 차' WHERE id = 'm1'`);
    const pre = await data<{ conflicts: { table: string; id: string; label: string }[] }>(h.request('POST', '/api/backup/restore/preview', { payload }));
    expect(pre.conflicts).toEqual([{ table: 'memories', id: 'm1', label: '아침엔 커피' }]);
    await h.request('POST', '/api/backup/restore', { payload });
    expect(h.db.get<{ text: string }>(`SELECT text FROM memories WHERE id = 'm1'`)!.text).toBe('아침엔 차');
    await h.request('POST', '/api/backup/restore', { payload, choices: { 'memories:m1': 'replace' } });
    expect(h.db.get<{ text: string }>(`SELECT text FROM memories WHERE id = 'm1'`)!.text).toBe('아침엔 커피');
  });

  it('변조된 내용·중간 실패는 아무것도 바꾸지 않는다', async () => {
    const h = await seeded();
    const payload = await data<Payload>(h.request('POST', '/api/backup/export', { scopes: ['memories', 'holdings'] }));
    h.db.raw.exec(`DELETE FROM memories`);
    h.db.raw.exec(`DELETE FROM holdings`);
    // ① 체크섬이 맞지 않음
    const tampered = structuredClone(payload);
    tampered.tables.memories![0]!.text = '바뀐 기억';
    const r1 = await h.request('POST', '/api/backup/restore', { payload: tampered });
    expect(r1.status).toBe(400);
    expect(((await r1.json()) as { error: { details: { code: string } } }).error.details.code).toBe('tampered');
    // ② 체크섬은 맞지만 마지막 행이 제약을 어김 → batch 전체 되돌림
    const broken = structuredClone(payload);
    broken.tables.memories!.push({ ...broken.tables.memories![0]!, id: 'm2', kind: 'not-a-kind' });
    broken.checksum = await sha256hex(canonical(broken.tables), 32);
    const r2 = await h.request('POST', '/api/backup/restore', { payload: broken });
    expect(r2.status).toBe(400);
    expect(((await r2.json()) as { error: { details: { code: string } } }).error.details.code).toBe('failed');
    expect(h.db.count('memories', '1=1')).toBe(0);
    expect(h.db.count('holdings', '1=1')).toBe(0);
    expect(h.db.count('backup_log', "kind = 'restore' AND ok = 0")).toBe(2);
  });

  it('범위 삭제·전체 삭제는 확인 문구가 맞을 때만, 로그인은 유지', async () => {
    const h = await seeded();
    const info = await data<{ scopes: { key: string; deleteConfirm: string }[]; deleteAllConfirm: string }>(h.request('GET', '/api/backup'));
    expect((await h.request('POST', '/api/backup/delete', { scope: 'memories', confirm: '삭제' })).status).toBe(400);
    expect(h.db.count('memories', '1=1')).toBe(1);
    const mem = info.scopes.find((s) => s.key === 'memories')!.deleteConfirm;
    expect((await h.request('POST', '/api/backup/delete', { scope: 'memories', confirm: mem })).status).toBe(200);
    expect(h.db.count('memories', '1=1')).toBe(0);
    expect(h.db.count('holdings', '1=1')).toBe(1);
    expect((await h.request('POST', '/api/backup/delete', { scope: 'all', confirm: info.deleteAllConfirm })).status).toBe(200);
    expect(h.db.count('holdings', '1=1') + h.db.count('people', '1=1') + h.db.count('routines', '1=1') + h.db.count('agent_tasks', '1=1')).toBe(0);
    // 비밀 설정(연결 토큰)·세션은 남아 로그인·연동이 끊기지 않는다
    expect(h.db.count('settings', "key = 'gcal.tokens'")).toBe(1);
    expect((await h.request('GET', '/api/backup')).status).toBe(200);
  });
});
