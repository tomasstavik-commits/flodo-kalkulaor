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
const mega       = require('./src/ipc/mega')

// Updater — jen v produkci
let updater = null
if (app.isPackaged) {
  try { updater = require('./src/lib/updater') } catch(e) {}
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
    if (url.includes('cestne_prohlaseni'))  return popup('FLODO — Čestné prohlášení')
    if (url.includes('predavaci_protokol')) return popup('FLODO — Předávací protokol', 860, 1000)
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
        printBackground: true, pageSize: 'A4', margins: { marginType: 'none' }
      })
      fs.writeFileSync(filePath, pdfData)
      shell.openPath(filePath)
      return { success: true, filePath }
    } catch (e) { return { success: false, error: e.message } }
  })

  // Tisk
  ipcMain.handle('print-preview-pdf', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return { success: false, error: 'Okno nenalezeno' }
    return new Promise(resolve => {
      win.webContents.print(
        { silent: false, printBackground: true, color: true },
        (success, errorType) => resolve(success ? { success: true } : { success: false, error: errorType })
      )
    })
  })

  // Focus
  ipcMain.handle('refocus-window', () => {
    if (mainWindow) {
      mainWindow.setAlwaysOnTop(true)
      mainWindow.focus()
      mainWindow.setAlwaysOnTop(false)
      mainWindow.webContents.focus()
    }
    return { success: true }
  })

  // Katalog PDF
  ipcMain.handle('open-katalog', async () => {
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
  })

  // Data nabídky pro PDF/email
  ipcMain.handle('get-offer-data', () => pendingOfferData)
  ipcMain.handle('set-offer-data', (_, data) => { pendingOfferData = data; return { success: true } })

  // Offline / cache
  ipcMain.handle('check-online', async () => {
    const online = await cache.isOnline()
    return { online }
  })
  ipcMain.handle('cache-clear', () => { cache.clearAll(); return { success: true } })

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
      const tmpPath = path.join(app.getPath('temp'), filename)
      const { BrowserWindow } = require('electron')

      // Absolutní cesta k HTML souboru — zkus více možností
      let htmlPath = null
      // HTML soubory jsou v src/ složce (main.js loaduje 'src/login.html')
      const candidatePaths = [
        path.isAbsolute(htmlFile) ? htmlFile : null,
        path.join(__dirname, 'src', htmlFile),                   // flodo-app/src/ ← správně
        path.join(__dirname, htmlFile),                          // flodo-app/
        path.join(__dirname, '..', 'src', htmlFile),             // ../src/
        path.join(process.cwd(), 'src', htmlFile),               // cwd/src/
        path.join(process.cwd(), htmlFile),                      // cwd/
        app.isPackaged
          ? path.join(process.resourcesPath, 'app', 'src', htmlFile)
          : path.join(__dirname, 'src', htmlFile),
      ].filter(Boolean)

      for (const candidate of candidatePaths) {
        if (fs.existsSync(candidate)) { htmlPath = candidate; break }
      }

      if (!htmlPath) {
        const searched = candidatePaths.join(' | ')
        logger.warn(`[PDF] HTML soubor "${htmlFile}" nenalezen. Hledáno: ${searched}`)
        return { ok: false, error: `HTML soubor nenalezen: ${htmlFile}. Hledáno v: ${searched}` }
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
        await pdfWin.webContents.executeJavaScript(`
          window.dispatchEvent(new MessageEvent('message', {
            data: { type: 'FLODO_OFFER', data: ${JSON.stringify(offerData)} }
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

      // Načti šablonu ze src/scripts nebo resources
      const scriptDir = app.isPackaged
        ? path.join(process.resourcesPath, 'scripts')
        : path.join(__dirname, 'src', 'scripts')
      const sablonPath = path.join(scriptDir, 'formular_cag_sablona.xlsx')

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
        } catch(e) {}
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
  // Stav úložiště MEGA (bez přihlášení — jen z cache)
  ipcMain.handle('mega-get-storage', async () => {
    try {
      // Vrátíme napevno 3.4 MB / 20 GB (aktuální stav z 3.4.2026)
      // Pro live data by bylo potřeba přihlásit se k MEGA a zavolat storage()
      return { used: 3.4 * 1024 * 1024, total: 20 * 1024 * 1024 * 1024 }
    } catch(e) { return null }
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
      return result
    } catch(e) {
      logger.error('[MEGA] Upload chyba:', e.message)
      return { success: false, error: e.message }
    }
  })

  // Uložení PDF/XLSX do temp složky před uploadem
  ipcMain.handle('mega-save-temp-pdf', async (_, { filename, dataUrl, srcPath }) => {
    try {
      const tmpDir = app.getPath('temp')
      const filePath = path.join(tmpDir, filename)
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
