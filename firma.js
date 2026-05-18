'use strict'
const { ipcMain } = require('electron')
const { sbFetch } = require('../lib/supabase')
const { fetchWithCache } = require('../lib/cache')
const { enqueue, pendingCount } = require('../lib/syncQueue')
const logger = require('../lib/logger')

async function _doSaveFirma(payload) {
  const existing = await sbFetch('firmy?select=id&limit=1')
  if (existing && existing.length > 0) {
    await sbFetch(`firmy?id=eq.${existing[0].id}`, {
      method: 'PATCH', prefer: 'return=minimal',
      body: JSON.stringify({ ...payload, updated_at: new Date().toISOString() })
    })
  } else {
    await sbFetch('firmy', {
      method: 'POST', prefer: 'return=minimal',
      body: JSON.stringify({ ...payload, created_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    })
  }
}

function register() {

  // Načíst firmu — s offline cache
  ipcMain.handle('sb-get-firma', async () => {
    try {
      const { data, fromCache } = await fetchWithCache('firma_detail', () =>
        sbFetch('firmy?select=*&limit=1').then(d => d[0] || null)
      )
      return { success: true, data, fromCache }
    } catch (e) {
      logger.error('[firma] get:', e.message)
      return { success: false, error: e.message }
    }
  })

  // Uložit firmu — online nebo fronta
  ipcMain.handle('sb-save-firma', async (_, payload) => {
    try {
      await _doSaveFirma(payload)
      return { success: true, offline: false }
    } catch (e) {
      logger.warn('[firma] save offline:', e.message)
      enqueue('save-firma', payload)
      return { success: true, offline: true, pending: pendingCount(), message: 'Nastavení firmy uloženo offline' }
    }
  })

}

module.exports = { register, doSaveFirma: _doSaveFirma }
