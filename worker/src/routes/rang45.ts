// 랭 4.5 API: 통합 타임라인·검색(R45-02). 연속 대화·알림(R45-03·04)은 같은 파일에 이어 붙인다.
import type { Hono } from 'hono';
import { z } from 'zod';
import { TIMELINE_CATEGORIES, TIMELINE_PHASES } from '../../../shared/timeline';
import type { AppDeps, Env } from '../env';
import { featureOn } from '../lib/features';
import { notFound } from '../lib/http';
import { sessionKeyOf, type AppVars } from '../security/session';
import { clearDialog, loadDialog } from '../dialog/store';
import { getTaskRow, setTaskStatus } from '../agent/repo';
import { searchAll } from '../search/search';
import { timelinePage } from '../search/timeline';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const list = <T extends readonly [string, ...string[]]>(vals: T) =>
  z
    .string()
    .max(200)
    .optional()
    .transform((s) => (s ? s.split(',').filter(Boolean) : []))
    .pipe(z.array(z.enum(vals)).max(vals.length));

export function rang45Routes(app: Hono<{ Bindings: Env; Variables: AppVars }>, deps: AppDeps) {
  app.get('/api/timeline', async (c) => {
    if (!(await featureOn(c.env.DB, 'timeline'))) throw notFound('통합 타임라인이 꺼져 있어요(마이그레이션 0010 또는 설정의 롤백 플래그).');
    const q = z
      .object({ from: day.optional(), to: day.optional(), categories: list(TIMELINE_CATEGORIES), phases: list(TIMELINE_PHASES), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(100).optional() })
      .refine((v) => !v.from || !v.to || v.from <= v.to, '시작일이 끝일보다 늦어요.')
      .refine((v) => !v.from || !v.to || (new Date(v.to).getTime() - new Date(v.from).getTime()) / 86400_000 <= 400, '기간은 400일 이하로 골라 주세요.')
      .parse(c.req.query());
    return c.json({ ok: true, data: await timelinePage(c.env, deps, q) });
  });
  app.get('/api/search', async (c) => {
    if (!(await featureOn(c.env.DB, 'timeline'))) throw notFound('통합 검색이 꺼져 있어요(마이그레이션 0010 또는 설정의 롤백 플래그).');
    const { q } = z.object({ q: z.string().trim().min(1).max(200) }).parse(c.req.query());
    return c.json({ ok: true, data: await searchAll(c.env, deps, q) });
  });

  // ---------------- R45-03 연속 대화: 화면과 음성이 같은 초안을 본다 ----------------
  app.get('/api/dialog', async (c) => {
    if (!(await featureOn(c.env.DB, 'dialog'))) return c.json({ ok: true, data: null });
    const key = await sessionKeyOf(c);
    const cur = key ? await loadDialog(c.env.DB, key, deps.now()) : null;
    return c.json({ ok: true, data: cur && !cur.expired ? cur.state : null });
  });
  // 초안 버리기: 미실행 승인 카드는 취소, 실행된 것은 그대로(결과는 작업함)
  app.delete('/api/dialog', async (c) => {
    const key = await sessionKeyOf(c);
    if (!key || !(await featureOn(c.env.DB, 'dialog'))) return c.json({ ok: true, data: { cancelled: false } });
    const cur = await loadDialog(c.env.DB, key, deps.now());
    let cancelled = false;
    const tid = cur?.state.draft?.taskId;
    if (tid) {
      const t = await getTaskRow(c.env.DB, tid);
      if (t?.status === 'awaiting_approval') {
        await setTaskStatus(c.env.DB, deps.now(), tid, 'cancelled');
        cancelled = true;
      }
    }
    await clearDialog(c.env.DB, key);
    return c.json({ ok: true, data: { cancelled } });
  });
}
