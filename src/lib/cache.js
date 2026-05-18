'use strict'
const { app } = require('electron')
const path = require('path')
const fs = require('fs')
const logger = require('./logger')

// Offline cache — lokální kopie dat pro případ výpadku internetu
// Ukládá se do userData/cache/

const CACHE_DIR = () => path.join(app.getPath('userData'), 'cache')
const CACHE_TTL_MS = 24 * 60 * 60 * 1000  // 24 hodin

function ensureDir() {
  const dir = CACHE_DIR()
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  return dir
}

function cacheFile(key) {
  const safe = key.replace(/[^a-zA-Z0-9-_]/g, '_')
  return path.join(ensureDir(), `${safe}.json`)
}

/**
 * Uloží data do cache
 */
function set(key, data) {
  try {
    const entry = { timestamp: Date.now(), data }
    fs.writeFileSync(cacheFile(key), JSON.stringify(entry), 'utf8')
    logger.debug('[cache] uloženo:', key)
  } catch (e) {
    logger.error('[cache] set:', e.message)
  }
}

/**
 * Načte data z cache — vrátí null pokud neexistuje nebo je stará
 * @param {string} key
 * @param {boolean} ignoreTTL — pokud true, vrátí i starou cache (offline režim)
 */
function get(key, ignoreTTL = false) {
  try {
    const file = cacheFile(key)
    if (!fs.existsSync(file)) return null
    const entry = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!ignoreTTL && Date.now() - entry.timestamp > CACHE_TTL_MS) {
      logger.debug('[cache] vypršela:', key)
      return null
    }
    logger.debug('[cache] načteno:', key, ignoreTTL ? '(offline)' : '')
    return entry.data
  } catch (e) {
    logger.error('[cache] get:', e.message)
    return null
  }
}

/**
 * Zkontroluje jestli je dostupný internet
 */
async function isOnline() {
  try {
    const res = await fetch('https://lfkzpdnhjhxzecjmdjsa.supabase.co/rest/v1/', {
      method: 'HEAD',
      signal: AbortSignal.timeout(3000)
    })
    return res.ok || res.status < 500
  } catch {
    return false
  }
}

/**
 * Wrapper — zkusí online fetch, při selhání vrátí cache
 * @param {string} cacheKey
 * @param {Function} fetchFn — async funkce která vrátí data
 * @returns {{ data, fromCache: boolean }}
 */
async function fetchWithCache(cacheKey, fetchFn) {
  try {
    const data = await fetchFn()
    set(cacheKey, data)  // vždy aktualizuj cache
    return { data, fromCache: false }
  } catch (e) {
    logger.warn('[cache] fetch selhal, zkouším cache:', e.message)
    const cached = get(cacheKey, true)  // ignoruj TTL v offline režimu
    if (cached !== null) {
      return { data: cached, fromCache: true }
    }
    throw e  // cache neexistuje — propaguj chybu
  }
}

/**
 * Smaže celou cache
 */
function clearAll() {
  try {
    const dir = CACHE_DIR()
    if (fs.existsSync(dir)) {
      fs.readdirSync(dir).forEach(f => fs.unlinkSync(path.join(dir, f)))
    }
    logger.info('[cache] vymazána')
  } catch (e) {
    logger.error('[cache] clearAll:', e.message)
  }
}

module.exports = { set, get, isOnline, fetchWithCache, clearAll }
