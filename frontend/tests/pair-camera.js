// A camera that sees one QR code, for the pairing tests: getUserMedia answers with a canvas showing
// it, and the browser's own barcode reader is removed so the vendored one (Safari's) is what runs.
import { qrEncode } from '../../packages/verify/src/qr.js';

/** @param {import('@playwright/test').BrowserContext} context */
export async function cameraSeeing(context) {
  await context.addInitScript(() => {
    delete globalThis.BarcodeDetector;
    navigator.mediaDevices.getUserMedia = async () => {
      const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 480;
      const paint = () => {
        const g = canvas.getContext('2d'); g.fillStyle = '#bbb'; g.fillRect(0, 0, 640, 480);
        const seen = globalThis.cameraSees; if (!seen) return;
        const size = seen.length; const px = Math.floor(400 / (size + 8));
        g.fillStyle = '#fff'; g.fillRect(100, 40, px * (size + 8), px * (size + 8)); g.fillStyle = '#000';
        seen.forEach((row, y) => row.forEach((dark, x) => { if (dark) g.fillRect(100 + (x + 4) * px, 40 + (y + 4) * px, px, px); }));
      };
      paint(); setInterval(paint, 50);
      globalThis.cameraOn = canvas.captureStream(20);
      return globalThis.cameraOn;
    };
  });
}

/** Point the page's camera at a QR code of `text`. */
export async function pointAt(page, text) {
  const code = qrEncode(text);
  const rows = (code.modules ?? code).map(row => [...row].map(Boolean));
  await page.evaluate(seen => { globalThis.cameraSees = seen; }, rows);
}
