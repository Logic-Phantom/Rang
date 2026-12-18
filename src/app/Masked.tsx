// R50-04 프라이버시 모드: 민감 화면(기억·생활·기록)은 가려 두고, 직접 누를 때만 이번에 한해 보여 준다.
import { useState } from 'react';
import { COPY } from '@/copy';
import { useModes } from '@/lib/modes';

export function Masked({ children }: { children: React.ReactNode }) {
  const { policy } = useModes();
  const [shown, setShown] = useState(false);
  if (!policy.maskScreens || shown) return <>{children}</>;
  return (
    <main className="page" aria-label={COPY.modes.maskedTitle}>
      <section className="set-section">
        <h1 className="set-title">{COPY.modes.maskedTitle}</h1>
        <div className="set-body">
          <p className="note">{COPY.modes.maskedLead}</p>
          <button type="button" className="btn" onClick={() => setShown(true)}>
            {COPY.modes.reveal}
          </button>
        </div>
      </section>
    </main>
  );
}
