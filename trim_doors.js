// Odstraní horní/dolní bílý pruh s label textem (např. "GZ1", "SZ", "PK").
// Neoperuje na bočních stranách (tam byly false positives u sklených dveří).

const fs = require('fs');
const path = require('path');
const { Jimp, intToRGBA } = require('jimp');

const DIR = path.join(__dirname, 'src', 'img', 'dvere');
const LIGHT_THRESHOLD = 225;
const MARGIN = 2;
// Řada se považuje za "čistě bílý label" jen když >= 99% pixelů je světlých (téměř pure white strip)
const PURE_ROW_RATIO = 0.99;
// Musí existovat aspoň tento počet souvislých pure-light řad nahoře / dole (jinak přeskočíme)
const MIN_LABEL_ROWS = 8;

function isLight(p) {
  return p.r >= LIGHT_THRESHOLD && p.g >= LIGHT_THRESHOLD && p.b >= LIGHT_THRESHOLD;
}

async function processFile(file) {
  const full = path.join(DIR, file);
  const img = await Jimp.read(full);
  const { width, height } = img.bitmap;
  const px = (x, y) => intToRGBA(img.getPixelColor(x, y));

  const rowLightRatio = (y) => {
    let n = 0;
    for (let x = 0; x < width; x++) if (isLight(px(x, y))) n++;
    return n / width;
  };

  // Klasifikuj řady
  const rows = new Array(height);
  for (let y = 0; y < height; y++) rows[y] = rowLightRatio(y) >= PURE_ROW_RATIO;

  // Pro určení "top ořezu": najdi poslední PURE-light řadu v souvislém bloku od shora,
  // který zahrnuje nebo blízko začátku je pure-light plocha.
  // Jednodušeji: najdi nejdelší pure-light blok začínající od y=0 (s tolerancí do 20 nesplňujících řad mezi).
  let topCut = -1;
  {
    let lastPure = -1;
    let gap = 0;
    for (let y = 0; y < Math.min(height, 80); y++) {
      if (rows[y]) { lastPure = y; gap = 0; }
      else { gap++; if (gap > 20) break; }
    }
    // Musí být aspoň MIN_LABEL_ROWS pure-light řad v prvních (lastPure+1) řadách
    if (lastPure >= 0) {
      let pureCount = 0;
      for (let y = 0; y <= lastPure; y++) if (rows[y]) pureCount++;
      if (pureCount >= MIN_LABEL_ROWS) topCut = lastPure;
    }
  }

  // Analogicky od spodu
  let bottomCut = -1;
  {
    let firstPure = -1;
    let gap = 0;
    for (let y = height - 1; y >= Math.max(0, height - 80); y--) {
      if (rows[y]) { firstPure = y; gap = 0; }
      else { gap++; if (gap > 20) break; }
    }
    if (firstPure >= 0) {
      let pureCount = 0;
      for (let y = firstPure; y < height; y++) if (rows[y]) pureCount++;
      if (pureCount >= MIN_LABEL_ROWS) bottomCut = firstPure;
    }
  }

  const top = topCut >= 0 ? Math.min(height - 1, topCut + 1) : 0;
  const bottom = bottomCut >= 0 ? Math.max(0, bottomCut - 1) : height - 1;
  const cropTop = Math.max(0, top - MARGIN);
  const cropBottom = Math.min(height - 1, bottom + MARGIN);
  const cropH = cropBottom - cropTop + 1;

  if (cropTop === 0 && cropBottom === height - 1) {
    return { file, skipped: true, reason: 'no label band' };
  }
  if (cropH < 40) {
    return { file, skipped: true, reason: 'would crop too much' };
  }

  img.crop({ x: 0, y: cropTop, w: width, h: cropH });
  await img.write(full);
  return {
    file,
    before: `${width}x${height}`,
    after: `${width}x${cropH}`,
    removed: `T${cropTop} B${height - 1 - cropBottom}`,
  };
}

(async () => {
  const files = fs.readdirSync(DIR).filter(f => /\.(jpe?g|png)$/i.test(f));
  let processed = 0, skipped = 0;
  for (const f of files) {
    try {
      const r = await processFile(f);
      if (r.skipped) {
        skipped++;
      } else {
        processed++;
        console.log(`TRIM ${f.padEnd(30)} ${r.before} -> ${r.after}  (${r.removed})`);
      }
    } catch (e) {
      console.log(`ERR  ${f}: ${e.message}`);
    }
  }
  console.log(`\nDone. Trimmed: ${processed}, skipped: ${skipped}, total: ${files.length}`);
})();
