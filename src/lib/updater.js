'use strict'
const { autoUpdater } = require('electron-updater')
const { dialog, app }  = require('electron')
const logger = require('./logger')

/**
 * Inicializuje automatické aktualizace
 * @param {BrowserWindow} mainWindow
 */
function initUpdater(mainWindow) {
  // Logování
  autoUpdater.logger = {
    info:  (m) => logger.info('[updater]', m),
    warn:  (m) => logger.warn('[updater]', m),
    error: (m) => logger.error('[updater]', m),
    debug: (m) => logger.debug('[updater]', m),
  }

  // Nekontroluj automaticky při startu — kontrolujeme sami
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true

  // ── Události ──────────────────────────────────────────────────

  autoUpdater.on('checking-for-update', () => {
    logger.info('[updater] Kontroluji aktualizace...')
  })

  autoUpdater.on('update-available', (info) => {
    logger.info('[updater] Dostupná nová verze:', info.version)
    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'Dostupná aktualizace',
      message: `Je dostupná nová verze FLODO Kalkulátoru (${info.version}).`,
      detail: 'Chcete ji stáhnout a nainstalovat?',
      buttons: ['Stáhnout', 'Později'],
      defaultId: 0,
    }).then(({ response }) => {
      if (response === 0) {
        autoUpdater.downloadUpdate()
        // Informuj uživatele o průběhu stahování
        mainWindow.webContents.send('update-downloading')
      }
    })
  })

  autoUpdater.on('update-not-available', () => {
    logger.info('[updater] Aplikace je aktuální')
  })

  autoUpdater.on('download-progress', (progress) => {
    const pct = Math.round(progress.percent)
    logger.debug(`[updater] Stahování: ${pct}%`)
    mainWindow.webContents.send('update-progress', pct)
    mainWindow.setProgressBar(progress.percent / 100)
  })

  autoUpdater.on('update-downloaded', (info) => {
    logger.info('[updater] Aktualizace stažena:', info.version)
    mainWindow.setProgressBar(-1)
    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'Aktualizace připravena',
      message: `Verze ${info.version} je připravena k instalaci.`,
      detail: 'Aplikace se restartuje a nainstaluje aktualizaci.',
      buttons: ['Restartovat nyní', 'Nainstalovat při zavření'],
      defaultId: 0,
    }).then(({ response }) => {
      if (response === 0) autoUpdater.quitAndInstall()
    })
  })

  autoUpdater.on('error', (err) => {
    logger.error('[updater] Chyba:', err.message)
    mainWindow.setProgressBar(-1)
  })
}

/**
 * Spustí kontrolu aktualizací (volá se při startu + každých 4 hodiny)
 */
function checkForUpdates() {
  try {
    autoUpdater.checkForUpdates()
  } catch (e) {
    logger.warn('[updater] checkForUpdates selhal:', e.message)
  }
}

module.exports = { initUpdater, checkForUpdates }
