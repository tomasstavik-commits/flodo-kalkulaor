'use strict'
const path = require('path')
const fs   = require('fs')

// Načti .env z resources/ (produkce) nebo z root složky (vývoj)
const _envPaths = [
  path.join(process.resourcesPath || '', '.env'),
  path.join(__dirname, '../../.env'),
  path.join(__dirname, '../../../.env'),
]
for (const p of _envPaths) {
  try {
    if (fs.existsSync(p)) { require('dotenv').config({ path: p }); break }
  } catch {}
}

const SUPABASE_URL = process.env.SUPABASE_URL
const SUPABASE_KEY = process.env.SUPABASE_KEY

if (!SUPABASE_URL || !SUPABASE_KEY) {
  throw new Error('Chybí SUPABASE_URL nebo SUPABASE_KEY v .env souboru!')
}

/**
 * Univerzální fetch na Supabase REST API
 * @param {string} endpoint - např. 'nabidky?id=eq.5'
 * @param {object} options  - method, body, prefer, headers
 * @returns {Promise<any>}
 */
async function sbFetch(endpoint, options = {}) {
  const url = `${SUPABASE_URL}/rest/v1/${endpoint}`
  const { prefer, headers: extraHeaders, ...fetchOptions } = options

  const headers = {
    'apikey': SUPABASE_KEY,
    'Authorization': `Bearer ${SUPABASE_KEY}`,
    'Content-Type': 'application/json',
    'Prefer': prefer || 'return=representation',
    ...(extraHeaders || {})
  }

  const res = await fetch(url, { ...fetchOptions, headers })

  // 204 No Content — prázdná odpověď, vše OK
  if (res.status === 204) return null

  const text = await res.text()
  if (!text) return null

  let data
  try { data = JSON.parse(text) } catch { data = text }

  if (!res.ok) {
    const msg = data?.message || data?.error || text
    throw new Error(`[Supabase ${res.status}] ${endpoint}: ${msg}`)
  }

  return data
}

module.exports = { sbFetch }
