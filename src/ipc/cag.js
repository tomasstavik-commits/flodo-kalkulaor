'use strict'
const { ipcMain, dialog, shell } = require('electron')
const path = require('path')
const fs = require('fs')
const os = require('os')
const logger = require('../lib/logger')

// ── Mapovací tabulky ─────────────────────────────────────────────

const ZAMEK_MAP = {
  'BB':            'OZ',
  'WC':            'WC',
  'PZ':            'FAB',
  'FAB X57':       'FAB_X57',
  'KFV':           'KFV_BS2500_háky',
  'bez zámku':     'bez_zámku',
  'OZ bez klíče':  'OZ_bez_otvor_klíč',
  'WC bez klíče':  'WC_bez_otvor_klíč',
  'FAB bez klíče': 'FAB_bez_otvor_klíč',
}

const UPRAVA_MAP = {
  'none':    '1kř.otočné falcové do FABI',
  'bezfalc': '1kř.otočné bezfalcové do FABI',
  'reverz':  '1kř.otočné reverzní do FABI 45mm',
}

const FALC_MAP    = { 'none': 'falcová',       'bezfalc': 'bezfalcová',       'reverz': 'reverzní' }
const HRANA_MAP   = { 'none': 'falc_standard', 'bezfalc': 'bezfalc_standard', 'reverz': 'falc_reverzní' }
const OTEV_MAP    = {
  'none':    'pro_1kř_otočné_falcové_dv.',
  'bezfalc': 'pro_1kř_otočné_bezfalcové_dv.',
  'reverz':  'pro_1kř_otočné_reverzní_dv.',
}

const SKLO_MAP = {
  'Kůra čirá 4mm':               'kůra čirá',
  'Float čirý 4mm':              'float (čiré sklo)',
  'Činčila čirá 4mm':            'činčila čirá',
  'Crepi čiré 4mm':              'crepi',
  'Matelux – lept. mat. 4mm':    'matelux (matné)',
  'Flutes čirý 4mm':             'flutes čirý',
  'Planibel bronz 4mm':          'planibel bronz',
  'Planibel šedý 4mm':           'planibel šedý',
  'Zrcadlo 4mm':                 'zrcadlo',
  'Float čirý 6mm':              'float (čiré sklo)',
  'Float čirý 8mm':              'float (čiré sklo)',
  'Flutes matný 4mm':            'flutes matný',
  'Mastersoft 4mm':              'mastersoft',
  'Matelux bronz 4mm':           'matelux bronz',
  'Connex čirý 4,5mm':           'connex čirý',
  'Connex mléčný 4,5mm':         'connex mléčný ',
  'Float extra čirý 6mm':        'float (čiré sklo)',
  'Satináto bílé 6mm':           'mastersoft',
  'Satináto 8mm':                'mastersoft',
  'Connex float/satináto 8,5mm': 'connex čirý',
  'Altdeutsch čirý 4mm':         'altdeutsch čirý',
  'Connex čirý 6,5mm':           'connex čirý',
  'Connex mléčný 6,5mm':         'connex mléčný ',
  'Connex čirý 8,5mm':           'connex čirý',
  'Connex mléčný 8,5mm':         'connex mléčný ',
}

// ── Pomocné funkce ────────────────────────────────────────────────

function povrchMap(surface, dekor) {
  if (!surface) return ''
  const full = (surface + (dekor ? ' ' + dekor : '')).trim()
  return full
    .replace(/^laminát real\b/i, 'CPL real')
    .replace(/^laminát plus\b/i, 'CPL plus')
    .replace(/^laminát\b/i, 'CPL')
}

/**
 * Převede cm z kalkulátoru na string pro dropdown šablony
 * Dropdown má hodnoty: '60 mm', '70 mm', ..., '540 mm'
 */
function tloustkaZ(cm) {
  const val = parseFloat(cm)
  if (!val || isNaN(val)) return ''
  const mm = Math.round(val * 10)
  const mmRounded = Math.round(mm / 10) * 10
  return (mmRounded >= 60 && mmRounded <= 540 ? mmRounded : mm) + ' mm'
}

// ── XML cell builder ──────────────────────────────────────────────

function makeCellRe(cellRef) {
  return new RegExp(
    '<c r="' + cellRef.replace(/([.*+?^=!:${}()|[\]/\\])/g, '\\$1') + '"([^>]*)(?:' +
    '/>|>(?:[^<]|<(?!c ))*?<\\/c>)'
  )
}

function buildXmlEditor(xmlRef) {
  const setCell = (cellRef, value) => {
    if (value === null || value === undefined || value === '') return
    const escaped = String(value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    const re = makeCellRe(cellRef)
    const m = re.exec(xmlRef.xml)
    if (!m) { logger.warn('[CAG] buňka nenalezena:', cellRef); return }
    const s = m[1].match(/s="(\d+)"/)?.[1] || '0'
    xmlRef.xml = xmlRef.xml.slice(0, m.index) +
      `<c r="${cellRef}" s="${s}" t="inlineStr"><is><t>${escaped}</t></is></c>` +
      xmlRef.xml.slice(m.index + m[0].length)
  }

  const setCellNum = (cellRef, value) => {
    if (value === null || value === undefined) return
    const re = makeCellRe(cellRef)
    const m = re.exec(xmlRef.xml)
    if (!m) { logger.warn('[CAG] buňka nenalezena:', cellRef); return }
    const s = m[1].match(/s="(\d+)"/)?.[1] || '0'
    xmlRef.xml = xmlRef.xml.slice(0, m.index) +
      `<c r="${cellRef}" s="${s}"><v>${value}</v></c>` +
      xmlRef.xml.slice(m.index + m[0].length)
  }

  return { setCell, setCellNum }
}

// ── Čtení sheet1.xml ze šablony ───────────────────────────────────

function readSheetXml(templatePath) {
  const AdmZip = require('adm-zip')
  const zip = new AdmZip(templatePath)
  const xml = zip.readAsText('xl/worksheets/sheet1.xml')
  if (!xml) throw new Error('sheet1.xml nenalezeno v šabloně CAG')
  return xml
}

// ── Hlavní builder XML pro CAG formulář ──────────────────────────

function buildCagSheetXml(templatePath, d) {
  const xmlRef = { xml: readSheetXml(templatePath) }
  const { setCell, setCellNum } = buildXmlEditor(xmlRef)

  // HLAVIČKA
  setCell('N2', d.offernum)
  setCell('S2', d.poznamka || '')
  setCell('V2', d.date)

  // OBJEDNATEL — naše firma FLODO
  const firm = d.firm || {}
  setCell('P5', firm.name || '')
  setCell('R5', firm.ico || '')
  setCell('T5', firm.addr || '')
  setCell('P8', 'Brno CAG Showroom')           // Adresa dodání — pevná
  setCell('R8', firm.contact || firm.name || '') // Kontakt
  setCell('S8', firm.tel || '')
  setCell('T8', firm.email || '')

  // DVEŘE — řádky 12–27
  ;(d.rows || []).slice(0, 16).forEach((r, i) => {
    const row = 12 + i
    const rozmer = r.sirka && r.vyska
      ? (r.strana ? `${r.sirka} ${r.strana}/${r.vyska}` : `${r.sirka}/${r.vyska}`)
      : ''
    const povrch = povrchMap(r.surface, r.dekor)
    const note = r.pozar ? ('EI30 protipožární. ' + (r.poznamka || '')).trim() : (r.poznamka || '')

    setCellNum(`B${row}`, i + 1)
    setCell(`C${row}`, r.nazev)
    setCell(`D${row}`, r.series || '')
    setCell(`F${row}`, r.submodel || '')
    setCell(`G${row}`, rozmer)
    setCell(`H${row}`, UPRAVA_MAP[r.uprava] || '')
    setCell(`I${row}`, povrch.trim())
    setCell(`K${row}`, r.vypln || '')
    setCell(`M${row}`, r.hranaTyp || HRANA_MAP[r.uprava] || 'falc_standard')
    setCell(`N${row}`, r.listaTyp || '')
    setCell(`P${row}`, SKLO_MAP[r.skloTyp] || (r.skloTyp && r.skloTyp !== '' ? r.skloTyp : 'xxx'))
    setCell(`Q${row}`, ZAMEK_MAP[r.zamek] || 'OZ')
    setCell(`R${row}`, r.rozteč || 'OZ 72')
    setCell(`S${row}`, r.pant?.typ || '')
    if (r.qty) setCellNum(`T${row}`, r.qty)
    setCell(`U${row}`, note)
  })

  // ZÁRUBEŇ — řádky 30–45
  ;(d.rows || []).slice(0, 16).forEach((r, i) => {
    const row = 30 + i
    const z = r.z || {}
    if (!z.open) return
    const rozmer = r.sirka && r.vyska
      ? (r.strana ? `${r.sirka} ${r.strana}/${r.vyska}` : `${r.sirka}/${r.vyska}`)
      : ''
    const povrchDveri = povrchMap(r.surface, r.dekor) || z.povrch || ''

    setCellNum(`B${row}`, i + 1)
    setCell(`C${row}`, r.nazev)
    setCell(`D${row}`, OTEV_MAP[r.uprava] || OTEV_MAP['none'])
    setCell(`G${row}`, rozmer)
    setCell(`H${row}`, z.typ || '')
    setCell(`I${row}`, povrchDveri.trim())
    setCell(`K${row}`, r.spoj || 'na pokos')
    setCell(`M${row}`, r.sirkObl || '60 mm (standard)')
    setCell(`P${row}`, tloustkaZ(z.cm))
    setCell(`Q${row}`, FALC_MAP[r.uprava] || 'falcová')
    setCell(`S${row}`, r.pant?.typ || '')
    if (z.qty) setCellNum(`T${row}`, z.qty)
    setCell(`U${row}`, r.poznamka || '')
  })

  // MONTÁŽ
  const hasMontaz = (d.rows || []).some(r => r.montazOn)
  setCell('K68', hasMontaz ? 'ANO' : 'NE')

  return xmlRef.xml
}

// ── Zápis výsledného XLSX (Windows PowerShell / Linux Python) ─────

function writeXlsx(templatePath, sheetXml, filePath) {
  const tmpXml = path.join(os.tmpdir(), 'flodo_sheet.xml')
  const tmpDir = path.join(os.tmpdir(), 'flodo_xlsx_' + Date.now())
  fs.writeFileSync(tmpXml, sheetXml, 'utf8')

  if (process.platform === 'win32') {
    const { execFileSync } = require('child_process')
    const ps = `
      $ErrorActionPreference = 'Stop'
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      $tmpDir = '${tmpDir.replace(/'/g, "''")}'; $template = '${templatePath.replace(/'/g, "''")}';
      $output = '${filePath.replace(/'/g, "''")}'; $xmlSrc = '${tmpXml.replace(/'/g, "''")}'
      [System.IO.Compression.ZipFile]::ExtractToDirectory($template, $tmpDir)
      $dst = Join-Path $tmpDir 'xl\\worksheets\\sheet1.xml'
      Copy-Item -Path $xmlSrc -Destination $dst -Force
      if (Test-Path $output) { Remove-Item $output }
      [System.IO.Compression.ZipFile]::CreateFromDirectory($tmpDir, $output)
      Remove-Item -Recurse -Force $tmpDir; Remove-Item -Force $xmlSrc
    `
    execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], { timeout: 30000, windowsHide: true })
  } else {
    const { execSync } = require('child_process')
    execSync(`python3 -c "
import zipfile, os
files = {}
with zipfile.ZipFile('${templatePath}') as z:
    for n in z.namelist(): files[n] = z.read(n)
with open('${tmpXml}', 'rb') as f: files['xl/worksheets/sheet1.xml'] = f.read()
order = ['[Content_Types].xml', '_rels/.rels']
with zipfile.ZipFile('${filePath}', 'w', zipfile.ZIP_DEFLATED) as z:
    for n in order:
        if n in files: z.writestr(n, files[n])
    for n,d in files.items():
        if n not in order: z.writestr(n, d)
os.unlink('${tmpXml}')
"`, { timeout: 30000 })
  }
}

// ── IPC registrace ────────────────────────────────────────────────

function register(mainWindow) {

  // ── PDF dokumenty — Ceník a Příručka sortimentu ───────────────
  let cagCenikWin    = null
  let cagPriruckaWin = null

  ipcMain.handle('open-cag-cenik', async () => {
    try {
      if (cagCenikWin && !cagCenikWin.isDestroyed()) { cagCenikWin.focus(); return { ok: true } }
      const { BrowserWindow, screen } = require('electron')
      const { width, height } = screen.getPrimaryDisplay().workAreaSize
      cagCenikWin = new BrowserWindow({
        width: Math.floor(width / 2), height, x: Math.floor(width / 2), y: 0,
        title: 'Ceník 2025 — CAG České dveře',
        webPreferences: { nodeIntegration: false, contextIsolation: true, webSecurity: false, plugins: true }
      })
      cagCenikWin.setMenuBarVisibility(false)
      cagCenikWin.loadURL('https://lfkzpdnhjhxzecjmdjsa.supabase.co/storage/v1/object/public/katalogy/2025_CAG_Cenik_od_24.11.2025.pdf')
      cagCenikWin.on('closed', () => { cagCenikWin = null })
      return { ok: true }
    } catch(e) { logger.error('[CAG] open-cag-cenik:', e.message); return { ok: false, error: e.message } }
  })

  ipcMain.handle('open-cag-prirucka', async () => {
    try {
      if (cagPriruckaWin && !cagPriruckaWin.isDestroyed()) { cagPriruckaWin.focus(); return { ok: true } }
      const { BrowserWindow, screen } = require('electron')
      const { width, height } = screen.getPrimaryDisplay().workAreaSize
      cagPriruckaWin = new BrowserWindow({
        width: Math.floor(width / 2), height, x: Math.floor(width / 2), y: 0,
        title: 'Příručka sortimentu — CAG České dveře',
        webPreferences: { nodeIntegration: false, contextIsolation: true, webSecurity: false, plugins: true }
      })
      cagPriruckaWin.setMenuBarVisibility(false)
      cagPriruckaWin.loadURL('https://lfkzpdnhjhxzecjmdjsa.supabase.co/storage/v1/object/public/katalogy/CAG_Prirucka%20sortimentu_2022_09_16.pdf')
      cagPriruckaWin.on('closed', () => { cagPriruckaWin = null })
      return { ok: true }
    } catch(e) { logger.error('[CAG] open-cag-prirucka:', e.message); return { ok: false, error: e.message } }
  })

  // ── CAG formulář objednávky (Excel) ───────────────────────────
  ipcMain.handle('generate-cag-form', async (_, offerData) => {
    try {
      const defaultName = `CAG_objednavka_${(offerData.offernum || 'nova').replace(/[^a-zA-Z0-9-_]/g, '-')}.xlsx`
      const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
        title: 'Uložit CAG formulář objednávky',
        defaultPath: defaultName,
        filters: [{ name: 'Excel soubor', extensions: ['xlsx'] }]
      })
      if (canceled || !filePath) return { success: false }

      const templatePath = path.join(__dirname, '..', '..', 'src', 'formular_cag_sablona.xlsx')

      if (!fs.existsSync(templatePath)) {
        throw new Error(`Šablona nenalezena: ${templatePath}`)
      }

      const sheetXml = buildCagSheetXml(templatePath, offerData)
      writeXlsx(templatePath, sheetXml, filePath)
      shell.openPath(filePath)
      return { success: true, filePath }
    } catch (e) {
      logger.error('[CAG] generate-cag-form:', e.message)
      return { success: false, error: e.message }
    }
  })
}

module.exports = { register, buildCagSheetXml, tloustkaZ, povrchMap }
