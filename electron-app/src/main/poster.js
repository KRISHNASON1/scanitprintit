/**
 * poster.js — Builds the printable A4 "Scan to print" counter poster.
 *
 * The artwork (icon, tagline, empty QR frame, "Scan It Print It" pill and the
 * three step cards) is a fixed template image. Only the shop name and the shop's
 * QR code are drawn on top, as sharp vector overlays.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const QRCode = require('qrcode');

// Template images (same layout, same size). Overlay boxes below are in this pixel space.
const TEMPLATE = { width: 1106, height: 1422 };
const TEMPLATE_FILES = {
  bw:    'qr-poster-template.webp',        // black and white, for mono laser printers
  color: 'qr-poster-template-color.webp',  // orange brand version, for colour printers
};

// Band between the top icon and the tagline.
const NAME_BOX = { top: 196, height: 84, width: 930 };
// Square centred inside the empty rounded frame (frame ≈ x 300–800, y 365–790).
const QR_BOX = { centerX: 551, centerY: 577, size: 330 };

const NAME_MAX_FONT_PX = 50; // starting size in page px; shrinks to fit one line
const NAME_MIN_FONT_PX = 18;

const templateDataUrlCache = {};

function findTemplatePath(file) {
  const candidates = [
    path.join(__dirname, '../../resources', file),
    path.join(__dirname, '../../../resources', file),
    process.resourcesPath ? path.join(process.resourcesPath, 'resources', file) : null,
  ].filter(Boolean);
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) throw new Error(`Poster template not found (${file})`);
  return found;
}

function getTemplateDataUrl(variant) {
  const file = TEMPLATE_FILES[variant] || TEMPLATE_FILES.bw;
  if (!templateDataUrlCache[file]) {
    const buf = fs.readFileSync(findTemplatePath(file));
    templateDataUrlCache[file] = `data:image/webp;base64,${buf.toString('base64')}`;
  }
  return templateDataUrlCache[file];
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const pctX = (px) => `${((px / TEMPLATE.width) * 100).toFixed(3)}%`;
const pctY = (px) => `${((px / TEMPLATE.height) * 100).toFixed(3)}%`;

/**
 * Returns a self-contained HTML document (no network access needed) for the poster.
 * Exposes `window.__posterReady` (a Promise) that resolves once the template image
 * has loaded and the shop name has been sized.
 */
async function buildPosterHtml({ shopName, shopUrl, variant = 'bw' }) {
  const qrSvg = await QRCode.toString(shopUrl, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });
  const name = escapeHtml((shopName || 'Your Shop').trim());

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<title>${name} — QR poster</title>
<style>
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 210mm; height: 297mm; background: #ffffff; overflow: hidden; }
  body { display: flex; align-items: center; justify-content: center;
         -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .poster { position: relative; width: 210mm; aspect-ratio: ${TEMPLATE.width} / ${TEMPLATE.height}; }
  .poster > img { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  .name {
    position: absolute; left: 50%; transform: translateX(-50%);
    top: ${pctY(NAME_BOX.top)}; height: ${pctY(NAME_BOX.height)}; width: ${pctX(NAME_BOX.width)};
    display: flex; align-items: center; justify-content: center;
    white-space: nowrap; overflow: hidden;
    font-family: "Segoe UI", "Helvetica Neue", Arial, sans-serif; font-weight: 800;
    letter-spacing: -0.01em; color: #000000; line-height: 1;
    font-size: ${NAME_MAX_FONT_PX}px;
  }
  .qr {
    position: absolute;
    left: ${pctX(QR_BOX.centerX - QR_BOX.size / 2)}; top: ${pctY(QR_BOX.centerY - QR_BOX.size / 2)};
    width: ${pctX(QR_BOX.size)}; aspect-ratio: 1 / 1; background: #ffffff;
  }
  .qr svg { width: 100%; height: 100%; display: block; shape-rendering: crispEdges; }
</style>
</head>
<body>
  <div class="poster">
    <img id="tpl" src="${getTemplateDataUrl(variant)}" alt="">
    <div class="name" id="name">${name}</div>
    <div class="qr">${qrSvg}</div>
  </div>
<script>
  window.__posterReady = new Promise(function (resolve) {
    function fit() {
      var el = document.getElementById('name');
      var size = ${NAME_MAX_FONT_PX};
      while ((el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight) && size > ${NAME_MIN_FONT_PX}) {
        size -= 1;
        el.style.fontSize = size + 'px';
      }
    }
    function done() { fit(); resolve(true); }
    var img = document.getElementById('tpl');
    var fontsReady = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
    fontsReady.then(function () {
      if (img.complete) done();
      else { img.onload = done; img.onerror = done; }
    });
  });
</script>
</body>
</html>`;
}

/**
 * Renders the poster to a one-page A4 PDF (Buffer) in a hidden, sandboxed window.
 * The PDF is then printed through native-print's printDocument like any order.
 */
async function renderPosterPdf({ shopName, shopUrl, variant = 'bw' }) {
  const { BrowserWindow } = require('electron');
  const htmlPath = path.join(os.tmpdir(), `sip_qr_poster_${crypto.randomUUID()}.html`);
  const win = new BrowserWindow({
    show: false, width: 794, height: 1123,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, javascript: true },
  });
  const withTimeout = (promise, ms, message) => {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })])
      .finally(() => clearTimeout(timer));
  };
  try {
    await fs.promises.writeFile(htmlPath, await buildPosterHtml({ shopName, shopUrl, variant }));
    await withTimeout(win.loadFile(htmlPath), 30000, 'QR poster page failed to load.');
    await withTimeout(win.webContents.executeJavaScript('window.__posterReady'), 30000, 'QR poster layout timed out.');
    const pdf = await withTimeout(win.webContents.printToPDF({
      pageSize: 'A4',
      printBackground: true,
      preferCSSPageSize: true,
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
    }), 30000, 'QR poster PDF export timed out.');
    if (pdf.length < 500) throw new Error('QR poster PDF export produced an empty file.');
    return pdf;
  } finally {
    if (!win.isDestroyed()) win.destroy();
    fs.unlink(htmlPath, () => {});
  }
}

module.exports = { buildPosterHtml, renderPosterPdf };
