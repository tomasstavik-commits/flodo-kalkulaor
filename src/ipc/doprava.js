'use strict'
const { ipcMain } = require('electron')
const logger = require('../lib/logger')

async function geocode(query) {
  const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query + ', Česká republika')}&format=json&limit=1&accept-language=cs`
  const res = await fetch(url, { headers: { 'User-Agent': 'FLODO-Kalkulator/1.0' } })
  const data = await res.json()
  if (!data.length) throw new Error('Město nenalezeno: ' + query)
  return { lat: data[0].lat, lon: data[0].lon, name: data[0].display_name.split(',')[0] }
}

function register() {

  ipcMain.handle('doprava-vypocti', async (_, from, to) => {
    try {
      const [coordFrom, coordTo] = await Promise.all([geocode(from), geocode(to)])
      const url = `https://router.project-osrm.org/route/v1/driving/${coordFrom.lon},${coordFrom.lat};${coordTo.lon},${coordTo.lat}?overview=false`
      const res = await fetch(url)
      const data = await res.json()
      if (data.code !== 'Ok') throw new Error('Trasa nenalezena')
      const km = Math.round(data.routes[0].distance / 1000)
      return { success: true, km, nameFrom: coordFrom.name, nameTo: coordTo.name }
    } catch (e) {
      logger.error('[doprava]', e.message)
      return { success: false, error: e.message }
    }
  })

}

module.exports = { register }
