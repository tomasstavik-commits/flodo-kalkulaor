'use strict'

const isDev = !require('electron')?.app?.isPackaged

// EPIPE ochrana — když je stdout pipe zavřená (např. spouštěno s | head),
// jinak by crashla celý main proces při prvním console.log.
function safe(fn) {
  return (...a) => {
    try { fn(...a) } catch (e) {
      if (e && (e.code === 'EPIPE' || e.message?.includes('EPIPE'))) return
      // Zkusit zapsat přímo chybu (pokud i to selže, ignorujeme)
      try { process.stderr.write(String(e?.stack || e) + '\n') } catch (_) {}
    }
  }
}

// Ignoruj globální EPIPE na stdout (Electron balíček občas má cluster pipe closes)
process.on('uncaughtException', (err) => {
  if (err && (err.code === 'EPIPE' || String(err.message).includes('EPIPE'))) return
  // jinak re-throw pro původní chování
  throw err
})
try { process.stdout.on('error', () => {}) } catch (_) {}
try { process.stderr.on('error', () => {}) } catch (_) {}

/**
 * Centrální logger — v produkci potlačí debug logy
 */
const logger = {
  info:  safe((...a) => console.log('[INFO]',  ...a)),
  warn:  safe((...a) => console.warn('[WARN]',  ...a)),
  error: safe((...a) => console.error('[ERROR]', ...a)),
  debug: safe((...a) => { if (isDev) console.log('[DEBUG]', ...a) }),
}

module.exports = logger
