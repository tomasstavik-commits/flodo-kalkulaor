'use strict'
const { app } = require('electron')
const path = require('path')
const fs = require('fs')
const logger = require('./logger')

// Offline fronta — lokální soubor kde čekají neuložené záznamy
const QUEUE_FILE = () => path.join(app.getPath('userData'), 'pending_sync.json')

// ── Fronta ────────────────────────────────────────────────────────

function loadQueue() {
  try {
    const f = QUEUE_FILE()
    if (!fs.existsSync(f)) return []
    return JSON.parse(fs.readFileSync(f, 'utf8'))
  } catch (e) {
    logger.error('[sync] loadQueue:', e.message)
    return []
  }
}

function saveQueue(queue) {
  try {
    fs.writeFileSync(QUEUE_FILE(), JSON.stringify(queue, null, 2), 'utf8')
  } catch (e) {
    logger.error('[sync] saveQueue:', e.message)
  }
}

/**
 * Přidá položku do offline fronty
 * @param {'save-nabidka'|'delete-nabidka'} action
 * @param {object} payload
 */
function enqueue(action, payload) {
  const queue = loadQueue()
  const item = {
    id: Date.now() + '_' + Math.random().toString(36).slice(2, 7),
    action,
    payload,
    timestamp: new Date().toISOString(),
    retries: 0
  }
  queue.push(item)
  saveQueue(queue)
  logger.info(`[sync] Zařazeno do fronty: ${action} (celkem: ${queue.length})`)
  return item.id
}

/**
 * Odebere položku z fronty po úspěšné synchronizaci
 */
function dequeue(id) {
  const queue = loadQueue().filter(i => i.id !== id)
  saveQueue(queue)
}

/**
 * Počet položek čekajících na synchronizaci
 */
function pendingCount() {
  return loadQueue().length
}

/**
 * Spustí synchronizaci všech čekajících položek
 * @param {Object} handlers - mapa { akce: async fn(payload) } pro každý typ akce ve frontě
 * @param {Function} onProgress - (synced, total) => void — callback pro UI
 * @returns {{ synced: number, failed: number }}
 */
async function syncAll(handlers, onProgress) {
  const queue = loadQueue()
  if (queue.length === 0) return { synced: 0, failed: 0 }

  logger.info(`[sync] Spouštím synchronizaci ${queue.length} položek`)
  let synced = 0, failed = 0

  for (const item of queue) {
    try {
      const fn = handlers[item.action]
      if (fn) {
        await fn(item.payload)
      } else {
        logger.warn(`[sync] Neznámá akce: ${item.action}`)
      }
      dequeue(item.id)
      synced++
      logger.info(`[sync] OK: ${item.action} (${item.id})`)
      if (onProgress) onProgress(synced, queue.length)
    } catch (e) {
      item.retries = (item.retries || 0) + 1
      logger.error(`[sync] Selhalo (pokus ${item.retries}): ${item.action}:`, e.message)
      // Po 5 neúspěšných pokusech položku odstraníme aby neblokovala frontu
      if (item.retries >= 5) {
        logger.warn(`[sync] Odstraňuji položku po 5 neúspěšných pokusech: ${item.id}`)
        dequeue(item.id)
      }
      failed++
    }
  }

  // Ulož aktualizované retry počty
  const remaining = loadQueue()
  saveQueue(remaining)

  logger.info(`[sync] Hotovo — synchronizováno: ${synced}, selhalo: ${failed}`)
  return { synced, failed }
}

module.exports = { enqueue, dequeue, pendingCount, syncAll }
