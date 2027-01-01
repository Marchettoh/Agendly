// Copia in public/ocr i file del lettore di immagini (Tesseract.js) per l'import dei turni da screenshot.
// Sono serviti dal nostro dominio (niente CDN esterni, CSP 'self') e scaricati solo quando servono.
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const out = join(process.cwd(), 'public', 'ocr');
mkdirSync(out, { recursive: true });
const tess = dirname(require.resolve('tesseract.js/package.json'));
const core = dirname(require.resolve('tesseract.js-core/package.json', { paths: [tess] }));
const lang = dirname(require.resolve('@tesseract.js-data/eng/package.json'));

copyFileSync(join(tess, 'dist', 'worker.min.js'), join(out, 'worker.min.js'));
for (const f of readdirSync(core)) if (f.endsWith('.wasm.js')) copyFileSync(join(core, f), join(out, f));
const data = join(lang, '4.0.0_best_int', 'eng.traineddata.gz');
if (!existsSync(data)) throw new Error(`Manca ${data}`);
copyFileSync(data, join(out, 'eng.traineddata.gz'));
console.log('OCR pronto in public/ocr');
