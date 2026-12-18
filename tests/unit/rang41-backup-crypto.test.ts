// R41-04: 백업 파일 암호화(기기 쪽, Web Crypto)
import { describe, expect, it } from 'vitest';
import { BackupCryptoError, decryptBackup, encryptBackup, MIN_ITERATIONS, readEnvelope } from '../../shared/backupCrypto';

const PW = 'correct-horse-battery';
const opts = { iterations: MIN_ITERATIONS };
const code = async (p: Promise<unknown>) => p.then(() => 'ok').catch((e: BackupCryptoError) => e.code);

describe('R41-04 백업 암호화', () => {
  it('왕복, 키 파라미터·버전을 파일에 남긴다', async () => {
    const text = await encryptBackup({ a: 1, 한글: '값' }, PW, opts);
    const env = readEnvelope(text);
    expect(env.v).toBe(1);
    expect(env.kdf).toMatchObject({ name: 'PBKDF2', hash: 'SHA-256', iterations: MIN_ITERATIONS });
    expect(env.cipher.name).toBe('AES-GCM');
    expect(text).not.toContain('한글');
    expect(await decryptBackup(text, PW)).toEqual({ a: 1, 한글: '값' });
  });
  it('파일마다 salt·nonce 가 다르다', async () => {
    const [a, b] = [readEnvelope(await encryptBackup({}, PW, opts)), readEnvelope(await encryptBackup({}, PW, opts))];
    expect(a.cipher.iv).not.toBe(b.cipher.iv);
    expect(a.kdf.salt).not.toBe(b.kdf.salt);
  });
  it('틀린 암호·본문 변조·머리말 변조는 모두 실패', async () => {
    const text = await encryptBackup({ x: 'secret' }, PW, opts);
    expect(await code(decryptBackup(text, 'wrong-password-1'))).toBe('password');
    const e = JSON.parse(text) as { ct: string; createdAt: string; kdf: { iterations: number } };
    const flip = e.ct.slice(0, 10) + (e.ct[10] === 'A' ? 'B' : 'A') + e.ct.slice(11);
    expect(await code(decryptBackup(JSON.stringify({ ...e, ct: flip }), PW))).toBe('password');
    expect(await code(decryptBackup(JSON.stringify({ ...e, createdAt: '2020-01-01T00:00:00.000Z' }), PW))).toBe('password');
  });
  it('짧은 암호·다른 형식·다른 버전·약한 반복 횟수는 거부', async () => {
    expect(await code(encryptBackup({}, 'short', opts))).toBe('weak');
    expect(await code(decryptBackup('{"hello":1}', PW))).toBe('format');
    const e = JSON.parse(await encryptBackup({}, PW, opts)) as Record<string, unknown>;
    expect(await code(decryptBackup(JSON.stringify({ ...e, v: 2 }), PW))).toBe('version');
    expect(await code(decryptBackup(JSON.stringify({ ...e, kdf: { ...(e.kdf as object), iterations: 1000 } }), PW))).toBe('format');
  });
});
