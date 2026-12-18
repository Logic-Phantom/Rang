import { describe, expect, it } from 'vitest';
import { OCR_MAX_BYTES, ocrImage, OcrError, ocrSupported } from '../../src/lib/ocr';

describe('R45-01 기기 OCR 경계', () => {
  it('너무 큰 사진은 읽지 않는다', async () => {
    const big = new Blob([new Uint8Array(OCR_MAX_BYTES + 1)]);
    await expect(ocrImage(big)).rejects.toMatchObject({ code: 'too_big' });
  });
  it('지원 안 되는 환경은 직접 입력 안내', async () => {
    expect(ocrSupported()).toBe(false); // node: createImageBitmap 없음
    const e = await ocrImage(new Blob([new Uint8Array(10)])).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(OcrError);
    expect((e as OcrError).code).toBe('unsupported');
    expect((e as OcrError).message).toContain('직접 입력');
  });
});
