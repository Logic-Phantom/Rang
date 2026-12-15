// 보유 종목: 행마다 {code,name,qty,avg} 를 AES-GCM 암호문 하나로 저장한다.
import { z } from 'zod';
import type { Env } from '../env';
import { all, run } from '../lib/db';
import { newId } from '../lib/time';
import { decryptSecret, encryptSecret } from '../security/crypto';

export const holdingInput = z.object({
  code: z.string().trim().regex(/^[0-9A-Za-z.]{1,12}$/),
  name: z.string().trim().min(1).max(30),
  qty: z.number().positive().max(1e9),
  avg: z.number().positive().max(1e10),
});
export type HoldingInput = z.infer<typeof holdingInput>;
export type Holding = HoldingInput & { id: string };

const ring = (env: Env) => ({ current: env.RANG_ENCRYPTION_KEY, previous: env.RANG_ENCRYPTION_KEY_PREVIOUS });

export async function listHoldings(env: Env): Promise<Holding[]> {
  const rows = await all<{ id: string; payload: string }>(env.DB, `SELECT id, payload FROM holdings ORDER BY created_at`);
  const out: Holding[] = [];
  for (const r of rows) {
    try {
      out.push({ id: r.id, ...(JSON.parse(await decryptSecret(ring(env), r.payload, 'rang-holding')) as HoldingInput) });
    } catch {
      /* 키가 바뀌어 못 읽는 행은 건너뛴다 */
    }
  }
  return out;
}

export async function addHolding(env: Env, now: Date, h: HoldingInput): Promise<Holding> {
  const id = newId('hold');
  await run(env.DB, `INSERT INTO holdings (id, payload, created_at) VALUES (?,?,?)`, id, await encryptSecret(ring(env), JSON.stringify(h), 'rang-holding'), now.toISOString());
  return { id, ...h };
}

export async function deleteHolding(env: Env, id: string): Promise<boolean> {
  return (await run(env.DB, `DELETE FROM holdings WHERE id = ?`, id)).meta.changes > 0;
}
