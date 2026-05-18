'use strict'
const { ipcMain } = require('electron')
const { sbFetch } = require('../lib/supabase')
const logger = require('../lib/logger')

function register() {

  // Načíst seznam nabídek
  ipcMain.handle('sb-get-nabidky', async () => {
    try {
      const data = await sbFetch('nabidky?select=id,offernum,customer,offerdate,total,updated_at,rows&order=updated_at.desc')
      const enriched = (data || []).map(n => {
        let stav = 'Rozepsaná', zmenil = '', idokladId = null, idokladNumber = null
        try {
          const meta = n.rows?._meta
          if (meta) {
            stav = meta.stav || stav
            zmenil = meta.zmenil || zmenil
            idokladId = meta.idokladId || null
            idokladNumber = meta.idokladNumber || null
          }
        } catch { }
        return { ...n, stav, zmenil, idokladId, idokladNumber }
      })
      return { success: true, data: enriched }
    } catch (e) {
      logger.error('[nabidky] get-nabidky:', e.message)
      return { success: false, error: e.message }
    }
  })

  // Načíst jednu nabídku
  ipcMain.handle('sb-get-nabidka', async (_, id) => {
    try {
      const data = await sbFetch(`nabidky?id=eq.${id}&select=*`)
      return { success: true, data: data[0] || null }
    } catch (e) {
      logger.error('[nabidky] get-nabidka:', e.message)
      return { success: false, error: e.message }
    }
  })

  // ───────── LOKÁLNÍ ZÁLOHA — před každým UPDATE uložíme starou verzi do souboru
  const fsMod = require('fs')
  const pathMod = require('path')
  const { app } = require('electron')
  const backupDir = pathMod.join(app.getPath('userData'), 'nabidky_backup')
  try { if (!fsMod.existsSync(backupDir)) fsMod.mkdirSync(backupDir, { recursive: true }) } catch (_) {}
  function backupOffer(record, reason) {
    try {
      const safeNum = String(record?.offernum || 'unknown').replace(/[^A-Za-z0-9_-]/g, '_')
      const ts = new Date().toISOString().replace(/[:.]/g, '-')
      const fp = pathMod.join(backupDir, `${safeNum}__${ts}__${reason}.json`)
      fsMod.writeFileSync(fp, JSON.stringify(record, null, 2), 'utf-8')
      // Udržuj max 50 záloh / offernum
      const files = fsMod.readdirSync(backupDir).filter(f => f.startsWith(safeNum + '__')).sort()
      while (files.length > 50) {
        try { fsMod.unlinkSync(pathMod.join(backupDir, files.shift())) } catch (_) {}
      }
    } catch (e) { logger.warn('[nabidky] backup:', e.message) }
  }

  // ───────── VALIDACE: zabraň ztrátě dat při přepisech
  function _countItems(rows) {
    if (!rows) return 0
    const items = Array.isArray(rows) ? rows : (rows.items || [])
    return items.length
  }
  function _countFloorItems(rows) {
    if (!rows) return 0
    return rows._meta?.floorRows?.length || 0
  }
  function _hasPricedRows(rows) {
    const items = Array.isArray(rows) ? rows : (rows?.items || [])
    return items.some(it => (parseFloat(it.price) || 0) > 0 || _countItems(it.extraPrace) > 0)
  }
  function _validateSaveWontLoseData(incoming, existing, force) {
    if (!existing || force) return null  // nová nabídka nebo vynucený save
    const existingRows = existing.rows
    const incomingRows = incoming.rows
    const existingDoors = _countItems(existingRows)
    const incomingDoors = _countItems(incomingRows)
    const existingFloors = _countFloorItems(existingRows)
    const incomingFloors = _countFloorItems(incomingRows)
    const existingTotal = Number(existing.total) || 0
    const incomingTotal = Number(incoming.total) || 0
    const existingTyp = existingRows?._meta?.typ
    const incomingTyp = incomingRows?._meta?.typ
    const existingCustomer = String(existing.customer || '').trim().toLowerCase()
    const incomingCustomer = String(incoming.customer || '').trim().toLowerCase()

    // 0) ZÁKAZNÍK se liší — nikdy nepovolit (indikuje přepsání jiné nabídky)
    if (existingCustomer && incomingCustomer && existingCustomer !== incomingCustomer) {
      return `Záznam s číslem "${existing.offernum}" patří zákazníkovi "${existing.customer}", ale posíláš data pro "${incoming.customer}". Přepsání by smazalo cizí nabídku.`
    }
    // 1) Křížový save (floor × door) — blokovat; auto-detekce pokud typ chybí
    const effectiveExisting = existingTyp || (existingFloors > 0 ? 'floor' : (existingDoors > 0 ? 'door' : null))
    const effectiveIncoming = incomingTyp || (incomingFloors > 0 ? 'floor' : (incomingDoors > 0 ? 'door' : null))
    if (effectiveExisting && effectiveIncoming && effectiveExisting !== effectiveIncoming) {
      return `Nelze přepsat nabídku typu "${effectiveExisting}" daty typu "${effectiveIncoming}". Změnil se tab nebo formulář?`
    }
    // 2) Ztráta řádků — blokovat pokud DB má řádky a incoming je prázdný
    if (existingDoors > 0 && incomingDoors === 0 && existingFloors === 0 && incomingFloors === 0) {
      return `DB má ${existingDoors} dveřních pozic, ale posíláš 0 položek. Přepsání by smazalo data.`
    }
    if (existingFloors > 0 && incomingFloors === 0 && existingDoors === 0 && incomingDoors === 0) {
      return `DB má ${existingFloors} podlahových pozic, ale posíláš 0. Přepsání by smazalo data.`
    }
    // 2b) Typ se liší — floor existující, incoming má jen doors (nebo naopak)
    if (existingFloors > 0 && incomingFloors === 0 && incomingDoors > 0) {
      return `DB má nabídku podlah (${existingFloors} pozic), posíláš dveřní data. Tohle není aktualizace stejné nabídky.`
    }
    if (existingDoors > 0 && incomingDoors === 0 && incomingFloors > 0) {
      return `DB má dveřní nabídku (${existingDoors} pozic), posíláš podlahová data. Tohle není aktualizace stejné nabídky.`
    }
    // 3) Total padá z významné hodnoty na 0 ALE ceny v řádcích existují — stale DOM
    if (existingTotal > 100 && incomingTotal === 0 && _hasPricedRows(incomingRows)) {
      return `Total klesá z ${existingTotal} Kč na 0 Kč, přestože v řádcích jsou ceny — pravděpodobně stale DOM.`
    }
    // 4) Drastický pokles totalu o > 80 % AND méně položek — indikace přepsání
    if (existingTotal > 10000 && incomingTotal < existingTotal * 0.2 && (existingDoors + existingFloors) > (incomingDoors + incomingFloors)) {
      return `Total klesá z ${existingTotal} Kč na ${incomingTotal} Kč (-${Math.round((1-incomingTotal/existingTotal)*100)}%) a počet pozic klesá — pravděpodobně přepsání jiné nabídky.`
    }
    return null
  }

  // Uložit / aktualizovat nabídku
  ipcMain.handle('sb-save-nabidka', async (_, payload) => {
    try {
      const rowsPayload = {
        _meta: {
          stav: payload.stav || 'Rozepsaná',
          zmenil: payload.zmenil || '',
          custDetail: payload.custDetail || {},
          dopravaFrom: payload.dopravaFrom || '',
          dopravaTo: payload.dopravaTo || '',
          dopravaKm: payload.dopravaKm || 0,
          doprava: payload.doprava || 0,
          dopravaKs: payload.dopravaKs || 1,
          dopravaRate: payload.dopravaRate || 15,
          ...(payload.idokladId     ? { idokladId:     payload.idokladId }     : {}),
          ...(payload.idokladNumber ? { idokladNumber: payload.idokladNumber } : {}),
          ...(payload.typ           ? { typ: payload.typ }                    : {}),
          ...(Array.isArray(payload.floorRows) ? { floorRows: payload.floorRows } : {}),
        },
        items: Array.isArray(payload.rows) ? payload.rows : (payload.rows?.items || [])
      }

      const dbPayload = {
        offernum: payload.offernum,
        customer: payload.customer,
        offerdate: payload.offerdate,
        offervalid: payload.offervalid,
        vat: payload.vat,
        disc: payload.global_disc,
        rows: rowsPayload,
        total: payload.total,
        updated_at: new Date().toISOString(),
      }

      // Načti existující s kompletními daty (ne jen id) — potřebujeme pro validaci
      const existingFull = await sbFetch(`nabidky?offernum=eq.${encodeURIComponent(payload.offernum)}&select=*`)
      logger.debug('[nabidky] save existing:', existingFull?.length, existingFull?.[0]?.id)

      if (existingFull && existingFull.length > 0) {
        const existing = existingFull[0]
        // Konflikt detekce: pokud klient poslal vlastní known_updated_at, zkontroluj
        if (payload.known_updated_at && existing.updated_at) {
          const clientTs = new Date(payload.known_updated_at).getTime()
          const cloudTs  = new Date(existing.updated_at).getTime()
          // Pokud se cloud verze změnila po klientově verzi (tolerance 1 sec), hlas konflikt
          if (cloudTs > clientTs + 1000 && !payload.force) {
            return { success: false, conflict: true, cloudUpdatedAt: existing.updated_at }
          }
        }
        // VALIDACE: neztrať data
        const lossReason = _validateSaveWontLoseData(dbPayload, existing, payload.force)
        if (lossReason) {
          logger.warn('[nabidky] save ODMÍTNUT (ochrana dat):', payload.offernum, '—', lossReason)
          // Zálohuj i pokusený payload pro diagnostiku
          backupOffer({ offernum: payload.offernum, reason: 'rejected-save', attempt: dbPayload, existing }, 'rejected')
          return { success: false, error: 'Ochrana dat: ' + lossReason, dataLoss: true }
        }
        // ZÁLOHA starší verze před PATCH
        backupOffer(existing, 'pre-update')
        await sbFetch(`nabidky?id=eq.${existing.id}`, {
          method: 'PATCH', prefer: 'return=minimal', body: JSON.stringify(dbPayload)
        })
      } else {
        await sbFetch('nabidky', {
          method: 'POST', prefer: 'return=minimal',
          body: JSON.stringify({ ...dbPayload, created_at: new Date().toISOString() })
        })
      }
      return { success: true, updated_at: dbPayload.updated_at }
    } catch (e) {
      logger.error('[nabidky] save:', e.message)
      return { success: false, error: e.message }
    }
  })

  // List lokálních záloh (pro diagnostiku/recovery)
  ipcMain.handle('sb-list-backups', async (_, offernum) => {
    try {
      const files = fsMod.readdirSync(backupDir).filter(f => f.endsWith('.json'))
      const filtered = offernum ? files.filter(f => f.startsWith(String(offernum).replace(/[^A-Za-z0-9_-]/g, '_') + '__')) : files
      return { success: true, files: filtered.sort().reverse(), dir: backupDir }
    } catch (e) { return { success: false, error: e.message } }
  })
  ipcMain.handle('sb-get-backup', async (_, fileName) => {
    try {
      const fp = pathMod.join(backupDir, pathMod.basename(fileName))
      const data = JSON.parse(fsMod.readFileSync(fp, 'utf-8'))
      return { success: true, data }
    } catch (e) { return { success: false, error: e.message } }
  })

  // Smazat nabídku
  ipcMain.handle('sb-delete-nabidka', async (_, id) => {
    try {
      await sbFetch(`nabidky?id=eq.${id}`, { method: 'DELETE', prefer: 'return=minimal' })
      return { success: true }
    } catch (e) {
      logger.error('[nabidky] delete:', e.message)
      return { success: false, error: e.message }
    }
  })

}

module.exports = { register }
