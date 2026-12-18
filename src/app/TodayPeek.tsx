// R50-06 콘솔 펼침 영역의 오늘 계획: 펼쳤을 때만 읽는다(첫 화면 요청을 늘리지 않음). 전체는 /today.
import { useState } from 'react';
import type { DailyPlanDto } from '@shared/types';
import { COPY } from '@/copy';
import { api } from '@/lib/api';
import { linkHandler } from '@/lib/router';

const T = COPY.todayPeek;
export default function TodayPeek() {
  const [plan, setPlan] = useState<DailyPlanDto | null>(null);
  const [err, setErr] = useState('');
  const load = () =>
    api<{ plan: DailyPlanDto }>('/api/today')
      .then((d) => {
        setPlan(d.plan);
        setErr('');
      })
      .catch((e) => setErr((e as Error).message));
  return (
    <details className="today-peek" onToggle={(e) => e.currentTarget.open && void load()}>
      <summary className="mono">{T.title}</summary>
      {err && <p className="note">{err}</p>}
      {!err && !plan && <p className="note">{T.loading}</p>}
      {plan && (
        <>
          <p className="note">{plan.summary}</p>
          <ul>
            {plan.items.slice(0, 4).map((i) => (
              <li key={`${i.kind}:${i.title}:${i.at ?? ''}`}>{i.title}</li>
            ))}
          </ul>
        </>
      )}
      <a className="mono" href="/today" onClick={linkHandler}>
        {T.all}
      </a>
    </details>
  );
}
