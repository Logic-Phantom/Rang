// 빠른 이동(Ctrl+K, Cmd+K, D-72): 화면 이동·기록 검색·Inbox 메모·모드. 승인·발송·삭제는 여기서 하지 않는다.
// 포커스 가두기·ESC·닫은 뒤 포커스 돌려주기는 브라우저의 <dialog> 가 한다.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ACTIVITY_MODES, MODE_LABEL, OVERLAY_MODES, type ModeStateDto } from '@shared/personal';
import { COPY } from '@/copy';
import { api } from '@/lib/api';
import { applyModes, useModes } from '@/lib/modes';
import { navigate } from '@/lib/router';
import { filterItems, LINKS, passSearch } from './palette';

/** 문구를 copy.ts 에 두면 첫 화면에 실려서, 열 때만 불러오는 이 파일에 둔다 */
const P = {
  title: COPY.nav.palette,
  placeholder: '화면, 모드, 검색어, 메모',
  close: '닫기',
  hint: '위아래 화살표로 고르고 Enter. 승인과 발송은 각 화면에서 합니다.',
  kinds: { go: '화면', mode: '모드', search: '검색', note: '메모' },
  search: (q: string) => `기록에서 “${q}” 찾기`,
  note: (q: string) => `Inbox에 “${q}” 저장`,
  noteSaved: 'Inbox에 저장했습니다.',
  noteDup: '같은 메모가 이미 있습니다.',
  modeStart: (m: string) => `${m} 모드 켜기`,
  modeEnd: (m: string) => `${m} 모드 끄기`,
  modeStarted: (m: string) => `${m} 모드를 켰습니다. 직접 끌 때까지 유지됩니다.`,
  modeEnded: (m: string) => `${m} 모드를 껐습니다.`,
};
interface Item {
  id: string;
  label: string;
  kind: string;
  run: () => void | Promise<void>;
}

export default function CommandPalette({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const modes = useModes(false);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  const items = useMemo<Item[]>(() => {
    const go = (href: string) => () => {
      ref.current?.close();
      navigate(href);
    };
    const mode = (m: (typeof ACTIVITY_MODES)[number] | (typeof OVERLAY_MODES)[number]): Item => {
      const on = modes.active.some((a) => a.mode === m);
      return {
        id: `mode-${m}`,
        label: on ? P.modeEnd(MODE_LABEL[m]) : P.modeStart(MODE_LABEL[m]),
        kind: P.kinds.mode,
        run: async () => {
          const r = await api<{ state: ModeStateDto }>(on ? `/api/modes/${m}` : '/api/modes', on ? { method: 'DELETE' } : { method: 'POST', body: { mode: m, minutes: null } });
          applyModes(r.state);
          setMsg(on ? P.modeEnded(MODE_LABEL[m]) : P.modeStarted(MODE_LABEL[m]));
        },
      };
    };
    const fixed: Item[] = [...LINKS.map((l) => ({ id: `go-${l.href}`, label: l.label, kind: P.kinds.go, run: go(l.href) })), ...(modes.on ? [...ACTIVITY_MODES, ...OVERLAY_MODES].map(mode) : [])];
    const t = q.trim();
    if (!t) return fixed;
    return [
      ...filterItems(fixed, t),
      {
        id: 'search',
        label: P.search(t),
        kind: P.kinds.search,
        run: () => {
          ref.current?.close();
          passSearch(t);
          navigate('/history');
        },
      },
      {
        id: 'note',
        label: P.note(t),
        kind: P.kinds.note,
        run: async () => {
          const r = await api<{ duplicateOf: string | null }>('/api/inbox', { method: 'POST', body: { type: 'text', text: t } });
          setQ('');
          setAt(0);
          setMsg(r.duplicateOf ? P.noteDup : P.noteSaved);
        },
      },
    ];
  }, [q, modes]);

  const run = async (it: Item | undefined) => {
    if (!it || busy) return;
    setBusy(true);
    setMsg('');
    try {
      await it.run();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const move = (n: number) => {
    const next = (at + n + items.length) % items.length;
    setAt(next);
    document.getElementById(`pal-${items[next]?.id}`)?.scrollIntoView({ block: 'nearest' });
  };
  const onKey = (e: React.KeyboardEvent) => {
    // 한글 조합을 끝내는 Enter 는 실행으로 보지 않는다
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown') move(1);
    else if (e.key === 'ArrowUp') move(-1);
    else if (e.key === 'Enter') void run(items[at]);
    else return;
    e.preventDefault();
  };

  return (
    <dialog ref={ref} className="palette" aria-label={P.title} onClose={onClose} onClick={(e) => e.target === e.currentTarget && ref.current?.close()}>
      <div className="palette-in">
        <div className="palette-head field">
          <input
            autoFocus
            type="text"
            value={q}
            maxLength={300}
            autoComplete="off"
            placeholder={P.placeholder}
            aria-label={P.title}
            role="combobox"
            aria-expanded="true"
            aria-controls="pal-list"
            aria-activedescendant={items[at] ? `pal-${items[at].id}` : undefined}
            onChange={(e) => {
              setQ(e.target.value);
              setAt(0);
            }}
            onKeyDown={onKey}
          />
          <button type="button" className="btn btn-sm" onClick={() => ref.current?.close()}>
            {P.close}
          </button>
        </div>
        <ul id="pal-list" className="palette-list" role="listbox" aria-label={P.title}>
          {items.map((it, i) => (
            <li key={it.id} id={`pal-${it.id}`} role="option" aria-selected={i === at} onPointerMove={() => i !== at && setAt(i)} onClick={() => void run(it)}>
              <span>{it.label}</span>
              <span className="mono note">{it.kind}</span>
            </li>
          ))}
        </ul>
        <p className="note palette-msg" role="status">
          {msg || P.hint}
        </p>
      </div>
    </dialog>
  );
}
