'use strict'
const { app } = require('electron')
const path = require('path')
const fs = require('fs')
const logger = require('./logger')

// Historie změn nabídek — ukládá se lokálně do userData
// Formát: { offernum, verze, timestamp, zmenil, snapshot }

const HISTORY_DIR = () => path.join(app.getPath('userData'), 'historie_nabidek')
const MAX_VERZI = 20  // max verzí na nabídku

function ensureDir() {
  const dir = HISTORY_DIR()
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  return dir
}

function historyFile(offernum) {
  const safe = (offernum || 'unknown').replace(/[^a-zA-Z0-9-_]/g, '_')
  return path.join(ensureDir(), `${safe}.json`)
}

/**
 * Uloží snapshot nabídky do lokální historie
 * @param {string} offernum
 * @param {object} snapshot — celá data nabídky
 * @param {string} zmenil — kdo změnil
 */
function ulozVerzi(offernum, snapshot, zmenil = '') {
  try {
    const file = historyFile(offernum)
    let history = []
    if (fs.existsSync(file)) {
      try { history = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { history = [] }
    }

    const novaVerze = {
      verze: (history.length > 0 ? history[0].verze : 0) + 1,
      timestamp: new Date().toISOString(),
      zmenil: zmenil || 'neznámý',
      snapshot
    }

    // Přidej na začátek, ořež na MAX_VERZI
    history = [novaVerze, ...history].slice(0, MAX_VERZI)
    fs.writeFileSync(file, JSON.stringify(history, null, 2), 'utf8')
    logger.info(`[verzovani] Uložena verze ${novaVerze.verze} pro nabídku ${offernum}`)
    return novaVerze.verze
  } catch (e) {
    logger.error('[verzovani] ulozVerzi:', e.message)
    return null
  }
}

/**
 * Načte seznam verzí nabídky (bez celého snapshotu — jen metadata)
 */
function getSeznamVerzi(offernum) {
  try {
    const file = historyFile(offernum)
    if (!fs.existsSync(file)) return []
    const history = JSON.parse(fs.readFileSync(file, 'utf8'))
    return history.map(({ verze, timestamp, zmenil }) => ({ verze, timestamp, zmenil }))
  } catch (e) {
    logger.error('[verzovani] getSeznamVerzi:', e.message)
    return []
  }
}

/**
 * Načte konkrétní verzi nabídky (celý snapshot)
 */
function getVerze(offernum, verze) {
  try {
    const file = historyFile(offernum)
    if (!fs.existsSync(file)) return null
    const history = JSON.parse(fs.readFileSync(file, 'utf8'))
    return history.find(h => h.verze === verze) || null
  } catch (e) {
    logger.error('[verzovani] getVerze:', e.message)
    return null
  }
}

/**
 * Smaže celou historii nabídky (např. při smazání nabídky)
 */
function smazHistorii(offernum) {
  try {
    const file = historyFile(offernum)
    if (fs.existsSync(file)) fs.unlinkSync(file)
    return true
  } catch (e) {
    logger.error('[verzovani] smazHistorii:', e.message)
    return false
  }
}

module.exports = { ulozVerzi, getSeznamVerzi, getVerze, smazHistorii }
