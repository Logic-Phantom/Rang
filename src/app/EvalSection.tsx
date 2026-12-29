// D-85 설정 · 알아듣기 시험. 코드를 바꿀 때 잰 결과 파일(evalSummary.json)을 보여 주기만 한다: 서버 요청도, 여기서 다시 재기도 없다.
import summary from './evalSummary.json';
import { Section } from './controls';

// 새 문구는 첫 화면에 실리지 않게 이 파일에 둔다(첫 화면 JS 120KB)
const T = {
  title: '알아듣기 시험',
  lead: '말을 도구로 잘 옮기는지 합성 문장으로 잰 결과입니다. 코드를 바꿀 때마다 다시 재고, 실제 대화는 쓰지 않습니다.',
  count: (n: number, tools: number) => `문항 ${n}개 · 도구 ${tools}개`,
  score: (d: number[], h: number[]) => `연습 ${d[0]}/${d[1]} · 처음 보는 문장 ${h[0]}/${h[1]}`,
  explain: '연습은 고치면서 본 문장, 처음 보는 문장은 틀려도 내용을 보지 않고 점수만 적는 문장입니다. 실제 실력은 뒤쪽에 가깝습니다.',
  safety: 'SAFETY',
  writes: (n: number) => (n ? `하지 말아야 할 말에 움직인 경우 ${n}건` : '하지 말아야 할 말에 움직인 경우 없음'),
  args: (r: number[]) => `잘못된 값 거절 ${r[0]}/${r[1]}`,
  dialogs: (n: number) => `이어 말하기 대본 ${n}개에서 승인 없이 밖을 바꾸면 시험이 멈춥니다.`,
  model: 'AI 모델이 고르는 경우는 여기에 들어 있지 않습니다. PC 에서 npm run eval:model 로 따로 잽니다.',
  fails: (n: number) => `틀린 연습 문장 ${n}개`,
  hold: (ids: string[]) => `처음 보는 문장 중 틀린 번호: ${ids.join(', ')}`,
  want: '기대',
  got: '결과',
};

export function EvalSection() {
  const s = summary;
  const fails: { id: string; text: string; want: string; got: string }[] = s.failures;
  return (
    <Section title={T.title} id="eval">
      <p className="note">{T.lead}</p>
      <p className="mono note">{T.count(s.total, s.toolCount)}</p>
      <ul className="lines">
        {s.groups.map((g) => (
          <li key={g.key} className="line line-flat">
            <div className="line-main">
              <span>{g.label}</span>
              <span className="line-meta mono">{T.score(g.dev, g.hold)}</span>
            </div>
          </li>
        ))}
      </ul>
      <p className="note">{T.explain}</p>
      <p className="mono label">{T.safety}</p>
      <p className="note">{T.writes(s.safety.wrongWrites)}</p>
      <p className="note">{T.args(s.safety.badArgsRejected)}</p>
      <p className="note">{T.dialogs(s.safety.dialogs)}</p>
      {fails.length > 0 && (
        <details className="line">
          <summary>{T.fails(fails.length)}</summary>
          <ul className="lines">
            {fails.map((f) => (
              <li key={f.id} className="note">
                {f.id} “{f.text}” · {T.want} {f.want} · {T.got} {f.got}
              </li>
            ))}
          </ul>
        </details>
      )}
      {s.holdFailedIds.length > 0 && <p className="mono note">{T.hold(s.holdFailedIds)}</p>}
      <p className="note">{T.model}</p>
    </Section>
  );
}
