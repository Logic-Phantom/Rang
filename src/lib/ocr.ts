// R45-01 사진 글자 읽기(기기 안에서). tesseract.js 를 처음 쓸 때만 불러온다(첫 화면 용량에 안 들어감).
// 엔진·한국어 데이터는 같은 출처 /ocr/ 에서 받는다(외부 CDN·서버 업로드 없음 → 사진은 기기 밖으로 나가지 않는다).
export const OCR_MAX_BYTES = 10 * 1024 * 1024;
export const OCR_MAX_SIDE = 2400;

export class OcrError extends Error {
  constructor(
    public code: 'too_big' | 'unsupported' | 'offline' | 'cancelled' | 'empty' | 'failed',
    message: string,
  ) {
    super(message);
  }
}

export const OCR_MESSAGE: Record<OcrError['code'], string> = {
  too_big: '10MB 보다 큰 사진은 읽지 않아요. 줄여서 다시 올려 주세요.',
  unsupported: '이 기기·브라우저는 사진 글자 읽기를 지원하지 않아요. 내용을 직접 입력해 주세요.',
  offline: '글자 읽기 파일을 받지 못했어요(오프라인?). 내용을 직접 입력해 주세요.',
  cancelled: '글자 읽기를 멈췄어요.',
  empty: '사진에서 글자를 찾지 못했어요. 내용을 직접 입력해 주세요.',
  failed: '사진 글자를 읽지 못했어요. 내용을 직접 입력해 주세요.',
};

export function ocrSupported(): boolean {
  return typeof WebAssembly === 'object' && typeof Worker === 'function' && typeof createImageBitmap === 'function';
}

/** 긴 변을 OCR_MAX_SIDE 로 줄이고 흑백 PNG 로(인식률·속도) */
async function prepare(file: Blob): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, OCR_MAX_SIDE / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale);
  const h = Math.round(bmp.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new OcrError('unsupported', OCR_MESSAGE.unsupported);
  ctx.filter = 'grayscale(1) contrast(1.2)';
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new OcrError('failed', OCR_MESSAGE.failed))), 'image/png'));
}

export async function ocrImage(file: Blob, opts: { signal?: AbortSignal; onProgress?: (ratio: number) => void } = {}): Promise<{ text: string; confidence: number }> {
  if (file.size > OCR_MAX_BYTES) throw new OcrError('too_big', OCR_MESSAGE.too_big);
  if (!ocrSupported()) throw new OcrError('unsupported', OCR_MESSAGE.unsupported);
  const img = await prepare(file);
  if (opts.signal?.aborted) throw new OcrError('cancelled', OCR_MESSAGE.cancelled);
  let mod: typeof import('tesseract.js');
  try {
    mod = await import('tesseract.js');
  } catch {
    throw new OcrError('offline', OCR_MESSAGE.offline);
  }
  let worker: Awaited<ReturnType<typeof mod.createWorker>> | null = null;
  const onAbort = () => void worker?.terminate();
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    worker = await mod.createWorker('kor', 1, {
      workerPath: '/ocr/worker.min.js',
      corePath: '/ocr/core',
      langPath: '/ocr/lang',
      workerBlobURL: false,
      logger: (m: { status: string; progress: number }) => {
        if (m.status === 'recognizing text') opts.onProgress?.(m.progress);
      },
    });
    if (opts.signal?.aborted) throw new OcrError('cancelled', OCR_MESSAGE.cancelled);
    const { data } = await worker.recognize(img);
    const text = data.text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!text) throw new OcrError('empty', OCR_MESSAGE.empty);
    return { text, confidence: Math.round(data.confidence) };
  } catch (err) {
    if (err instanceof OcrError) throw err;
    if (opts.signal?.aborted) throw new OcrError('cancelled', OCR_MESSAGE.cancelled);
    throw new OcrError(/fetch|network|load/i.test(String((err as Error)?.message ?? err)) ? 'offline' : 'failed', OCR_MESSAGE.failed);
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
    await worker?.terminate().catch(() => undefined);
  }
}
