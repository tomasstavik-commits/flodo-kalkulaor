'use strict'
const { ipcMain } = require('electron')
const { sbFetch } = require('../lib/supabase')
const logger = require('../lib/logger')

function register() {

  ipcMain.handle('sb-get-firma', async () => {
    try {
      const data = await sbFetch('firmy?select=*&limit=1')
      return { success: true, data: data[0] || null }
    } catch (e) {
      logger.error('[firma] get:', e.message)
      return { success: false, error: e.message }
    }
  })

  ipcMain.handle('sb-save-firma', async (_, payload) => {
    try {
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
      return { success: true }
    } catch (e) {
      logger.error('[firma] save:', e.message)
      return { success: false, error: e.message }
    }
  })

}

module.exports = { register }
