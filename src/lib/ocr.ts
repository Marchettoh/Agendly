import type { OcrWord } from './turni';

/**
 * Legge il testo di uno screenshot del foglio orari nel browser (Tesseract.js, nessun servizio esterno).
 * I file del motore stanno in /ocr (scripts/copy-ocr.mjs) e si scaricano solo al primo uso (~5 MB),
 * poi restano in cache nel browser.
 */

/** Ingrandisce e porta in bianco/nero: le celle colorate (intestazioni azzurre, nomi in giallo) altrimenti si perdono. */
async function prepare(file: Blob): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(2, 4000 / Math.max(bmp.width, 1));
  const w = Math.round(bmp.width * scale);
  const h = Math.round(bmp.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Il browser non riesce a leggere l’immagine.');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const v = gray < 110 ? 0 : 255;
    d[i] = d[i + 1] = d[i + 2] = v;
    d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Immagine non leggibile'))), 'image/png'));
}

export interface OcrSession {
  read: (file: Blob) => Promise<OcrWord[][]>;
  close: () => Promise<void>;
}

export async function openOcr(): Promise<OcrSession> {
  const { createWorker } = await import('tesseract.js');
  const base = `${window.location.origin}/ocr`;
  const worker = await createWorker('eng', 1, { workerPath: `${base}/worker.min.js`, corePath: base, langPath: base, workerBlobURL: false });
  return {
    read: async (file) => {
      const { data } = await worker.recognize(await prepare(file), {}, { blocks: true });
      const lines: OcrWord[][] = [];
      for (const b of data.blocks ?? []) for (const p of b.paragraphs) for (const l of p.lines) lines.push(l.words.map((w) => ({ text: w.text, x0: w.bbox.x0, x1: w.bbox.x1 })));
      return lines;
    },
    close: async () => {
      await worker.terminate();
    },
  };
}
