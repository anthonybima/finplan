/**
 * PDF text on the device (pdfjs-dist, lazy-loaded). Lines are rebuilt from text items by y then x; a wide gap
 * between items becomes two spaces so columns stay separable. Nothing is uploaded, nothing is logged.
 * Worker: website build → real module worker served from the same origin; every other build (single file,
 * Electron, Capacitor) → pdfjs's in-thread "fake worker" (no blob/worker permission needed).
 */
export class PdfPasswordError extends Error {
  constructor(public kind: 'need' | 'wrong') { super(kind === 'need' ? 'This PDF needs a password' : 'Wrong password'); }
}
export interface PdfText { pages: string[][] }

let lib: Promise<any> | null = null;
function pdfjs(): Promise<any> {
  return (lib ||= (async () => {
    const m = await import('pdfjs-dist/build/pdf.mjs');
    if (import.meta.env.MODE === 'web') {
      m.GlobalWorkerOptions.workerPort = (await import('./pdfWorkerWeb')).webWorker();
    } else {
      (globalThis as any).pdfjsWorker = await import('pdfjs-dist/build/pdf.worker.min.mjs');
    }
    return m;
  })());
}

/** One page's items → lines (top to bottom, left to right). */
function toLines(items: any[]): string[] {
  const its = items.filter((i) => typeof i.str === 'string' && i.str.trim() !== '' && i.transform)
    .map((i) => ({ s: i.str as string, x: i.transform[4] as number, y: i.transform[5] as number, w: (i.width as number) || 0, h: Math.abs(i.transform[3]) || 8 }));
  its.sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: typeof its[] = [];
  for (const it of its) {
    const r = rows[rows.length - 1];
    if (r && Math.abs(r[0].y - it.y) <= Math.max(2, it.h * 0.4)) r.push(it); else rows.push([it]);
  }
  return rows.map((r) => {
    r.sort((a, b) => a.x - b.x);
    let out = r[0].s, end = r[0].x + r[0].w;
    for (const it of r.slice(1)) {
      const gap = it.x - end;
      out += (gap > it.h * 1.2 ? '   ' : gap > it.h * 0.15 ? ' ' : '') + it.s; // wide gap = new column
      end = it.x + it.w;
    }
    return out.replace(/\s+$/, '');
  }).filter(Boolean);
}

export async function pdfText(file: File | Blob, password?: string): Promise<PdfText> {
  const m = await pdfjs();
  const task = m.getDocument({ data: new Uint8Array(await file.arrayBuffer()), password, isEvalSupported: false, useSystemFonts: false, verbosity: 0 });
  let doc: any;
  try { doc = await task.promise; }
  catch (e: any) {
    if (e?.name === 'PasswordException') throw new PdfPasswordError(e.code === m.PasswordResponses.INCORRECT_PASSWORD ? 'wrong' : 'need');
    throw new Error('Could not read this PDF');
  }
  try {
    const pages: string[][] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const p = await doc.getPage(i);
      pages.push(toLines((await p.getTextContent()).items));
    }
    return { pages };
  } finally { void task.destroy(); }
}
