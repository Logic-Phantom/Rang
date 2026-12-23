// 설정 → 다른 AI 앱에 랭 연결(MCP, D-63): 주소와 연결된 앱을 보여 주고 끊는다. 연결은 앱 쪽에서 시작한다
import { useEffect, useState } from 'react';
import type { McpStatusDto } from '@shared/types';
import { COPY } from '@/copy';
import { api } from '@/lib/api';
import { kstDate } from '@/lib/time';
import { Section } from './controls';

export function McpSection({ onMsg }: { onMsg: (m: string) => void }) {
  const T = COPY.settings;
  const [st, setSt] = useState<McpStatusDto | null>(null);
  const [failed, setFailed] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  useEffect(() => {
    api<McpStatusDto>('/api/mcp/status')
      .then(setSt)
      .catch(() => setFailed(true));
  }, []);
  const disconnect = async (id: string) => {
    try {
      setSt(await api<McpStatusDto>(`/api/mcp/connections/${encodeURIComponent(id)}/disconnect`, { method: 'POST' }));
      onMsg(T.saved);
    } catch (e) {
      onMsg((e as Error).message);
    }
    setConfirm(null);
  };
  return (
    <Section title={T.sections.mcp}>
      <p className="note">{T.mcpLead} 제안을 허용한 앱은 확인할 항목, 결정 후보, 알림 승인 카드를 보낼 수 있습니다. 직접 확인해야 저장되거나 예약됩니다.</p>
      {failed && (
        <p className="alert-line" role="status">
          <span className="mono">!</span>
          {T.mcpFailed}
        </p>
      )}
      {st && !st.enabled && <p className="mono">{T.mcpOff}</p>}
      {st?.url && <p className="note break">{T.mcpUrl(st.url)}</p>}
      {st?.enabled && st.connections.length === 0 && <p className="mono">{T.mcpNone}</p>}
      {st?.connections.map((c) => (
        <div key={c.id} className="field">
          <p className="break">
            {c.name} <span className="mono note">{T.mcpFrom(c.domain)}</span>
          </p>
          <p className="note">{T.mcpTools(c.tools)}</p>
          <p className="mono note">{T.mcpWhen(kstDate(c.createdAt), c.expiresAt && kstDate(c.expiresAt))}</p>
          <div className="actions">
            {confirm === c.id ? (
              <>
                <span className="mono note">{T.mcpConfirm}</span>
                <button className="btn btn-primary" type="button" onClick={() => void disconnect(c.id)}>
                  {T.mcpDisconnect}
                </button>
                <button className="btn" type="button" onClick={() => setConfirm(null)}>
                  {COPY.memory.confirmNo}
                </button>
              </>
            ) : (
              <button className="btn" type="button" onClick={() => setConfirm(c.id)}>
                {T.mcpDisconnect}
              </button>
            )}
          </div>
        </div>
      ))}
    </Section>
  );
}
