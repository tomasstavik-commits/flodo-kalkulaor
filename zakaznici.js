'use strict'
const { ipcMain } = require('electron')
const { sbFetch } = require('../lib/supabase')
const { fetchWithCache } = require('../lib/cache')
const { enqueue, pendingCount } = require('../lib/syncQueue')
const logger = require('../lib/logger')

// Sdílené funkce pro syncAll
async function _doSaveZakaznik(payload) {
  await sbFetch('zakaznici', {
    method: 'POST', prefer: 'return=minimal',
    body: JSON.stringify({ ...payload, created_at: new Date().toISOString(), updated_at: new Date().toISOString() })
  })
}

async function _doUpdateZakaznik(payload) {
  await sbFetch(`zakaznici?id=eq.${payload._id}`, {
    method: 'PATCH', prefer: 'return=minimal',
    body: JSON.stringify({ ...payload, updated_at: new Date().toISOString() })
  })
}

async function _doDeleteZakaznik(id) {
  await sbFetch(`zakaznici?id=eq.${id}`, { method: 'DELETE', prefer: 'return=minimal' })
}

function register() {

  // Načíst zákazníky — s offline cache
  ipcMain.handle('sb-get-zakaznici', async () => {
    try {
      const { data, fromCache } = await fetchWithCache('zakaznici_seznam', () =>
        sbFetch('zakaznici?select=*&order=name.asc')
      )
      return { success: true, data, fromCache }
    } catch (e) {
      logger.error('[zakaznici] get:', e.message)
      return { success: false, error: e.message }
    }
  })

  // Uložit nového zákazníka — online nebo fronta
  ipcMain.handle('sb-save-zakaznik', async (_, payload) => {
    try {
      await _doSaveZakaznik(payload)
      return { success: true, offline: false }
    } catch (e) {
      logger.warn('[zakaznici] save offline:', e.message)
      enqueue('save-zakaznik', payload)
      return { success: true, offline: true, pending: pendingCount(), message: 'Zákazník uložen offline' }
    }
  })

  // Aktualizovat zákazníka — online nebo fronta
  ipcMain.handle('sb-update-zakaznik', async (_, id, payload) => {
    try {
      await _doUpdateZakaznik({ ...payload, _id: id })
      return { success: true, offline: false }
    } catch (e) {
      logger.warn('[zakaznici] update offline:', e.message)
      enqueue('update-zakaznik', { ...payload, _id: id })
      return { success: true, offline: true, pending: pendingCount(), message: 'Změna uložena offline' }
    }
  })

  // Smazat zákazníka — online nebo fronta
  ipcMain.handle('sb-delete-zakaznik', async (_, id) => {
    try {
      await _doDeleteZakaznik(id)
      return { success: true, offline: false }
    } catch (e) {
      logger.warn('[zakaznici] delete offline:', e.message)
      enqueue('delete-zakaznik', { id })
      return { success: true, offline: true, pending: pendingCount(), message: 'Smazání uloženo offline' }
    }
  })

}

module.exports = { register, doSaveZakaznik: _doSaveZakaznik, doUpdateZakaznik: _doUpdateZakaznik, doDeleteZakaznik: _doDeleteZakaznik }
