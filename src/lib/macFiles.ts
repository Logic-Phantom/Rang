// 이 맥의 파일 도우미(scripts/mac-files.mjs, D-93)에 묻는다. 파일 이름은 브라우저와 맥 사이에서만 오가고 랭 서버로 보내지 않는다.
import type { FileKind, MacFolder } from '@shared/openApp';

const BASE = 'http://127.0.0.1:47321';
export interface MacFile {
  id: string;
  name: string;
  folder: string;
  modifiedAt: string | null;
  /** false 면 열지 않고 Finder 에서 보여만 준다 */
  canOpen: boolean;
}

/** 도우미가 꺼져 있거나 브라우저가 막으면 null */
async function post<T>(path: string, body: unknown): Promise<T | null> {
  try {
    // 처음에는 브라우저가 이 기기에 연결해도 되는지 묻는다 → 누를 시간을 준다
    const res = await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'omit', signal: AbortSignal.timeout(20_000) });
    return res.ok ? ((await res.json()) as { data: T }).data : null;
  } catch {
    return null;
  }
}
export const findMacFiles = (query: string, folder?: MacFolder, kind?: FileKind) => post<{ files: MacFile[]; total: number }>('/find', { query, folder, kind });
export const openMacFile = (id: string, reveal = false) => post<{ opened: boolean }>('/open', { id, reveal });
export const openMacFolder = (folder: MacFolder) => post<{ opened: boolean }>('/folder', { folder });
