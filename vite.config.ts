import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
const req = createRequire(import.meta.url);
const { metaCsp } = req('./security.config.cjs');

/** Web build only: strict CSP + no-index meta tags (hosts should ALSO send the headers in deploy/). */
const webSecurity = (): Plugin => ({
  name: 'finplan-web-security',
  transformIndexHtml: (html) => html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${metaCsp}" />\n    <meta name="robots" content="noindex, nofollow, noarchive" />\n    <meta name="referrer" content="no-referrer" />`),
});

/** Every build gets an id; the web build also writes /version.json so open apps can tell a newer version is live. */
const BUILD = (process.env.GITHUB_SHA || '').slice(0, 12) || `local-${Date.now()}`;
const versionFile = (): Plugin => ({ name: 'finplan-version', generateBundle() { this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ build: BUILD, at: new Date().toISOString() }) }); } });

/** Website build only: self-hosted files of the on-device receipt reader (tesseract.js worker + wasm core + English and Indonesian data) under ocr/. Nothing is fetched from a CDN: the CSP stays closed. */
const OCR_FILES: { pkg: string; from: string; to: string }[] = [
  { pkg: 'tesseract.js', from: 'dist/worker.min.js', to: 'worker.min.js' },
  ...['', 'simd-', 'relaxedsimd-'].map((v) => ({ pkg: 'tesseract.js-core', from: `tesseract-core-${v}lstm.wasm.js`, to: `tesseract-core-${v}lstm.wasm.js` })),
  ...['eng', 'ind'].map((l) => ({ pkg: `@tesseract.js-data/${l}`, from: `4.0.0_best_int/${l}.traineddata.gz`, to: `lang/${l}.traineddata.gz` })),
];
const ocrAssets = (): Plugin => ({
  name: 'finplan-ocr-assets',
  generateBundle() {
    for (const f of OCR_FILES) this.emitFile({ type: 'asset', fileName: `ocr/${f.to}`, source: readFileSync(join(dirname(req.resolve(`${f.pkg}/package.json`)), f.from)) });
  },
});

// Modes: default → dist/ (Electron + Capacitor) · web → dist-web/ (hosting, hardened) · single → one-file preview
export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [react(), ...(mode === 'single' ? [viteSingleFile()] : []), ...(mode === 'web' ? [webSecurity(), versionFile(), ocrAssets()] : [])],
  define: { __BUILD__: JSON.stringify(BUILD), __OCR__: JSON.stringify(mode === 'web') }, // __OCR__: the on-device receipt reader ships with the website build only
  build: {
    outDir: mode === 'single' ? 'dist-single' : mode === 'web' ? 'dist-web' : 'dist',
    chunkSizeWarningLimit: 2000,
    sourcemap: false, // don't publish source maps
    // React in its own file: it stays cached across app updates (the single-file build has no chunks)
    rollupOptions: mode === 'single' ? {} : { output: { manualChunks: { 'react-vendor': ['react', 'react-dom', 'react/jsx-runtime'] } } },
  },
}));
