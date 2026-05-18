'use strict'
/**
 * MEGA Cloud Upload — FLODO Kalkulator
 * Běží výhradně v main (Node.js) procesu Electronu, nikdy v rendereru.
 */

// Zajisti crypto pro megajs — musí být PŘED require('megajs')
const nodeCrypto = require('crypto')
if (typeof globalThis.crypto === 'undefined') {
  globalThis.crypto = nodeCrypto.webcrypto
} else if (typeof globalThis.crypto.getRandomValues !== 'function') {
  globalThis.crypto.getRandomValues = function(buf) {
    return nodeCrypto.randomFillSync(buf)
  }
}
if (!globalThis.crypto.subtle && nodeCrypto.webcrypto?.subtle) {
  globalThis.crypto.subtle = nodeCrypto.webcrypto.subtle
}

const path = require('path')
const fs   = require('fs')
const { app } = require('electron')

// Lazy load megajs
let Storage = null
function getMegaStorage() {
  if (!Storage) {
    try {
      Storage = require('megajs').Storage
    } catch(e) {
      throw new Error('megajs není nainstalováno. Spusťte: npm install megajs')
    }
  }
  return Storage
}

// ── Credentials soubor ───────────────────────────────────────────
function getCredFile() {
  return path.join(app.getPath('userData'), 'mega_creds.json')
}

function saveCreds(email, password) {
  const data = {
    e: Buffer.from(email).toString('base64'),
    p: Buffer.from(password).toString('base64'),
    saved: Date.now()
  }
  fs.writeFileSync(getCredFile(), JSON.stringify(data), 'utf8')
}

function loadCreds() {
  const f = getCredFile()
  if (!fs.existsSync(f)) return null
  try {
    const data = JSON.parse(fs.readFileSync(f, 'utf8'))
    return {
      email:    Buffer.from(data.e, 'base64').toString('utf8'),
      password: Buffer.from(data.p, 'base64').toString('utf8'),
    }
  } catch { return null }
}

function clearCreds() {
  const f = getCredFile()
  if (fs.existsSync(f)) fs.unlinkSync(f)
}

function hasCreds() {
  return fs.existsSync(getCredFile())
}

// ── Přihlášení ───────────────────────────────────────────────────
async function login(email, password) {
  const MegaStorage = getMegaStorage()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() =>
      reject(new Error('Časový limit vypršel. Zkontrolujte internet.')), 25000)

    let storage
    try {
      storage = new MegaStorage({ email, password, autologin: false, keepalive: false })
    } catch(e) {
      clearTimeout(timer)
      reject(new Error('Chyba inicializace MEGA: ' + e.message))
      return
    }

    storage.login((err) => {
      clearTimeout(timer)
      if (err) {
        const msg = String(err?.message || err)
        if (msg.includes('EBADF') || msg.includes('ESID') || msg.includes('password') || msg.includes('credentials'))
          reject(new Error('Nesprávné přihlašovací údaje. Zkontrolujte e-mail a heslo.'))
        else if (msg.includes('EARGS') || msg.includes('email'))
          reject(new Error('Neplatný e-mail.'))
        else if (msg.includes('ETOOMANY'))
          reject(new Error('Příliš mnoho pokusů. Počkejte chvíli a zkuste znovu.'))
        else if (msg.includes('ENOENT') || msg.includes('ENOTFOUND') || msg.includes('network'))
          reject(new Error('Chyba připojení. Zkontrolujte internet.'))
        else
          reject(new Error('Přihlášení selhalo: ' + msg))
      } else {
        resolve(storage)
      }
    })
  })
}

// ── Vytvoření složky ─────────────────────────────────────────────
async function ensureFolder(storage, folderPath) {
  const parts = folderPath.split('/').map(p => p.trim()).filter(Boolean)
  let current = storage.root

  for (const part of parts) {
    // Počkej na načtení children
    if (!current.children) {
      await new Promise(r => setTimeout(r, 300))
    }

    let found = (current.children || []).find(c => c.directory && c.name === part)

    if (!found) {
      found = await new Promise((resolve, reject) => {
        current.mkdir(part, (err, folder) => {
          if (err) reject(new Error(`Nelze vytvořit složku "${part}": ${err.message}`))
          else resolve(folder)
        })
      })
    }
    current = found
  }
  return current
}

// ── Upload souboru ───────────────────────────────────────────────
async function uploadFile(folder, filePath, fileName) {
  if (!fs.existsSync(filePath)) {
    console.warn(`[MEGA] Soubor přeskočen (neexistuje): ${filePath}`)
    return null
  }

  // Smaž existující soubor se stejným názvem (zabraň duplikátům)
  if (folder.children) {
    const existing = folder.children.find(c => !c.directory && c.name === fileName)
    if (existing) {
      await new Promise((resolve) => {
        existing.delete((err) => {
          if (err) console.warn(`[MEGA] Nelze smazat existující "${fileName}":`, err.message)
          resolve()
        })
      })
    }
  }

  const buffer = fs.readFileSync(filePath)
  return new Promise((resolve, reject) => {
    folder.upload({ name: fileName, size: buffer.length }, buffer, (err, file) => {
      if (err) reject(new Error(`Upload "${fileName}" selhal: ${err.message}`))
      else resolve(file)
    })
  })
}

// ── Hlavní funkce ────────────────────────────────────────────────
async function uploadZakazka(opts) {
  const { email, password, remember, folderPath, files, onProgress } = opts
  const prog = (step, total, label) => { if (onProgress) onProgress(step, total, label) }

  prog(1, files.length + 3, 'Přihlašuji se k MEGA…')
  const storage = await login(email, password)

  if (remember) saveCreds(email, password)

  prog(2, files.length + 3, `Vytvářím složku: ${folderPath}`)
  const folder = await ensureFolder(storage, folderPath)

  const uploaded = []
  for (let i = 0; i < files.length; i++) {
    const f = files[i]
    prog(3 + i, files.length + 3, `Nahrávám: ${f.name}`)
    const result = await uploadFile(folder, f.path, f.name)
    if (result !== null) uploaded.push(f.name)
    else prog(3 + i, files.length + 3, `Přeskočeno (soubor chybí): ${f.name}`)
  }

  try { storage.close() } catch(e) {}

  return { success: true, uploaded, folderPath }
}

module.exports = { uploadZakazka, hasCreds, loadCreds, saveCreds, clearCreds }
