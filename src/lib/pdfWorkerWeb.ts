// Website build only: the pdf.js worker as a same-origin asset (CSP worker-src 'self').
export const webWorker = () => new Worker(new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url), { type: 'module' });
