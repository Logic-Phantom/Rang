// R41-04 설정 > 백업과 복구. 첫 화면 용량을 지키려고 지연 로드한다(SettingsPage 의 lazy).
// 암호화·복호화는 이 기기에서만(shared/backupCrypto). 복구 암호는 서버로 보내지 않는다.
import { useEffect, useState } from 'react';
import { COPY } from '@/copy';
import { api, ApiError } from '@/lib/api';
import { Section } from './controls';
import { decryptBackup, encryptBackup, MIN_PASSWORD, readEnvelope } from '@shared/backupCrypto';

interface BackupInfo {
  version: number;
  scopes: { key: string; label: string; deleteConfirm: string }[];
  counts: Record<string, number>;
  deleteAllConfirm: string;
  log: { kind: string; scope: string; ok: boolean; error: string | null; at: string }[];
}
interface Preview {
  createdAt: string;
  scopes: string[];
  perTable: Record<string, { add: number; same: number; conflict: number }>;
  conflicts: { table: string; id: string; label: string }[];
}

const fmt = (iso: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
const errText = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : String(e));

export function BackupSection() {
  const B = COPY.backup;
  const [info, setInfo] = useState<BackupInfo | null | undefined>(undefined);
  const [pick, setPick] = useState<Record<string, boolean>>({});
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  // 복원
  const [file, setFile] = useState<string | null>(null);
  const [fileMeta, setFileMeta] = useState<string | null>(null);
  const [rpw, setRpw] = useState('');
  const [payload, setPayload] = useState<unknown>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [choices, setChoices] = useState<Record<string, 'replace' | 'skip'>>({});
  // 삭제
  const [delScope, setDelScope] = useState('memories');
  const [delConfirm, setDelConfirm] = useState('');

  const load = () =>
    api<BackupInfo>('/api/backup')
      .then((d) => {
        setInfo(d);
        setPick((p) => (Object.keys(p).length ? p : Object.fromEntries(d.scopes.map((s) => [s.key, true]))));
      })
      .catch(() => setInfo(null));
  useEffect(() => {
    void load();
  }, []);

  const doExport = async () => {
    const scopes = Object.keys(pick).filter((k) => pick[k]);
    if (pw.length < MIN_PASSWORD) return setMsg(B.weak(MIN_PASSWORD));
    if (pw !== pw2) return setMsg(B.mismatch);
    setBusy('export');
    setMsg(null);
    try {
      const data = await api<unknown>('/api/backup/export', { method: 'POST', body: { scopes } });
      const text = await encryptBackup(data, pw);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      a.download = `rang-backup-${new Date().toISOString().slice(0, 10)}.rangbak`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
      setPw('');
      setPw2('');
      setMsg(B.exported);
      void load();
    } catch (e) {
      setMsg(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const onFile = async (f: File | undefined) => {
    setPreview(null);
    setPayload(null);
    setMsg(null);
    if (!f) return setFile(null);
    if (f.size > 20 * 1024 * 1024) return setMsg(B.tooBig);
    const text = await f.text();
    try {
      const env = readEnvelope(text);
      setFile(text);
      setFileMeta(B.fileMeta(fmt(env.createdAt), env.v));
    } catch (e) {
      setFile(null);
      setMsg(errText(e));
    }
  };

  const doPreview = async () => {
    if (!file) return;
    setBusy('preview');
    setMsg(null);
    try {
      const p = await decryptBackup(file, rpw);
      const pre = await api<Preview>('/api/backup/restore/preview', { method: 'POST', body: { payload: p } });
      setPayload(p);
      setPreview(pre);
      setChoices({});
    } catch (e) {
      setMsg(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const doRestore = async () => {
    setBusy('restore');
    try {
      const r = await api<{ applied: Record<string, number>; skipped: number }>('/api/backup/restore', { method: 'POST', body: { payload, choices } });
      setMsg(B.restored(Object.values(r.applied).reduce((a, b) => a + b, 0), r.skipped));
      setPreview(null);
      setPayload(null);
      setFile(null);
      setRpw('');
      void load();
    } catch (e) {
      setMsg(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const doDelete = async () => {
    setBusy('delete');
    try {
      const counts = await api<Record<string, number>>('/api/backup/delete', { method: 'POST', body: { scope: delScope, confirm: delConfirm } });
      setMsg(B.deleted(Object.values(counts).reduce((a, b) => a + b, 0)));
      setDelConfirm('');
      void load();
    } catch (e) {
      setMsg(errText(e));
    } finally {
      setBusy(null);
    }
  };

  if (info === undefined) return null;
  const needConfirm = delScope === 'all' ? info?.deleteAllConfirm : info?.scopes.find((s) => s.key === delScope)?.deleteConfirm;
  const lastExport = info?.log.find((l) => l.kind === 'export' && l.ok);

  return (
    <Section title={B.title} id="backup">
      <p className="note">{B.lead}</p>
      {info === null && <p className="note">{B.off}</p>}
      {msg && (
        <p className="note" role="status">
          {msg}
        </p>
      )}
      {info && (
        <>
          <p className="mono label">{B.exportTitle}</p>
          <p className="mono note">{lastExport ? B.last(fmt(lastExport.at)) : B.never}</p>
          {info.scopes.map((s) => (
            <label key={s.key} className="check">
              <input type="checkbox" checked={!!pick[s.key]} onChange={(e) => setPick({ ...pick, [s.key]: e.target.checked })} />
              <span className="box" aria-hidden="true" />
              <span>
                {s.label} <span className="mono note">{info.counts[s.key] ?? 0}</span>
              </span>
            </label>
          ))}
          <div className="field">
            <label className="mono label" htmlFor="bk-pw">
              {B.password}
            </label>
            <input id="bk-pw" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
          </div>
          <div className="field">
            <label className="mono label" htmlFor="bk-pw2">
              {B.password2}
            </label>
            <input id="bk-pw2" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
          </div>
          <p className="note">{B.pwNote}</p>
          <div className="actions">
            <button className="btn" type="button" disabled={!!busy || !Object.values(pick).some(Boolean)} onClick={() => void doExport()}>
              {busy === 'export' ? B.working : B.export}
            </button>
          </div>

          <p className="mono label">{B.restoreTitle}</p>
          <div className="field">
            <label className="mono label" htmlFor="bk-file">
              {B.file}
            </label>
            <input id="bk-file" type="file" accept=".rangbak,application/json" onChange={(e) => void onFile(e.target.files?.[0])} />
          </div>
          {fileMeta && file && <p className="mono note">{fileMeta}</p>}
          {file && (
            <>
              <div className="field">
                <label className="mono label" htmlFor="bk-rpw">
                  {B.password}
                </label>
                <input id="bk-rpw" type="password" autoComplete="current-password" value={rpw} onChange={(e) => setRpw(e.target.value)} />
              </div>
              <div className="actions">
                <button className="btn" type="button" disabled={!!busy || !rpw} onClick={() => void doPreview()}>
                  {busy === 'preview' ? B.working : B.preview}
                </button>
              </div>
            </>
          )}
          {preview && (
            <>
              <p className="mono note">{B.previewHead(fmt(preview.createdAt))}</p>
              <ul className="lines">
                {Object.entries(preview.perTable).map(([t, v]) => (
                  <li key={t} className="line line-flat">
                    <div className="line-main">
                      <span className="mono">{t}</span>
                      <span className="line-meta mono">{B.stat(v.add, v.same, v.conflict)}</span>
                    </div>
                  </li>
                ))}
              </ul>
              {preview.conflicts.length > 0 && <p className="note">{B.conflictLead}</p>}
              <ul className="lines">
                {preview.conflicts.map((c) => {
                  const k = `${c.table}:${c.id}`;
                  return (
                    <li key={k} className="line line-flat">
                      <div className="line-main">
                        <span>{c.label}</span>
                        <span className="line-meta mono">{c.table}</span>
                      </div>
                      <div className="line-actions">
                        <select className="select-sm" aria-label={B.conflictPick} value={choices[k] ?? 'skip'} onChange={(e) => setChoices({ ...choices, [k]: e.target.value as 'replace' | 'skip' })}>
                          <option value="skip">{B.keep}</option>
                          <option value="replace">{B.replace}</option>
                        </select>
                      </div>
                    </li>
                  );
                })}
              </ul>
              <p className="note">{B.restoreNote}</p>
              <div className="actions">
                <button className="btn" type="button" disabled={!!busy} onClick={() => void doRestore()}>
                  {busy === 'restore' ? B.working : B.restore}
                </button>
              </div>
            </>
          )}

          <p className="mono label">{B.deleteTitle}</p>
          <div className="field">
            <label className="mono label" htmlFor="bk-del">
              {B.deleteScope}
            </label>
            <select id="bk-del" value={delScope} onChange={(e) => setDelScope(e.target.value)}>
              {info.scopes.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
              <option value="all">{B.all}</option>
            </select>
          </div>
          <div className="field">
            <label className="mono label" htmlFor="bk-confirm">
              {B.confirmLabel(needConfirm ?? '')}
            </label>
            <input id="bk-confirm" value={delConfirm} onChange={(e) => setDelConfirm(e.target.value)} />
          </div>
          <p className="note">{B.deleteNote}</p>
          <div className="actions">
            <button className="btn" type="button" disabled={!!busy || delConfirm.trim() !== needConfirm} onClick={() => void doDelete()}>
              {busy === 'delete' ? B.working : B.delete}
            </button>
          </div>
        </>
      )}
    </Section>
  );
}
