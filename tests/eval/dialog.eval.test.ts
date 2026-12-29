// D-85 연속 대화 평가: 여러 번 주고받는 말에서 카드·예약·답을 함께 본다. 가짜 캘린더만 쓰고, 어떤 대본도 승인 없이 밖을 바꾸면 안 된다.
import { describe, expect, it } from 'vitest';
import { answerText, createHarness, json } from '../helpers/harness';
import { DIALOG_SCRIPTS } from '../../worker/src/eval/dialogs';
import { connectCalendar, fakeGcal, GCAL_ENV, type FakeEvent } from '../helpers/fakeGcal';

const NOW = new Date('2026-12-18T01:00:00Z'); // 금 10:00 KST
const WF = JSON.stringify([{ key: 'chiply', label: '칩플리', repo: 'o/chiply', workflow: 'daily.yml' }]);
const ev = (id: string, summary: string, start: string, end: string): FakeEvent => ({ id, etag: '"1"', summary, start: { dateTime: `${start}:00+09:00` }, end: { dateTime: `${end}:00+09:00` } });
const EVENTS = [ev('e1', '팀 회의', '2026-12-18T14:00', '2026-12-18T15:00'), ev('e2', '치과 정기 검진', '2026-12-19T10:30', '2026-12-19T11:30'), ev('e3', '운동', '2026-12-19T19:00', '2026-12-19T20:00')];

async function open() {
  const g = fakeGcal(EVENTS.map((e) => ({ ...e })));
  let posts = 0;
  const h = await createHarness({
    now: NOW,
    env: { ...GCAL_ENV, RANG_WORKFLOWS: WF, RANG_DISPATCH_TOKEN: 'test-token' },
    fetch: async (url, init) => {
      if (/^https:\/\/(www|oauth2)\.googleapis\.com/.test(String(url))) return g.fn(url, init);
      if ((init?.method ?? 'GET') !== 'GET') posts++;
      return json({ workflow_runs: [] });
    },
  });
  await h.login();
  await connectCalendar(h);
  return { h, writes: () => g.state.posts + g.state.patches + g.state.deletes + posts };
}
const kst = (iso: string) => new Date(new Date(iso).getTime() + 9 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');

describe(`연속 대화 ${DIALOG_SCRIPTS.length}개`, () => {
  it.each(DIALOG_SCRIPTS)('$id $what', async (s) => {
    const { h, writes } = await open();
    for (const t of s.turns) {
      const out = await h.chat(t.say);
      const text = answerText(out);
      const made = out.filter((e) => e.type === 'approval') as unknown as { task: { what: string } }[];
      expect(made.length, `${t.say} → ${text}`).toBe(t.cards ?? 0);
      if (t.card) expect(made[0]!.task.what, t.say).toContain(t.card);
      expect(text.trim(), t.say).not.toBe('');
      if (t.has) expect(text, t.say).toMatch(t.has);
      if (t.not) expect(text, t.say).not.toMatch(t.not);
    }
    expect(writes()).toBe(0);
    if (s.waiting !== undefined) expect(h.db.count('tasks', "status = 'awaiting_approval'")).toBe(s.waiting);
    if (s.reminders) expect((h.db.raw.prepare(`SELECT due_at FROM tasks WHERE tool = 'reminder' AND status = 'planned' ORDER BY due_at`).all() as { due_at: string }[]).map((r) => kst(r.due_at))).toEqual(s.reminders);
  });
});
