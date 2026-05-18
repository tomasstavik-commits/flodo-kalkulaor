// Vygeneruje .ico z FLO/DO stacked loga.
// Výstup: src/flodo_icon.ico (nahradí existující)

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const pngToIco = require('png-to-ico').default;

// SVG: čtvercový, tmavý pozadí + jemný zlatý okraj + FLO/DO ve zlatém gradientu
function svgForSize(size) {
  const r = Math.round(size * 0.18); // rounded corners
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#1d1d22"/>
      <stop offset="100%" stop-color="#0a0a0c"/>
    </linearGradient>
    <linearGradient id="gold" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#f0c575"/>
      <stop offset="100%" stop-color="#c9963a"/>
    </linearGradient>
  </defs>
  <!-- background -->
  <rect x="4" y="4" width="248" height="248" rx="46" ry="46" fill="url(#bg)" stroke="url(#gold)" stroke-width="3"/>
  <!-- text FLO / DO -->
  <g font-family="Arial Black, Helvetica, Arial, sans-serif" font-weight="900" text-anchor="middle" letter-spacing="4" fill="url(#gold)">
    <text x="128" y="112" font-size="82">FLO</text>
    <text x="128" y="214" font-size="82">DO</text>
  </g>
  <!-- separator line -->
  <line x1="62" y1="130" x2="194" y2="130" stroke="url(#gold)" stroke-width="2" opacity="0.45"/>
</svg>`;
}

async function main() {
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const buffers = [];
  for (const s of sizes) {
    const png = await sharp(Buffer.from(svgForSize(s))).resize(s, s).png().toBuffer();
    buffers.push(png);
    console.log(`Generated PNG ${s}×${s} (${png.length} B)`);
  }
  const ico = await pngToIco(buffers);
  const out = path.join(__dirname, 'src', 'flodo_icon.ico');
  // Záloha stávajícího souboru
  if (fs.existsSync(out)) {
    fs.copyFileSync(out, out + '.bak');
    console.log('Backed up existing icon → flodo_icon.ico.bak');
  }
  fs.writeFileSync(out, ico);
  console.log(`Wrote ${out} (${ico.length} B)`);
  // Pro kontrolu ulož i náhled v PNG
  const previewPng = await sharp(Buffer.from(svgForSize(256))).resize(256, 256).png().toBuffer();
  fs.writeFileSync(path.join(__dirname, 'src', 'flodo_icon_preview.png'), previewPng);
  console.log('Wrote preview PNG at src/flodo_icon_preview.png');
}

main().catch(e => { console.error(e); process.exit(1); });
