import { describe, expect, it } from 'vitest';
import { decryptShared } from '../../worker/src/security/crypto';
import { normalize } from '../../worker/src/connectors/morningbrief';

// MorningBrief(Python, rang_export.encrypt)가 테스트 전용 고정 열쇠(바이트 0~31)로 만든 실제 암호문.
const TEST_KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString('base64');
const FROM_PYTHON = 'v1.m4owSBi382jFsq6s.sIy5WVAZeU1gaC9VRIoT2joxYc94MrHHEz25epN9dovdsjlgDVj/nsJDHm7VMge3PupeQI/4m6nZTp0cteHgl3mzAUDTFs6MVg21o5dhRspE8psd2OkpQcYI0CUGrkaXq8qmsbm2mv9hLZHAtmMQfGqPa4ZJjpXIrBcvFkcd2Lz7ANvjE4RdkakmZzk7oCHXgOaHea4PcU51jBmMSxQKHn+k4r5JUna3d5VWdmyup3FOzTop/XKnG2fBJfoCsDByq2de2wza69bQcXpX++wUxCvB14EszHViGBnZ1/HiaNqdxSwc0EeI5JiA2T7B6RLwDQ==';

describe('MorningBrief 랭 내보내기 형식', () => {
  it('Python에서 암호화한 파일을 랭 Worker가 복호화한다', async () => {
    const plain = JSON.parse(await decryptShared(TEST_KEY, FROM_PYTHON));
    expect(plain.schema).toBe('rang-export.v1');
    const snap = normalize(plain, '2026-12-08');
    expect(snap.services.jarvis?.fresh).toBe(true);
    expect(snap.services.jarvis?.digest?.headline).toBe('맑음');
  });
  it('다른 열쇠로는 풀리지 않는다', async () => {
    await expect(decryptShared(Buffer.alloc(32).toString('base64'), FROM_PYTHON)).rejects.toThrow();
  });
});
