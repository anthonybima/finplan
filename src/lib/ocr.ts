/**
 * On-device text recognition (tesseract.js, English + Indonesian) for receipt photos. Lazy-loaded: nothing of it is in the main bundle.
 * Website build only (__OCR__): the worker, the wasm core and the language data are served from this site under ocr/ (see vite.config.ts), so the strict CSP
 * stays closed and nothing leaves the device. The single-file preview, the desktop app and the phone app use Claude instead.
 */
export const ocrAvailable = () => typeof __OCR__ !== 'undefined' && __OCR__;

export async function ocrImages(blobs: Blob[], onProgress?: (s: string) => void, signal?: AbortSignal): Promise<string> {
  if (!ocrAvailable()) throw new Error('On-device reading is not included in this version of FinPlan. Use Claude, or the website.');
  const { createWorker } = await import('tesseract.js');
  const base = new URL('./ocr/', document.baseURI).href;
  let page = 0;
  onProgress?.('Loading the on-device reader…');
  const w = await createWorker(['eng', 'ind'], 1, {
    workerPath: base + 'worker.min.js', corePath: base, langPath: base + 'lang', workerBlobURL: false, cacheMethod: 'none',
    logger: (m: { status: string; progress: number }) => { if (m.status === 'recognizing text') onProgress?.(`Reading page ${page} of ${blobs.length}… ${Math.round(m.progress * 100)}%`); },
  });
  try {
    const out: string[] = [];
    for (const b of blobs) {
      if (signal?.aborted) throw new Error('Scan stopped.');
      page++;
      out.push((await w.recognize(b)).data.text);
    }
    return out.join('\n');
  } finally { await w.terminate(); }
}
