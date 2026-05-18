'use strict'
const path = require('path')
const fs   = require('fs')

// .env — načíst HNED jako první věc, před jakýmkoliv require
// V produkci je .env v resources/ vedle app.asar
// process.resourcesPath je dostupné ihned bez čekání na app ready
const _envPaths = [
  path.join(process.resourcesPath || '', '.env'),  // produkce
  path.join(__dirname, '.env'),                     // vývoj
]
for (const p of _envPaths) {
  if (fs.existsSync(p)) {
    require('dotenv').config({ path: p })
    break
  }
}

const { app, BrowserWindow, shell, ipcMain, dialog } = require('electron')

// Crypto polyfill — megajs potřebuje crypto.getRandomValues v Node.js prostředí
const nodeCrypto = require('crypto')
try {
  if (nodeCrypto.webcrypto) {
    // Node.js 15+ — použij webcrypto přímo
    globalThis.crypto = nodeCrypto.webcrypto
  } else {
    // Starší Node.js — ruční polyfill
    if (!globalThis.crypto) globalThis.crypto = {}
    if (!globalThis.crypto.getRandomValues) {
      globalThis.crypto.getRandomValues = function(buf) {
        nodeCrypto.randomFillSync(buf)
        return buf
      }
    }
  }
} catch(e) {
  // Failsafe
  globalThis.crypto = {
    getRandomValues: function(buf) { nodeCrypto.randomFillSync(buf); return buf }
  }
}

// ── Moduly ────────────────────────────────────────────────────────
const logger     = require('./src/lib/logger')
const cache      = require('./src/lib/cache')
const syncQueue  = require('./src/lib/syncQueue')
const nabidky    = require('./src/ipc/nabidky')
const zakaznici  = require('./src/ipc/zakaznici')
const firma      = require('./src/ipc/firma')

// Mapa všech sync handlerů — přidej sem každou novou offline akci
const SYNC_HANDLERS = {
  'save-nabidka':    (p) => nabidky.doSave(p),
  'delete-nabidka':  (p) => nabidky.doDelete(p.id),
  'save-zakaznik':   (p) => zakaznici.doSaveZakaznik(p),
  'update-zakaznik': (p) => zakaznici.doUpdateZakaznik(p),
  'delete-zakaznik': (p) => zakaznici.doDeleteZakaznik(p.id),
  'save-firma':      (p) => firma.doSaveFirma(p),
}
const doprava    = require('./src/ipc/doprava')
const emailIpc   = require('./src/ipc/email')
const cag        = require('./src/ipc/cag')
const idoklad    = require('./src/ipc/idoklad')
const mega       = require('./src/ipc/mega')

// Updater — jen v produkci
let updater = null
if (app.isPackaged) {
  try { updater = require('./src/lib/updater') } catch(e) { console.warn('[main] updater load:', e.message) }
}

// Inline updater s dialogem — pokud src/lib/updater selže
const { autoUpdater } = require('electron-updater')
autoUpdater.autoDownload = false
autoUpdater.autoInstallOnAppQuit = true

autoUpdater.on('update-available', (info) => {
  if (!mainWindow || mainWindow.isDestroyed()) return
  const currentVer = app.getVersion()
  const newVer = info.version
  dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'Dostupná aktualizace',
    message: `Je dostupná nová verze FLODO Kalkulátoru`,
    detail: `Aktuální verze: ${currentVer}
Nová verze: ${newVer}

Chcete stáhnout a nainstalovat aktualizaci?`,
    buttons: ['Aktualizovat', 'Později'],
    defaultId: 0,
    cancelId: 1,
    icon: path.join(__dirname, 'src/flodo_icon.ico')
  }).then(({ response }) => {
    if (response === 0) {
      autoUpdater.downloadUpdate()
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('update-downloading')
      }
    }
  })
})

autoUpdater.on('update-downloaded', () => {
  dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'Aktualizace připravena',
    message: 'Aktualizace byla stažena.',
    detail: 'Aplikace se restartuje a nainstaluje novou verzi.',
    buttons: ['Restartovat nyní'],
    defaultId: 0,
  }).then(() => {
    autoUpdater.quitAndInstall()
  })
})

autoUpdater.on('error', (err) => {
  logger.error('[updater] Chyba:', err.message)
})

// ── Stav aplikace ─────────────────────────────────────────────────
let mainWindow       = null
let katalogWindow    = null
let pendingOfferData = null
let wasOnline        = true

// ── Auto-sync při obnovení připojení ─────────────────────────────
async function checkAndSync() {
  const online = await cache.isOnline()
  const pending = syncQueue.pendingCount()

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('connection-status', { online, pending })
  }

  // Přechod offline → online a máme co synchronizovat
  if (online && !wasOnline && pending > 0) {
    logger.info(`[main] Připojení obnoveno — synchronizuji ${pending} položek`)

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('sync-started')
    }

    // Použij exportované funkce přímo z nabidky modulu
    const { synced, failed } = await syncQueue.syncAll(
      SYNC_HANDLERS,
      (s, t) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('sync-progress', { synced: s, total: t })
        }
      }
    )

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('sync-done', { synced, failed })
    }

    logger.info(`[main] Sync hotov — synchronizováno: ${synced}, selhalo: ${failed}`)
  }

  if (!online) logger.warn('[main] Offline režim, čeká:', pending)
  wasOnline = online
}

// ── Okno ──────────────────────────────────────────────────────────
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400, height: 900, minWidth: 1024, minHeight: 700,
    title: 'FLODO Kalkulátor',
    icon: path.join(__dirname, 'src/flodo_icon.ico'),
    show: false,
    backgroundColor: '#141440',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false,
      preload: path.join(__dirname, 'preload.js')
    }
  })

  mainWindow.loadFile('src/login.html')
  // DevTools zkratka F12 nebo Ctrl+Shift+I
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.key === 'F12') mainWindow.webContents.openDevTools()
    if (input.key === 'F5') mainWindow.webContents.reload()
    if (input.key === 'I' && input.control && input.shift) mainWindow.webContents.openDevTools()
  })

  // Menu s DevTools
  const { Menu } = require('electron')
  const menu = Menu.buildFromTemplate([
    {
      label: 'Edit',
      submenu: [
        { role: 'undo', label: 'Zpět' },
        { role: 'redo', label: 'Znovu' },
        { type: 'separator' },
        { role: 'cut', label: 'Vyjmout' },
        { role: 'copy', label: 'Kopírovat' },
        { role: 'paste', label: 'Vložit' },
      ]
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload', label: 'Obnovit' },
        { type: 'separator' },
        {
          label: 'Developer Tools',
          accelerator: 'Ctrl+Shift+I',
          click: () => mainWindow.webContents.openDevTools()
        }
      ]
    }
  ])
  Menu.setApplicationMenu(menu)

  mainWindow.once('ready-to-show', () => {
    mainWindow.show()
    setTimeout(() => mainWindow.maximize(), 50)

    // Updater
    if (updater) {
      updater.initUpdater(mainWindow)
      updater.checkForUpdates()
      setInterval(updater.checkForUpdates, 4 * 60 * 60 * 1000)
    } else if (app.isPackaged) {
      // Fallback — inline autoUpdater
      setTimeout(() => autoUpdater.checkForUpdates(), 3000)
      setInterval(() => autoUpdater.checkForUpdates(), 4 * 60 * 60 * 1000)
    }

    // Zkontroluj připojení hned při startu + každé 2 minuty
    checkAndSync()
    setInterval(checkAndSync, 2 * 60 * 1000)
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    const popup = (title, w = 860, h = 900) => ({
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: w, height: h, title,
        icon: path.join(__dirname, 'src/flodo_icon.ico'),
        webPreferences: {
          nodeIntegration: false, contextIsolation: true,
          webSecurity: false, preload: path.join(__dirname, 'preload.js')
        }
      }
    })
    if (url.includes('nabidka_print'))      return popup('FLODO — Cenová nabídka', 900, 1000)
    if (url.includes('podlahy_print'))      return popup('FLODO — Nabídka podlahy', 900, 1000)
    if (url.includes('cestne_prohlaseni'))  return popup('FLODO — Čestné prohlášení')
    if (url.includes('predavaci_protokol')) return popup('FLODO — Předávací protokol', 860, 1000)
    if (url.includes('smlouva_o_dilo'))     return popup('FLODO — Smlouva o dílo', 900, 1000)
    shell.openExternal(url)
    return { action: 'deny' }
  })
}

// ── Registrace IPC modulů ─────────────────────────────────────────
function registerIpc() {
  nabidky.register(mainWindow)
  zakaznici.register()
  firma.register()
  doprava.register()
  emailIpc.register(mainWindow, () => pendingOfferData)
  cag.register(mainWindow)
  idoklad.register()

  // Soubory — uložit / načíst nabídku
  ipcMain.handle('save-offer', async (_, data) => {
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: 'Uložit nabídku',
      defaultPath: `FLODO_nabidka_${data.offernum || 'nova'}.json`,
      filters: [{ name: 'Nabídka FLODO', extensions: ['json'] }]
    })
    if (canceled || !filePath) return { success: false }
    try {
      fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8')
      return { success: true, filePath }
    } catch (e) { return { success: false, error: e.message } }
  })

  ipcMain.handle('load-offer', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: 'Načíst nabídku',
      filters: [{ name: 'Nabídka FLODO', extensions: ['json'] }],
      properties: ['openFile']
    })
    if (canceled || !filePaths.length) return { success: false }
    try {
      return { success: true, data: JSON.parse(fs.readFileSync(filePaths[0], 'utf-8')) }
    } catch (e) { return { success: false, error: e.message } }
  })

  // PDF export
  ipcMain.handle('export-pdf', async (_, offernum) => {
    const wins = BrowserWindow.getAllWindows()
    const offerWin = wins.find(w => w !== mainWindow) || mainWindow
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: 'Exportovat PDF',
      defaultPath: `FLODO_nabidka_${offernum || 'nabidka'}.pdf`,
      filters: [{ name: 'PDF soubor', extensions: ['pdf'] }]
    })
    if (canceled || !filePath) return { success: false }
    try {
      const pdfData = await offerWin.webContents.printToPDF({
        printBackground: true, pageSize: 'A4',
        margins: { top: 0.4, bottom: 0.5, left: 0, right: 0 }
      })
      try {
        fs.writeFileSync(filePath, pdfData)
      } catch (writeErr) {
        // Soubor zamčený (otevřený v prohlížeči) — zkus s číslem
        const ext = path.extname(filePath)
        const base = filePath.slice(0, -ext.length)
        const altPath = `${base}_${Date.now()}${ext}`
        fs.writeFileSync(altPath, pdfData)
        shell.openPath(altPath)
        return { success: true, filePath: altPath }
      }
      shell.openPath(filePath)
      return { success: true, filePath }
    } catch (e) { return { success: false, error: e.message } }
  })

  // Tisk
  ipcMain.handle('print-preview-pdf', async (event) => {
    try {
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win) return { success: false, error: 'Okno nenalezeno' }
      return new Promise(resolve => {
        win.webContents.print(
          { silent: false, printBackground: true, color: true },
          (success, errorType) => resolve(success ? { success: true } : { success: false, error: errorType })
        )
      })
    } catch(e) { return { success: false, error: e.message } }
  })

  // Focus
  ipcMain.handle('refocus-window', () => {
    try {
      if (mainWindow) {
        mainWindow.setAlwaysOnTop(true)
        mainWindow.focus()
        mainWindow.setAlwaysOnTop(false)
        mainWindow.webContents.focus()
      }
      return { success: true }
    } catch(e) { return { success: false, error: e.message } }
  })

  // Katalog PDF
  ipcMain.handle('open-katalog', async () => {
    try {
      if (katalogWindow && !katalogWindow.isDestroyed()) { katalogWindow.focus(); return }
      const { screen } = require('electron')
      const { width, height } = screen.getPrimaryDisplay().workAreaSize
      katalogWindow = new BrowserWindow({
        width: Math.floor(width / 2), height, x: Math.floor(width / 2), y: 0,
        title: 'Modely dveří — CAG České dveře',
        webPreferences: { nodeIntegration: false, contextIsolation: true, webSecurity: false, plugins: true }
      })
      katalogWindow.setMenuBarVisibility(false)
      katalogWindow.loadURL('https://lfkzpdnhjhxzecjmdjsa.supabase.co/storage/v1/object/public/katalogy/CAG_katalog.pdf')
      katalogWindow.on('closed', () => { katalogWindow = null })
    } catch(e) { logger.error('[main] open-katalog:', e.message) }
  })

  // Data nabídky pro PDF/email
  ipcMain.handle('get-offer-data', () => pendingOfferData)
  ipcMain.handle('set-offer-data', (_, data) => { pendingOfferData = data; return { success: true } })

  // ČNB denní kurz EUR (cache 1 den v userData)
  const cnbCacheFile = path.join(app.getPath('userData'), 'flodo_cnb_rate.json')
  const CNB_URL = 'https://www.cnb.cz/cs/financni-trhy/devizovy-trh/kurzy-devizoveho-trhu/kurzy-devizoveho-trhu/denni_kurz.txt'
  ipcMain.handle('cnb-get-eur-rate', async () => {
    const todayISO = new Date().toISOString().substring(0, 10)
    try {
      if (fs.existsSync(cnbCacheFile)) {
        const cached = JSON.parse(fs.readFileSync(cnbCacheFile, 'utf-8'))
        if (cached && cached.date === todayISO && cached.eur > 0) {
          return { success: true, eur: cached.eur, date: cached.date, source: 'cache' }
        }
      }
    } catch (_) {}
    // Stáhni fresh z ČNB
    const https = require('https')
    const body = await new Promise((resolve, reject) => {
      https.get(CNB_URL, (res) => {
        let d = ''
        res.on('data', c => d += c)
        res.on('end', () => resolve(d))
      }).on('error', reject)
    }).catch(e => null)
    if (!body) return { success: false, error: 'Nepodařilo se načíst ČNB kurz' }
    // Formát: první řádek datum, druhý hlavička, další data oddělená |
    // EMU|euro|1|EUR|25,280
    const lines = body.split(/\r?\n/)
    let eur = 0, headerDate = todayISO
    if (lines[0]) {
      // "18.04.2026 #76"
      const m = lines[0].match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/)
      if (m) headerDate = `${m[3]}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}`
    }
    for (const ln of lines) {
      const parts = ln.split('|')
      if (parts.length >= 5 && parts[3] === 'EUR') {
        const amount = parseFloat(parts[2]) || 1
        const rate = parseFloat(String(parts[4]).replace(',', '.'))
        if (rate > 0) { eur = rate / amount; break }
      }
    }
    if (eur <= 0) return { success: false, error: 'EUR nenalezen v ČNB odpovědi' }
    try { fs.writeFileSync(cnbCacheFile, JSON.stringify({ date: headerDate, eur, fetchedAt: new Date().toISOString() }, null, 2)) } catch (_) {}
    return { success: true, eur, date: headerDate, source: 'cnb' }
  })

  // Perzistence "nejpoužívanější materiály" — JSON soubor v userData
  const matUseFile = path.join(app.getPath('userData'), 'flodo_mat_use_counts.json')
  ipcMain.handle('mat-use-get', () => {
    try {
      if (!fs.existsSync(matUseFile)) return {}
      return JSON.parse(fs.readFileSync(matUseFile, 'utf-8') || '{}') || {}
    } catch (e) { return {} }
  })
  ipcMain.handle('mat-use-set', (_, data) => {
    try {
      fs.writeFileSync(matUseFile, JSON.stringify(data || {}, null, 2), 'utf-8')
      return { success: true }
    } catch (e) { return { success: false, error: e.message } }
  })

  // Offline / cache
  ipcMain.handle('check-online', async () => {
    const online = await cache.isOnline()
    return { online }
  })
  ipcMain.handle('cache-clear', () => { cache.clearAll(); return { success: true } })

  // Google Reviews — fetch z Places API (New)
  ipcMain.handle('google-reviews', async () => {
    const apiKey = process.env.GOOGLE_PLACES_API_KEY
    if (!apiKey) return { ok: false, error: 'no api key' }
    try {
      const https = require('https')
      const body = JSON.stringify({ textQuery: 'FLODO s.r.o. dveře' })
      const data = await new Promise((resolve, reject) => {
        const req = https.request({
          hostname: 'places.googleapis.com',
          path: '/v1/places:searchText',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': apiKey,
            'X-Goog-FieldMask': 'places.id,places.displayName,places.rating,places.userRatingCount'
          }
        }, res => {
          let d = ''
          res.on('data', c => d += c)
          res.on('end', () => { try { resolve(JSON.parse(d)) } catch(e) { reject(e) } })
        })
        req.on('error', reject)
        req.write(body)
        req.end()
      })
      if (data.error) return { ok: false, error: data.error.message }
      const place = data.places?.[0]
      if (!place) return { ok: false, error: 'place not found' }
      return { ok: true, rating: place.rating, count: place.userRatingCount, name: place.displayName?.text || 'FLODO' }
    } catch (e) {
      return { ok: false, error: e.message }
    }
  })

  // Manuální sync fronty
  ipcMain.handle('sync-pending', async () => {
    try {
      const result = await syncQueue.syncAll(SYNC_HANDLERS, (s, t) => {
        if (mainWindow && !mainWindow.isDestroyed())
          mainWindow.webContents.send('sync-progress', { synced: s, total: t })
      })
      return { success: true, ...result }
    } catch (e) {
      return { success: false, error: e.message }
    }
  })
  ipcMain.handle('sync-pending-count', () => ({ count: syncQueue.pendingCount() }))

  // Manuální sync
  ipcMain.handle('check-updates', () => {
    if (updater) updater.checkForUpdates()
    return { success: true }
  })

  // Session persistence
  const sessionFile = path.join(app.getPath('userData'), 'flodo_session.json')
  ipcMain.handle('save-session', (_, data) => {
    try { fs.writeFileSync(sessionFile, JSON.stringify(data)); return { ok: true } }
    catch (e) { return { ok: false, error: e.message } }
  })
  ipcMain.handle('load-session', () => {
    try {
      return fs.existsSync(sessionFile) ? JSON.parse(fs.readFileSync(sessionFile, 'utf8')) : null
    } catch { return null }
  })
  ipcMain.handle('clear-session', () => {
    try { if (fs.existsSync(sessionFile)) fs.unlinkSync(sessionFile); return { ok: true } }
    catch { return { ok: false } }
  })

  ipcMain.handle('quit-app', () => app.quit())
  ipcMain.handle('get-app-version', () => app.getVersion())
  ipcMain.handle('open-external', (_, url) => {
    if (url?.startsWith('https://') || url?.startsWith('http://')) shell.openExternal(url)
  })

  // ── Generování PDF do temp složky pro MEGA upload ─────────────
  ipcMain.handle('mega-generate-pdf', async (event, { filename, htmlFile, offerData }) => {
    try {
      // Bezpečnost: sanitizace vstupů proti path traversal
      const safeFilename = path.basename(String(filename || 'dokument.pdf'))
      const safeHtmlFile = path.basename(String(htmlFile || ''))
      if (!safeHtmlFile || !/\.html$/i.test(safeHtmlFile)) {
        return { ok: false, error: 'Neplatný HTML soubor' }
      }
      const tmpPath = path.join(app.getPath('temp'), safeFilename)
      const { BrowserWindow } = require('electron')

      // Absolutní cesta k HTML souboru — zkus více možností (jen bezpečné kandidáty)
      let htmlPath = null
      // HTML soubory:
      // - dev: src/nazev.html (uvnitř app)
      // - packaged: resources/html/nazev.html (extraResources)
      const candidatePaths = [
        app.isPackaged
          ? path.join(process.resourcesPath, 'html', safeHtmlFile)   // packaged: extraResources/html/
          : path.join(__dirname, 'src', safeHtmlFile),               // dev: src/
        path.join(__dirname, 'src', safeHtmlFile),                   // fallback dev
        path.join(process.resourcesPath, 'html', safeHtmlFile),      // fallback packaged
        path.join(process.cwd(), 'src', safeHtmlFile),               // cwd/src/
      ].filter(Boolean)

      for (const candidate of candidatePaths) {
        if (fs.existsSync(candidate)) { htmlPath = candidate; break }
      }

      if (!htmlPath) {
        const searched = candidatePaths.join(' | ')
        logger.warn(`[PDF] HTML soubor "${safeHtmlFile}" nenalezen. Hledáno: ${searched}`)
        return { ok: false, error: `HTML soubor nenalezen: ${safeHtmlFile}` }
      }
      logger.info(`[PDF] Nalezen HTML soubor: ${htmlPath}`)

      // Vytvoř skryté okno pro renderování PDF
      const pdfWin = new BrowserWindow({
        show: false,
        width: 1200,
        height: 900,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          preload: path.join(__dirname, 'preload.js')
        }
      })

      // Nastav data nabídky
      if (offerData) pendingOfferData = offerData

      // Načti HTML soubor absolutní cestou
      await pdfWin.loadFile(htmlPath)

      // Počkej na načtení DOM
      await new Promise(r => setTimeout(r, 1000))

      // Pošli data do okna přes executeJavaScript (postMessage)
      if (offerData) {
        // Bezpečné escapování pro vložení do JS template (ochrana proti </script>, U+2028 apod.)
        const safeJson = JSON.stringify(offerData)
          .replace(/</g, '\\u003c')
          .replace(/>/g, '\\u003e')
          .replace(/&/g, '\\u0026')
          .replace(/\u2028/g, '\\u2028')
          .replace(/\u2029/g, '\\u2029')
        await pdfWin.webContents.executeJavaScript(`
          window.dispatchEvent(new MessageEvent('message', {
            data: { type: 'FLODO_OFFER', data: ${safeJson} }
          }));
        `)
        // Počkej na vykreslení
        await new Promise(r => setTimeout(r, 1500))
      }

      // Generuj PDF
      const pdfData = await pdfWin.webContents.printToPDF({
        printBackground: true,
        pageSize: 'A4',
        margins: { marginType: 'default' }
      })

      // Ulož do temp
      fs.writeFileSync(tmpPath, pdfData)
      pdfWin.close()

      return { ok: true, path: tmpPath }
    } catch(e) {
      logger.error('[PDF] Chyba generování:', e.message)
      return { ok: false, error: e.message }
    }
  })

  // ── CAG Excel formulář — exceljs šablona (bez Pythonu) ──────
  ipcMain.handle('generate-cag-excel', async (_, offerData, opts = {}) => {
    try {
      let ExcelJS
      try { ExcelJS = require('exceljs') }
      catch(e) { return { success: false, error: 'exceljs není nainstalováno.' } }

      const tmpDir  = app.getPath('temp')
      const cust    = (offerData.customer || 'zakaznik').replace(/[\/\\:*?"<>|]/g, '_')
      const filename = `CAG formulář - ${cust}.xlsx`
      const outPath  = path.join(tmpDir, filename)

      // Šablona je vždy v extraResources/scripts/ (mimo app.asar)
      // app.isPackaged → resources/scripts/
      // dev mode → src/scripts/
      const sablonPath = app.isPackaged
        ? path.join(process.resourcesPath, 'scripts', 'formular_cag_sablona.xlsx')
        : path.join(__dirname, 'src', 'scripts', 'formular_cag_sablona.xlsx')

      let wb
      if (fs.existsSync(sablonPath)) {
        wb = new ExcelJS.Workbook()
        await wb.xlsx.readFile(sablonPath)
      } else {
        return { success: false, error: 'Šablona CAG formuláře nebyla nalezena.' }
      }

      const ws   = wb.getWorksheet(1)
      const rows = offerData.rows || []
      const firm = offerData.firm || {}
      const cd   = offerData.custDetail || {}

      // Pomocná funkce — bezpečné nastavení hodnoty buňky
      const sc = (col, row, val) => {
        try {
          const cell = ws.getCell(`${col}${row}`)
          if (cell && !cell.isMerged) cell.value = val
          else if (cell && cell.master) cell.master.value = val
        } catch(e) { /* ignoruj chyby jednotlivé buňky — cíleně */ }
      }

      // Záhlaví
      sc('P', 2, offerData.offernum || '')
      sc('V', 2, offerData.date || '')
      sc('P', 5, offerData.customer || '')
      sc('R', 5, cd.ico || '')
      sc('T', 5, cd.addr || '')
      sc('P', 7, offerData._misto || '')
      sc('R', 7, cd.tel || '')
      sc('T', 7, cd.email || '')

      // Sekce dveří (řádky 12-27)
      rows.slice(0, 16).forEach((r, i) => {
        const row = 12 + i
        const sirka = r.sirka || '', vyska = r.vyska || ''
        sc('B', row, r.num || i+1)
        sc('C', row, r.nazev || '')
        sc('D', row, r.series || '')
        sc('F', row, r.submodel || '')
        sc('G', row, sirka && vyska ? `${sirka}/${vyska}` : '')
        sc('H', row, r.strana || '')
        sc('I', row, r.surface || '')
        sc('K', row, r.vypln || '')
        sc('M', row, r.hranaTyp || '')
        sc('O', row, r.listaTyp || '')
        sc('P', row, r.skloTyp || '')
        sc('Q', row, r.zamek || '')
        sc('R', row, r.rozteč || '')
        sc('S', row, r.pant?.typ || '')
        sc('T', row, r.qty || 1)
        sc('U', row, r.poznamka || '')
      })

      // Sekce zárubní (řádky 30-45)
      rows.slice(0, 16).forEach((r, i) => {
        const row = 30 + i
        const z = r.z || {}
        const zarDruh = r.pozar ? 'bezfalcová' : (r.reverz ? 'reverzní' : 'falcová')
        const sirka = r.sirka || '', vyska = r.vyska || ''
        sc('B', row, r.num || i+1)
        sc('C', row, r.nazev || '')
        sc('D', row, `1kř. ${zarDruh}`)
        sc('G', row, sirka && vyska ? `${sirka}/${vyska}` : '')
        sc('H', row, z.typ || '')
        sc('I', row, z.povrch || r.surface || '')
        sc('K', row, r.spoj || 'na pokos')
        sc('M', row, r.sirkObl || '')
        sc('Q', row, zarDruh)
        sc('T', row, r.qty || 1)
        sc('U', row, r.poznamka || '')
      })

      // Sekce kování (řádky 49-64)
      rows.slice(0, 16).forEach((r, i) => {
        const row = 49 + i
        sc('B', row, r.num || i+1)
        sc('C', row, r.nazev || '')
        sc('D', row, 'MP / BA')
        sc('E', row, r.kovaniNazev || r.kovani || '')
        sc('H', row, r.zamek || '')
        sc('I', row, r.kovaniPovrch || r.surface || '')
        sc('J', row, r.rozteč || '')
        sc('K', row, r.qty || 1)
      })

      // Montáž
      const hasMontaz = rows.some(r => r.montazOn)
      sc('K', 68, hasMontaz ? 'ANO' : 'NE')

      await wb.xlsx.writeFile(outPath)
      if (opts?.openFile !== false) shell.openPath(outPath)
      return { success: true, path: outPath, filename }
    } catch(e) {
      logger.error('[CAG Excel] Chyba:', e.message)
      return { success: false, error: e.message }
    }
  })

  // ── MEGA Cloud Upload ─────────────────────────────────────────
  // Stav úložiště MEGA — živá data přes megajs
  ipcMain.handle('mega-get-storage', async () => {
    // Vrátí uložená storage data (aktualizují se po každém uploadu)
    const storageFile = path.join(app.getPath('userData'), 'mega_storage.json')
    try {
      if (fs.existsSync(storageFile)) {
        const data = JSON.parse(fs.readFileSync(storageFile, 'utf8'))
        // Platná data mladší 24 hodin
        if (data.timestamp && Date.now() - data.timestamp < 24 * 60 * 60 * 1000) {
          return { used: data.used, total: data.total, cached: true }
        }
      }
    } catch(e) {}
    // Žádná uložená data — vrať null (modal zobrazí fallback text)
    return null
  })

  // Uloží storage data po uploadu (voláno z uploadZakazka)
  ipcMain.handle('mega-save-storage', (_, { used, total }) => {
    try {
      const storageFile = path.join(app.getPath('userData'), 'mega_storage.json')
      fs.writeFileSync(storageFile, JSON.stringify({ used, total, timestamp: Date.now() }))
      return { ok: true }
    } catch(e) { return { ok: false } }
  })

  ipcMain.handle('mega-has-creds', () => {
    return { hasCreds: mega.hasCreds() }
  })

  ipcMain.handle('mega-load-creds', () => {
    const creds = mega.loadCreds()
    return creds ? { email: creds.email } : null  // heslo nevracíme do rendereru
  })

  ipcMain.handle('mega-clear-creds', () => {
    mega.clearCreds()
    return { ok: true }
  })

  ipcMain.handle('mega-upload-zakazka', async (event, opts) => {
    try {
      // Pokud nejsou credentials v opts, načti uložené
      let { email, password, remember } = opts
      if (!email || !password) {
        const saved = mega.loadCreds()
        if (!saved) return { success: false, error: 'Nejsou uloženy přihlašovací údaje MEGA.' }
        email    = saved.email
        password = saved.password
      }

      // Sestavení cesty souborů k PDF (z userData temp složky)
      const tmpDir = app.getPath('temp')

      const result = await mega.uploadZakazka({
        email, password, remember,
        folderPath: opts.folderPath,
        files: opts.files.map(f => ({
          name: f.name,
          path: path.join(tmpDir, f.name)
        })),
        onProgress: (step, total, label) => {
          if (event.sender && !event.sender.isDestroyed()) {
            event.sender.send('mega-progress', { step, total, label })
          }
        }
      })
      // Ulož storage info po úspěšném uploadu
      try {
        if (result.success) {
          const MegaStorage = require('megajs').Storage
          const { email, password } = opts
          const creds2 = (email && password) ? { email, password } : mega.loadCreds()
          if (creds2) {
            new Promise((res) => {
              const s2 = new MegaStorage({ email: creds2.email, password: creds2.password, autologin: false, keepalive: false })
              s2.login((err) => {
                if (!err) {
                  const used  = s2.bytesUsed  ?? s2.used  ?? s2.bstrg  ?? 0
                  const total = s2.bytesTotal ?? s2.quota ?? s2.mstrg  ?? (20 * 1024 * 1024 * 1024)
                  if (Number(used) > 0) {
                    const sf = path.join(app.getPath('userData'), 'mega_storage.json')
                    fs.writeFileSync(sf, JSON.stringify({ used: Number(used), total: Number(total), timestamp: Date.now() }))
                    logger.info(`[MEGA] Storage uložen: ${used} / ${total}`)
                  }
                  try { s2.close() } catch(e) {}
                }
                res()
              })
            }).catch((err) => { logger.warn('[MEGA] Storage update selhal:', err?.message || err) })
          }
        }
      } catch(e) { logger.warn('[MEGA] Post-upload storage blok selhal:', e.message) }

      return result
    } catch(e) {
      logger.error('[MEGA] Upload chyba:', e.message)
      return { success: false, error: e.message }
    }
  })

  // Uložení PDF/XLSX do temp složky před uploadem
  ipcMain.handle('mega-save-temp-pdf', async (_, { filename, dataUrl, srcPath }) => {
    try {
      const safeFilename = path.basename(String(filename || 'dokument'))
      const tmpDir = app.getPath('temp')
      const filePath = path.join(tmpDir, safeFilename)
      if (srcPath && fs.existsSync(srcPath)) {
        // Kopíruj existující soubor (např. CAG xlsx)
        fs.copyFileSync(srcPath, filePath)
      } else if (dataUrl) {
        // Base64 PDF
        const base64 = dataUrl.replace(/^data:[^;]+;base64,/, '')
        fs.writeFileSync(filePath, Buffer.from(base64, 'base64'))
      } else {
        // Prázdný soubor — přeskočit (upload by stejně selhal)
        return { ok: false, error: 'Žádná data k uložení' }
      }
      return { ok: true, path: filePath }
    } catch(e) {
      return { ok: false, error: e.message }
    }
  })
}

// ── Spuštění ──────────────────────────────────────────────────────
app.whenReady().then(() => {
  createWindow()
  registerIpc()
  logger.info(`FLODO Kalkulátor v${app.getVersion()} spuštěn`)
})

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
