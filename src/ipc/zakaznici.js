'use strict'
const { ipcMain } = require('electron')
const { sbFetch } = require('../lib/supabase')
const logger = require('../lib/logger')

function register() {

  ipcMain.handle('sb-get-zakaznici', async () => {
    try {
      const data = await sbFetch('zakaznici?select=*&order=name.asc')
      return { success: true, data }
    } catch (e) {
      logger.error('[zakaznici] get:', e.message)
      return { success: false, error: e.message }
    }
  })

  ipcMain.handle('sb-save-zakaznik', async (_, payload) => {
    try {
      await sbFetch('zakaznici', {
        method: 'POST', prefer: 'return=minimal',
        body: JSON.stringify({ ...payload, created_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      })
      return { success: true }
    } catch (e) {
      logger.error('[zakaznici] save:', e.message)
      return { success: false, error: e.message }
    }
  })

  ipcMain.handle('sb-update-zakaznik', async (_, id, payload) => {
    try {
      await sbFetch(`zakaznici?id=eq.${id}`, {
        method: 'PATCH', prefer: 'return=minimal',
        body: JSON.stringify({ ...payload, updated_at: new Date().toISOString() })
      })
      return { success: true }
    } catch (e) {
      logger.error('[zakaznici] update:', e.message)
      return { success: false, error: e.message }
    }
  })

  ipcMain.handle('sb-delete-zakaznik', async (_, id) => {
    try {
      await sbFetch(`zakaznici?id=eq.${id}`, { method: 'DELETE', prefer: 'return=minimal' })
      return { success: true }
    } catch (e) {
      logger.error('[zakaznici] delete:', e.message)
      return { success: false, error: e.message }
    }
  })

}

module.exports = { register }
