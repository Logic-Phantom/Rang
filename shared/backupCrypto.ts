// R41-04 백업 파일 암호화(사용자 기기에서, Web Crypto). 복구 암호는 서버로 보내지 않는다.
// - 키: 복구 암호 → PBKDF2-SHA-256(기본 600,000회, 무작위 16바이트 salt) → AES-256-GCM. 서버 키(RANG_ENCRYPTION_KEY)와 독립
// - 파일마다 무작위 12바이트 nonce. 머리말(형식·버전·KDF·알고리즘·시각)을 AAD 로 묶어 머리말 변조도 실패하게
// - 키 파라미터와 버전을 파일에 그대로 남긴다(나중에 반복 횟수를 올려도 옛 파일을 읽는다)
export const ENVELOPE_FORMAT = 'rang-backup-enc';
export const ENVELOPE_VERSION = 1;
export const DEFAULT_ITERATIONS = 600_000;
export const MIN_ITERATIONS = 100_000;
export const MIN_PASSWORD = 10;

export interface Envelope {
  format: typeof ENVELOPE_FORMAT;
  v: number;
  createdAt: string;
  kdf: { name: 'PBKDF2'; hash: 'SHA-256'; iterations: number; salt: string };
  cipher: { name: 'AES-GCM'; iv: string };
  ct: string;
}

export class BackupCryptoError extends Error {
  constructor(
    public code: 'format' | 'version' | 'password' | 'weak',
    message: string,
  ) {
    super(message);
  }
}

const te = new TextEncoder();
const td = new TextDecoder();
const b64 = (u: Uint8Array) => {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

function header(e: Omit<Envelope, 'ct'>): Uint8Array<ArrayBuffer> {
  return te.encode(JSON.stringify([e.format, e.v, e.createdAt, e.kdf.name, e.kdf.hash, e.kdf.iterations, e.kdf.salt, e.cipher.name, e.cipher.iv]));
}

async function deriveKey(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', te.encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function encryptBackup(payload: unknown, password: string, opts: { iterations?: number; now?: Date } = {}): Promise<string> {
  if (password.length < MIN_PASSWORD) throw new BackupCryptoError('weak', `복구 암호는 ${MIN_PASSWORD}자 이상이어야 해요.`);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const iterations = Math.max(MIN_ITERATIONS, opts.iterations ?? DEFAULT_ITERATIONS);
  const head: Omit<Envelope, 'ct'> = {
    format: ENVELOPE_FORMAT,
    v: ENVELOPE_VERSION,
    createdAt: (opts.now ?? new Date()).toISOString(),
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: b64(salt) },
    cipher: { name: 'AES-GCM', iv: b64(iv) },
  };
  const key = await deriveKey(password, salt, iterations);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: header(head) }, key, te.encode(JSON.stringify(payload))));
  return JSON.stringify({ ...head, ct: b64(ct) } satisfies Envelope);
}

/** 머리말만 읽기(암호 없이 만든 시각·버전을 보여 줄 때) */
export function readEnvelope(text: string): Envelope {
  let e: Envelope;
  try {
    e = JSON.parse(text) as Envelope;
  } catch {
    throw new BackupCryptoError('format', '랭 백업 파일이 아니에요.');
  }
  if (e?.format !== ENVELOPE_FORMAT || !e.kdf || !e.cipher || typeof e.ct !== 'string') throw new BackupCryptoError('format', '랭 백업 파일이 아니에요.');
  if (e.v !== ENVELOPE_VERSION) throw new BackupCryptoError('version', `지원하지 않는 백업 파일 버전(v${e.v})이에요.`);
  if (e.kdf.name !== 'PBKDF2' || e.kdf.hash !== 'SHA-256' || e.cipher.name !== 'AES-GCM' || e.kdf.iterations < MIN_ITERATIONS) throw new BackupCryptoError('format', '알 수 없는 암호 방식이에요.');
  return e;
}

export async function decryptBackup<T = unknown>(text: string, password: string): Promise<T> {
  const e = readEnvelope(text);
  const key = await deriveKey(password, unb64(e.kdf.salt), e.kdf.iterations);
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(e.cipher.iv), additionalData: header(e) }, key, unb64(e.ct));
    return JSON.parse(td.decode(pt)) as T;
  } catch {
    // GCM 은 틀린 암호와 변조를 구분하지 않는다(구분하면 공격자에게 힌트)
    throw new BackupCryptoError('password', '암호가 틀렸거나 파일이 바뀌었어요. 아무것도 복원하지 않았어요.');
  }
}
