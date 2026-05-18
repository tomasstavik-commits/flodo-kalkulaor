'use strict'

const { ipcMain, app, BrowserWindow } = require('electron')
const path   = require('path')
const fs     = require('fs')
const logger = require('../lib/logger')

// ── Konfigurace ───────────────────────────────────────────────────
const API_BASE    = 'https://api.idoklad.cz/v3'
const TOKEN_URL   = 'https://identity.idoklad.cz/server/connect/token'
const LOGIN_URL   = 'https://app.idoklad.cz'
const PARTITION   = 'persist:idoklad'   // session okno (jen pro zobrazení hotové nabídky)
const SCOPE       = 'idoklad_api'

// OAuth2 token cache + pending fetch (thread-safe proti souběžným voláním)
let _tokenCache = null    // { accessToken, expiresAt }
let _tokenPromise = null  // rozpracovaný fetch — všichni souběžní žadatelé sdílejí jednu promise

async function getAccessToken() {
  // Vrať cachovaný token, pokud je ještě platný (s rezervou 60 s)
  if (_tokenCache && _tokenCache.expiresAt > Date.now() + 60_000) {
    return _tokenCache.accessToken
  }
  // Pokud už běží fetch, počkej na něj místo duplicitního volání
  if (_tokenPromise) return _tokenPromise

  const clientId     = process.env.IDOKLAD_CLIENT_ID
  const clientSecret = process.env.IDOKLAD_CLIENT_SECRET
  if (!clientId || !clientSecret) {
    throw new Error('Chybí IDOKLAD_CLIENT_ID / IDOKLAD_CLIENT_SECRET v .env souboru')
  }

  _tokenPromise = (async () => {
    const body = new URLSearchParams({
      grant_type:    'client_credentials',
      client_id:     clientId,
      client_secret: clientSecret,
      scope:         SCOPE,
    }).toString()
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`OAuth token selhal (${res.status}): ${text.substring(0, 300)}`)
    let data
    try { data = JSON.parse(text) } catch { throw new Error('OAuth token: neplatný JSON') }
    if (!data.access_token) throw new Error('OAuth token: chybí access_token v odpovědi')
    _tokenCache = {
      accessToken: data.access_token,
      expiresAt:   Date.now() + (data.expires_in || 3600) * 1000,
    }
    logger.info(`[iDoklad] OAuth token získán (platnost: ${Math.round((data.expires_in || 3600) / 60)} min)`)
    return _tokenCache.accessToken
  })()

  try { return await _tokenPromise }
  finally { _tokenPromise = null }
}

// ── Číselná řada ──────────────────────────────────────────────────
function getSeqFile() { return path.join(app.getPath('userData'), 'idoklad_sequence.json') }
function loadSeq() {
  try { const f = getSeqFile(); if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8')) } catch {}
  return { lastNum: 40, lastYear: new Date().getFullYear() }
}
function saveSeq(d) { try { fs.writeFileSync(getSeqFile(), JSON.stringify(d), 'utf8') } catch {} }
function formatDocNumber(num, year) { return `CN${year}${String(num).padStart(4, '0')}` }
function getNextNumber() {
  const seq = loadSeq(), year = new Date().getFullYear()
  const num = seq.lastYear === year ? seq.lastNum + 1 : 1
  return { num, year, formatted: formatDocNumber(num, year) }
}
function confirmNumber(num, year) { saveSeq({ lastNum: num, lastYear: year }) }

// ── Získej/vytvoř iDoklad session okno ───────────────────────────
// Okno se drží schované v pozadí — má platnou session cookies
let _sessionWin = null

function getSessionWin() {
  if (_sessionWin && !_sessionWin.isDestroyed()) return _sessionWin

  _sessionWin = new BrowserWindow({
    width: 1100, height: 800,
    show: false,
    title: 'iDoklad',
    webPreferences: {
      nodeIntegration:  false,
      contextIsolation: true,
      partition:        PARTITION,   // persist:idoklad — cookies na disku
    }
  })
  _sessionWin.setMenuBarVisibility(false)

  _sessionWin.on('closed', () => { _sessionWin = null })
  return _sessionWin
}

// ── Pomocná: je URL přihlašovací stránka? ────────────────────────
function isLoginUrl(url) {
  return url.includes('identity.idoklad') ||
         url.includes('/login') ||
         url.includes('/Login') ||
         url.includes('/Account/Login')
}

// ── Zkontroluj jestli jsme přihlášeni (bez zobrazení okna) ───────
async function isLoggedIn() {
  const win = getSessionWin()
  try {
    await win.loadURL('https://app.idoklad.cz/SalesOrder/Index')
    await new Promise(r => setTimeout(r, 2000))
    const url = win.webContents.getURL()
    logger.debug('[iDoklad] isLoggedIn URL:', url)
    return !isLoginUrl(url)
  } catch { return false }
}

// ── Zobraz přihlašovací okno, počkej na přihlášení ───────────────
async function ensureLoggedIn() {
  const win = getSessionWin()

  // Načti SalesQuote stránku — pokud session platí, zůstaneme tam
  logger.info('[iDoklad] Kontroluji session…')
  await win.loadURL('https://app.idoklad.cz/SalesOrder/Index')
  await new Promise(r => setTimeout(r, 2000))

  const url = win.webContents.getURL()
  logger.info('[iDoklad] URL po načtení:', url)

  // Jsme přihlášeni → hotovo
  if (!isLoginUrl(url)) {
    logger.info('[iDoklad] ✓ Session platná')
    return true
  }

  // Potřebujeme přihlášení → zobraz okno
  logger.info('[iDoklad] Session expirovala — zobrazuji přihlašovací okno')
  win.show()
  win.focus()

  // Počkej na přihlášení — detekuj navigaci PRYČ z login stránky
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      win.hide()
      reject(new Error('Přihlášení vypršelo (5 minut). Zkuste znovu.'))
    }, 5 * 60 * 1000)

    const onNavigate = (_, newUrl) => {
      logger.debug('[iDoklad] navigate:', newUrl)
      if (!isLoginUrl(newUrl) && newUrl.includes('idoklad.cz')) {
        clearTimeout(timeout)
        win.webContents.removeListener('did-navigate', onNavigate)
        win.webContents.removeListener('did-navigate-in-page', onNavigate)
        win.hide()
        logger.info('[iDoklad] ✓ Přihlášení úspěšné')
        resolve(true)
      }
    }

    win.webContents.on('did-navigate',         onNavigate)
    win.webContents.on('did-navigate-in-page', onNavigate)
  })
}

// ── API volání přes OAuth2 Bearer token ──────────────────────────
async function apiFetch(method, endpoint, body = null, retry = true) {
  const token = await getAccessToken()
  const opts = {
    method,
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type':  'application/json',
      'Accept':        'application/json',
    },
  }
  if (body) opts.body = JSON.stringify(body)

  const res  = await fetch(API_BASE + endpoint, opts)
  const text = await res.text()

  // 401 → token vypršel — zkus obnovit a opakovat jednou
  if (res.status === 401 && retry) {
    _tokenCache = null
    return apiFetch(method, endpoint, body, false)
  }
  if (!res.ok) {
    throw new Error(`API ${method} ${endpoint} → ${res.status}: ${text.substring(0, 300)}`)
  }
  if (!text) return null
  try { return JSON.parse(text) }
  catch { throw new Error(`${method} ${endpoint} → invalid JSON: ${text.substring(0, 100)}`) }
}

async function apiGet(endpoint)        { return apiFetch('GET',  endpoint) }
async function apiPost(endpoint, body) { return apiFetch('POST', endpoint, body) }
async function apiPut(endpoint, body)  { return apiFetch('PUT',  endpoint, body) }
async function apiPatch(endpoint, body){ return apiFetch('PATCH', endpoint, body) }

// ── Hledání / vytvoření kontaktu ──────────────────────────────────
// Normalizace pro porovnání (case-insensitive, bez diakritiky, trim, jednoduché mezery)
function _normName(s) {
  return (s || '').toString()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')  // odstraň diakritiku
    .toLowerCase().trim().replace(/\s+/g, ' ')
}

async function findOrCreateContact(offerData) {
  const name = (offerData.customer || '').trim()
  const ico  = (offerData.ico || offerData.custDetail?.ico || '').replace(/\s/g, '')
  const email = (offerData.email || offerData.custDetail?.email || '').trim().toLowerCase()
  const targetName = _normName(name)

  // 1. Hledej dle IČO (nejspolehlivější)
  if (ico) {
    try {
      const r = await apiGet(`/Contacts?filter=IdentificationNumber~eq~'${encodeURIComponent(ico)}'&pageSize=5`)
      const items = r?.Data?.Items || []
      if (items.length > 0) {
        logger.info(`[iDoklad] ✓ Kontakt nalezen dle IČO ${ico}: ID ${items[0].Id} (${items[0].CompanyName})`)
        return { id: items[0].Id, created: false }
      }
    } catch(e) { logger.warn('[iDoklad] Hledání dle IČO:', e.message) }
  }

  // 2. Hledej dle emailu
  if (email) {
    try {
      const r = await apiGet(`/Contacts?filter=Email~eq~'${encodeURIComponent(email)}'&pageSize=5`)
      const items = r?.Data?.Items || []
      if (items.length > 0) {
        logger.info(`[iDoklad] ✓ Kontakt nalezen dle emailu ${email}: ID ${items[0].Id} (${items[0].CompanyName})`)
        return { id: items[0].Id, created: false }
      }
    } catch(e) { logger.warn('[iDoklad] Hledání dle emailu:', e.message) }
  }

  // 3. Hledej dle jména — přesná shoda + fuzzy (case-insensitive, bez diakritiky)
  if (name && targetName) {
    try {
      // Nejprve přesná shoda
      const exactR = await apiGet(`/Contacts?filter=CompanyName~eq~'${encodeURIComponent(name)}'&pageSize=10`)
      const exactItems = exactR?.Data?.Items || []
      const exactMatch = exactItems.find(c => _normName(c.CompanyName) === targetName)
      if (exactMatch) {
        logger.info(`[iDoklad] ✓ Kontakt nalezen dle jména (přesně): ID ${exactMatch.Id} (${exactMatch.CompanyName})`)
        return { id: exactMatch.Id, created: false }
      }
      // Fuzzy: "contains" s prvním slovem (>= 3 znaky), pak klient-side přesné srovnání
      const firstWord = name.split(/\s+/)[0]
      if (firstWord && firstWord.length >= 3) {
        const cntR = await apiGet(`/Contacts?filter=CompanyName~contains~'${encodeURIComponent(firstWord)}'&pageSize=100`)
        const cntItems = cntR?.Data?.Items || []
        const fuzzyMatch = cntItems.find(c => _normName(c.CompanyName) === targetName)
        if (fuzzyMatch) {
          logger.info(`[iDoklad] ✓ Kontakt nalezen dle jména (fuzzy): ID ${fuzzyMatch.Id} (${fuzzyMatch.CompanyName})`)
          return { id: fuzzyMatch.Id, created: false }
        }
      }
    } catch(e) { logger.warn('[iDoklad] Hledání dle jména:', e.message) }
  }

  // 3. Vytvoř nový kontakt
  if (!name) return null
  try {
    const cd = offerData.custDetail || {}
    const contactBody = {
      CompanyName: name,
      CountryId:   2,   // 2 = Česká republika
      ...(ico                        ? { IdentificationNumber: ico }                          : {}),
      ...(cd.dic  || offerData.dic   ? { VatIdentificationNumber: cd.dic  || offerData.dic }  : {}),
      ...(cd.email|| offerData.email ? { Email: cd.email || offerData.email }                 : {}),
      ...(cd.tel  || offerData.tel   ? { Phone: cd.tel   || offerData.tel  }                  : {}),
      ...(cd.street|| offerData.street ? { Street:     cd.street || offerData.street } : {}),
      ...(cd.city  || offerData.city   ? { City:       cd.city   || offerData.city }   : {}),
      ...(cd.psc   || offerData.psc    ? { PostalCode: cd.psc    || offerData.psc }    : {}),
    }
    logger.info(`[iDoklad] Vytvářím kontakt: "${name}"`)
    const r = await apiPost('/Contacts', contactBody)
    const newId = r?.Data?.Id || r?.Id
    if (!newId) throw new Error(`Kontakt nevytvořen: ${JSON.stringify(r).substring(0, 200)}`)
    logger.info(`[iDoklad] ✓ Kontakt vytvořen: ID ${newId}`)
    return { id: newId, created: true }
  } catch(e) {
    logger.error('[iDoklad] Vytvoření kontaktu selhalo:', e.message)
    return null
  }
}

// ── Helpers ───────────────────────────────────────────────────────
function parseDate(str) {
  if (!str) return new Date().toISOString().split('T')[0]
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str
  const m = str.match(/(\d{1,2})[.\s]+(\d{1,2})[.\s]+(\d{4})/)
  if (m) return `${m[3]}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}`
  return new Date().toISOString().split('T')[0]
}
function getVatRateType(vat) {
  // iDoklad VatRateType pro tento účet (ověřeno z existujících SalesOrders):
  // 0 = snížená 12 %, 1 = základní 21 %, 2 = nulová 0 %
  // (POZOR: standardní swagger uvádí opačné mapování — tento účet má vlastní pořadí)
  const v = parseInt(vat)
  if (v === 0)  return 2   // Zero (0%)
  if (v === 21) return 1   // Basic (21%)
  return 0                 // default: Reduced (12%)
}
// Prefix pozice: pokud má řádek název (např. "Koupelna"), přidá se před název položky
function posPrefix(r) {
  const nazev = (r.nazev || '').trim()
  return nazev ? `${nazev} — ` : ''
}
function buildItemName(r) {
  if (r.vlastni) return (r.nazev || 'Vlastní položka')
  const parts = []
  let d = 'Dveře'
  if (r.series)   d += ` ${r.series}`
  if (r.submodel) d += ` ${r.submodel}`
  parts.push(d)
  if (r.sirka && r.vyska) parts.push(`${r.sirka}${r.strana ? ' '+r.strana : ''}/${r.vyska} cm`)
  if (r.surface) parts.push(r.dekor ? `${r.surface} ${r.dekor}` : r.surface)
  if (r.uprava === 'bezfalc') parts.push('bezfalcové')
  if (r.uprava === 'reverz')  parts.push('reverzní')
  if (r.pozar) parts.push('EI30')
  return posPrefix(r) + parts.join(' | ')
}
// Zárubeň patří k pozici výš — odsazení znakem "↳ "
function buildZarubnaName(r) {
  const p = ['Zárubeň']
  if (r.z?.typ) p.push(r.z.typ)
  if (r.sirka && r.vyska) p.push(`${r.sirka}/${r.vyska} cm`)
  if (r.z?.cm) p.push(`tl. ${r.z.cm} cm`)
  const dekor = [r.z?.povrch || r.surface, r.dekor].filter(Boolean).join(' ')
  if (dekor) p.push(dekor)
  if (r.spoj)  p.push(r.spoj)
  return '    ↳ ' + p.join(' | ')
}
// Klika (kování) — odsazení pod pozici dveří
function buildKlikaName(r) {
  const nazev = r.kovani?.nazev || 'Klika'
  const p = ['Klika', nazev]
  if (r.kovani?.zamek) p.push(r.kovani.zamek)
  if (r.kovani?.povrchNazev) p.push(r.kovani.povrchNazev)
  else if (r.kovani?.povrch) p.push(r.kovani.povrch)
  return '    ↳ ' + p.join(' | ')
}

// ── Stavba items pro PODLAHY — sloučené kategorie podobně jako v tiskové nabídce
function buildFloorApiItems(offerData) {
  const items = []
  const dv = offerData.vat ?? 21
  const vatType = getVatRateType(dv)
  const rows = Array.isArray(offerData.floorRows) ? offerData.floorRows : (offerData.rows?._meta?.floorRows || [])
  const gdMat = parseFloat(offerData.globalDisc || offerData.global_disc || 0) / 100
  const gdWork = parseFloat(offerData.workDisc || 0) / 100

  const round = v => Math.round(v * 100) / 100
  const add = (name, qty, unit, unitPrice) => {
    if (unitPrice <= 0 || qty <= 0) return
    items.push({ Name: name, Amount: round(qty), UnitPrice: round(unitPrice), VatRateType: vatType, Unit: unit || 'ks', PriceType: 1 })
  }

  for (const r of rows) {
    const plocha = parseFloat(r.plocha) || 0
    const posName = r.nazev || 'Podlaha'
    const prorez = (parseFloat(r.prorez) || 0) / 100
    const plochaP = plocha * (1 + prorez)

    // První položka pozice má plný název "Komplet BD · ...", další řádky jen "    ↳ ..."
    let posHeadUsed = false
    const headOrSub = (subTitle) => {
      if (!posHeadUsed) { posHeadUsed = true; return `${posName} · ${subTitle}` }
      return `    ↳ ${subTitle}`
    }

    // 1) PODLAHA (materiál + pokládka + lepidlo) — 1 m²
    const matKrabic = (parseFloat(r.matBaleniM2)||0) > 0 ? Math.ceil(plochaP / (parseFloat(r.matBaleniM2)||1)) : 0
    const matCena = matKrabic * (parseFloat(r.matCenaBaleni)||0) * (1 - (parseFloat(r.disc)||0)/100)
    const montazCena = plocha * (parseFloat(r.matMontaz)||0)
    const lepidloCena = r.lepidloOn
      ? Math.ceil(plocha * (parseFloat(r.lepidloSpotreba)||0) / ((parseFloat(r.lepidloBaleniKg)||1))) * (parseFloat(r.lepidloCenaBaleni)||0)
      : 0
    const podlTotal = matCena + lepidloCena + montazCena
    if (podlTotal > 0 && plocha > 0) {
      const spec = [r.vyrobce, r.kolekce, r.dekor].filter(Boolean).join(' · ')
      const name = headOrSub(`${spec || 'podlaha'} vč. práce a lepidla`)
      add(name, plocha, 'm²', (podlTotal * (1 - gdMat * ((matCena+lepidloCena)/podlTotal) - gdWork * (montazCena/podlTotal))) / plocha)
    }
    // Pomocné: aplikace slev na materiál (gdMat) a práci (gdWork). Doprava slevě nepodléhá.
    const discMat  = v => v * (1 - gdMat)
    const discWork = v => v * (1 - gdWork)
    // Penetrace — split logika (velké + malé balení) — musí matchovat _penetraceSplit v kalkulátoru
    const _penSplit = (lPotreba, velkeL, maleL) => {
      velkeL = parseFloat(velkeL)||0; maleL = parseFloat(maleL)||0
      if (velkeL <= 0) return { velke: 0, male: 0 }
      if (maleL <= 0 || maleL >= velkeL) return { velke: Math.ceil(lPotreba/velkeL), male: 0 }
      const velke = Math.floor(lPotreba / velkeL)
      const rem = lPotreba - velke*velkeL
      if (rem <= 0) return { velke, male: 0 }
      if (rem > maleL) return { velke: velke+1, male: 0 }
      return { velke, male: 1 }
    }
    // 2) NIVELACE (materiál + práce + penetrace) — sleva: materiál+penetrace=gdMat, práce=gdWork
    const nivPyt = r.nivelaceOn && (parseFloat(r.nivelaceBaleniKg)||0) > 0
      ? Math.ceil(plocha * (parseFloat(r.nivelaceTloustka)||0) * (parseFloat(r.nivelaceSpotreba)||0) / (parseFloat(r.nivelaceBaleniKg)||1))
      : 0
    const nivMat = nivPyt * (parseFloat(r.nivelaceCenaBaleni)||0)
    const nivLab = r.nivelaceOn ? plocha * (parseFloat(r.nivelaceMontaz)||0) : 0
    const penSplit = r.penetraceOn
      ? _penSplit(plocha * (parseFloat(r.penetraceSpotreba)||0), r.penetraceBaleniL, r.penetraceBaleniLMale)
      : { velke: 0, male: 0 }
    const penCena = penSplit.velke * (parseFloat(r.penetraceCenaBaleni)||0) + penSplit.male * (parseFloat(r.penetraceCenaMale)||0)
    const nivTotalAfterDisc = discMat(nivMat + penCena) + discWork(nivLab)
    if (nivTotalAfterDisc > 0 && plocha > 0) {
      const nm = [r.nivelaceVyrobce, r.nivelaceNazev].filter(Boolean).join(' ')
      add(headOrSub(`Vyrovnání samonivelační stěrkou vč. práce${nm ? ' — ' + nm : ''}`), plocha, 'm²', nivTotalAfterDisc / plocha)
    }
    // 3) PODLOŽKA — sleva materiálu
    if (r.podlozkaOn && (parseFloat(r.podlozkaBaleniM2)||0) > 0) {
      const plochaPod = plocha * (1 + prorez)
      const roli = Math.ceil(plochaPod / (parseFloat(r.podlozkaBaleniM2)||1))
      const cenaKs = parseFloat(r.podlozkaCenaBaleni)||0
      const cenaKsAfterDisc = discMat(cenaKs)
      if (roli > 0 && cenaKsAfterDisc > 0) add(headOrSub(`Podložka${r.podlozkaNazev?' — '+r.podlozkaNazev:''}`), roli, 'role', cenaKsAfterDisc)
    }
    // 4) SOKLOVÉ LIŠTY vč. montáže — sleva: materiál=gdMat, práce=gdWork
    // POZOR: respektuj r.listyOn (kalkulátor lišty nepočítá, když je vypnuto)
    if (r.listyOn) {
      const listyKs = (parseFloat(r.listyDelkaKs)||0) > 0
        ? Math.ceil((parseFloat(r.listyMetry)||0) / (parseFloat(r.listyDelkaKs)||1))
        : 0
      const listyMat = listyKs * (parseFloat(r.listyCenaKs)||0)
      const listyLab = (parseFloat(r.listyMetry)||0) * (parseFloat(r.listyMontaz)||0)
      const listyTotalAfterDisc = discMat(listyMat) + discWork(listyLab)
      if (listyTotalAfterDisc > 0 && (parseFloat(r.listyMetry)||0) > 0) {
        const nm = [r.listyVyrobce, r.listyNazev, r.listyDekor].filter(Boolean).join(' · ')
        add(headOrSub(`Soklové lišty vč. montáže${nm?' — '+nm:''}`), parseFloat(r.listyMetry)||0, 'bm', listyTotalAfterDisc / (parseFloat(r.listyMetry)||1))
      }
    }
    // 5) PŘECHODOVÉ LIŠTY vč. montáže — sleva: materiál=gdMat, práce=gdWork
    // POZOR: respektuj r.prechodOn (kalkulátor přechody nepočítá, když je vypnuto)
    if (r.prechodOn) {
      const prechKs = parseFloat(r.prechodKs)||0
      const prechMat = prechKs * (parseFloat(r.prechodCenaKs)||0)
      const prechLab = prechKs * (parseFloat(r.prechodDelkaKs)||1) * (parseFloat(r.prechodMontaz)||0)
      const prechTotalAfterDisc = discMat(prechMat) + discWork(prechLab)
      if (prechTotalAfterDisc > 0 && prechKs > 0) {
        const nm = [r.prechodVyrobce, r.prechodNazev, r.prechodDekor].filter(Boolean).join(' · ')
        add(headOrSub(`Přechodové lišty vč. montáže${nm?' — '+nm:''}`), prechKs, 'ks', prechTotalAfterDisc / prechKs)
      }
    }
    // 6) KATALOG (additional items) — sleva materiálu
    for (const k of (r.katalog||[])) {
      const ks = parseFloat(k.ks)||0
      const cenaKs = parseFloat(k.cena)||0
      const cenaKsAfterDisc = discMat(cenaKs)
      if (ks > 0 && cenaKsAfterDisc > 0) {
        const nm = [k.vyrobce, k.nazev].filter(Boolean).join(' · ') || (k.kategorieLabel||'Katalog')
        add(headOrSub(nm), ks, 'bal.', cenaKsAfterDisc)
      }
    }
    // 7) VÍCEPRÁCE — sleva práce
    for (const e of (r.extra||[])) {
      const ks = parseInt(e.ks)||1
      const cenaKs = parseFloat(e.cena)||0
      const cenaKsAfterDisc = discWork(cenaKs)
      if (ks > 0 && cenaKsAfterDisc > 0) add(headOrSub(e.nazev || 'Vícepráce'), ks, 'ks', cenaKsAfterDisc)
    }
  }

  // DOPRAVA
  const dopravaRate = parseFloat(offerData.dopravaRate) || 0
  const dopravaKm = parseInt(offerData.dopravaKm) || 0
  const dopravaKs = parseInt(offerData.dopravaKs) || 1
  const dopravaTotalKm = dopravaKm * 2 * dopravaKs
  if (dopravaTotalKm > 0 && dopravaRate > 0) {
    items.push({ Name: 'Doprava', Amount: dopravaTotalKm, UnitPrice: dopravaRate, VatRateType: vatType, Unit: 'km', PriceType: 1 })
  }
  logger.info(`[iDoklad] buildFloorApiItems: ${items.length} položek z ${rows.length} pozic`)
  return items
}

function buildApiItems(offerData) {
  // Detekuj podlahovou nabídku — použij floor builder
  const isFloor = offerData.typ === 'floor' || offerData.rows?._meta?.typ === 'floor' ||
                  (Array.isArray(offerData.floorRows) && offerData.floorRows.length > 0)
  if (isFloor) return buildFloorApiItems(offerData)

  const items = [], dv = offerData.vat ?? 12
  const vatType = getVatRateType(dv)
  // Globální sleva — v kalkulátoru se aplikuje na subZaklad (dveře+zárubeň+sklo+panty+magnet+PO+kování+obložení).
  // Montáž, vícepráce a doprava slevu NEMAJÍ.
  const gd = parseFloat(offerData.globalDisc || offerData.global_disc || 0) / 100
  const discBase = v => v * (1 - gd)
  let montazSum = 0,    montazQty    = 0   // Součet Montáže dveří + počet kusů
  let montazKovSum = 0, montazKovQty = 0   // Součet Montáže kování + počet kusů

  ;(offerData.rows || []).forEach(r => {
    if (!r.series && !r.vlastni && !r.nazev) return
    const qty = parseInt(r.qty) || 1

    // Helper: první emit z této pozice dostane plný název, další řádky dostanou "    ↳ "
    let posHeadUsed = false
    const emitRow = (name, amount, unitPrice, unit) => {
      const label = posHeadUsed ? `    ↳ ${name.replace(/^\s*↳\s*/, '')}` : name
      posHeadUsed = true
      items.push({ Name: label, Amount: amount, UnitPrice: unitPrice, VatRateType: vatType, Unit: unit || 'ks', PriceType: 1 })
    }

    // 1. DVEŘE — vynech 0Kč header u vlastní pozice (stejně se duplikuje s extraPrace). Aplikuj globální slevu.
    const rowUnit = r._rowTotal ? Math.round(discBase(r._rowTotal / qty)) : Math.round(discBase(parseFloat(r.price) || 0))
    if (rowUnit > 0) {
      emitRow(buildItemName(r), qty, rowUnit, 'ks')
    } else if (r.vlastni && !(Array.isArray(r.extraPrace) && r.extraPrace.some(p => (parseFloat(p.cena)||0) > 0))) {
      // Vlastní pozice bez ceny A bez jakékoli placené extraPrace → nech aspoň label aby bylo vidět pozici
      emitRow(buildItemName(r), qty, 0, 'ks')
    }
    // (Vlastní pozice s extraPrace s cenou: header přeskočíme a první extraPrace převezme roli hlavičky)

    // 2. ZÁRUBEŇ — globální sleva
    if (r.z?.open) {
      const zarUnit = r._zarTotal ? Math.round(discBase(r._zarTotal / qty)) : Math.round(discBase(parseFloat(r.z?.price) || 0))
      if (zarUnit > 0) emitRow(buildZarubnaName(r), qty, zarUnit, 'ks')
    }

    // 3. KLIKA (kování) — globální sleva
    const hasKlika = r.vlastniKovani ? (parseFloat(r.vlastniKovaniCena) || 0) > 0 : !!r.kovani?.id
    if (hasKlika) {
      const kovBase = r.vlastniKovani
        ? (parseFloat(r.vlastniKovaniCena) || 0) * (1 - (parseFloat(r.kovaniDisc) || 0) / 100)
        : (parseFloat(r.kovani?.price) || 0) * (1 - (parseFloat(r.kovaniDisc) || parseFloat(r.kovani?.disc) || 0) / 100)
      const kovUnit = Math.round(discBase(kovBase))
      if (kovUnit > 0) emitRow(buildKlikaName(r), qty, kovUnit, 'ks')
    }

    // 3a. SKLO — součást subZaklad (globální sleva)
    if (r._skloTotal && r._skloTotal > 0) {
      const skloUnit = Math.round(discBase(r._skloTotal / qty))
      if (skloUnit > 0) {
        const skloName = r.skloTyp ? `Sklo ${r.skloTyp}` : 'Sklo'
        emitRow(skloName, qty, skloUnit, 'ks')
      }
    }
    // 3b. PANTY (reverz/bezfalc) — součást subZaklad (globální sleva)
    if (r._pantTotal && r._pantTotal > 0) {
      const pantUnit = Math.round(discBase(r._pantTotal / qty))
      if (pantUnit > 0) {
        const pantName = r.pant?.typ ? `Panty ${r.pant.typ}` : 'Skryté panty'
        emitRow(pantName, qty, pantUnit, 'ks')
      }
    }
    // 3c. MAGNETICKÝ ZÁMEK (reverz/bezfalc + zárubeň) — součást subZaklad
    if (r._magTotal && r._magTotal > 0) {
      const magUnit = Math.round(discBase(r._magTotal / qty))
      if (magUnit > 0) {
        const magName = r.mag?.typ || 'Magnetický zámek'
        emitRow(magName, qty, magUnit, 'ks')
      }
    }
    // 3d. PROTIPOŽÁRNÍ ÚPRAVA — součást subZaklad
    if (r._pozarTotal && r._pozarTotal > 0) {
      const pozarUnit = Math.round(discBase(r._pozarTotal / qty))
      if (pozarUnit > 0) emitRow('Protipožární úprava EI/EW 30', qty, pozarUnit, 'ks')
    }
    // 3e. OBLOŽENÍ (atypické provedení zárubně) — součást subZaklad
    if (r._oblTotal && r._oblTotal > 0) {
      const oblUnit = Math.round(discBase(r._oblTotal / qty))
      if (oblUnit > 0) emitRow('Obložení zárubně', qty, oblUnit, 'ks')
    }

    // 4. VÍCEPRÁCE / VLASTNÍ POLOŽKY — rozepsané pod aktuální pozicí s "↳"
    const ep = Array.isArray(r.extraPrace) ? r.extraPrace : []
    for (const p of ep) {
      const cena = parseFloat(p.cena) || 0
      const ks   = parseInt(p.ks) || 1
      if (cena <= 0 || ks <= 0) continue
      const nm = (p.nazev || 'Vícepráce').trim()
      emitRow(nm, ks, Math.round(cena), 'ks')
    }

    // Montáž — sečti pro souhrnný řádek na konci (včetně kusů)
    if (r.montazOn && r._montazTotal > 0) {
      montazSum += parseFloat(r._montazTotal)
      montazQty += qty
    }
    if (r.montazKovaniOn && r._montazKovaniTotal > 0) {
      montazKovSum += parseFloat(r._montazKovaniTotal)
      montazKovQty += qty
    }
  })

  // 5. MONTÁŽ (Amount = celkový počet kusů, UnitPrice = cena za kus)
  if (montazSum > 0 && montazQty > 0) {
    items.push({ Name: 'Montáž', Amount: montazQty, UnitPrice: Math.round(montazSum / montazQty), VatRateType: vatType, Unit: 'ks', PriceType: 1 })
  }
  // 6. MONTÁŽ KOVÁNÍ
  if (montazKovSum > 0 && montazKovQty > 0) {
    items.push({ Name: 'Montáž kování', Amount: montazKovQty, UnitPrice: Math.round(montazKovSum / montazKovQty), VatRateType: vatType, Unit: 'ks', PriceType: 1 })
  }

  // 7. DOPRAVA — jednotka = sazba za km, amount = celkový počet km (tam+zpět × počet cest)
  const dopravaRate = parseFloat(offerData.dopravaRate) || 15
  const dopravaKm = parseInt(offerData.dopravaKm) || 0
  const dopravaKs = parseInt(offerData.dopravaKs) || 1
  const dopravaTotalKm = dopravaKm * 2 * dopravaKs
  if (dopravaTotalKm > 0 && dopravaRate > 0) items.push({ Name: 'Doprava', Amount: dopravaTotalKm, UnitPrice: dopravaRate, VatRateType: vatType, Unit: 'km', PriceType: 1 })

  logger.info(`[iDoklad] buildApiItems: ${items.length} položek (montáž: ${Math.round(montazSum)}, montáž kování: ${Math.round(montazKovSum)})`)
  return items
}

// ── Příští číslo nabídky ──────────────────────────────────────────
async function fetchNextNumberFromIdoklad() {
  try {
    const r1 = await apiGet('/SalesOrders?pageSize=1')
    const total = r1?.Data?.TotalItems || 0
    if (total === 0) throw new Error('Žádné nabídky')
    const pageSize = 200
    const r2 = await apiGet(`/SalesOrders?pageSize=${pageSize}&page=${Math.ceil(total / pageSize)}`)
    let maxNum = 0, maxYear = new Date().getFullYear()
    for (const item of (r2?.Data?.Items || [])) {
      const m = (item.DocumentNumber || '').match(/CN(\d{4})(\d{4})/)
      if (m) { const y=parseInt(m[1]),n=parseInt(m[2]); if (y>maxYear||(y===maxYear&&n>maxNum)){maxNum=n;maxYear=y} }
    }
    if (maxNum > 0) {
      const next = formatDocNumber(maxNum+1, maxYear)
      confirmNumber(maxNum, maxYear)
      logger.info(`[iDoklad] Příští číslo: ${next}`)
      return next
    }
  } catch(e) { logger.warn('[iDoklad] fetchNextNumber:', e.message) }
  return getNextNumber().formatted
}

// ── Vytvoření nabídky ─────────────────────────────────────────────
async function createSalesQuote(offerData) {
  // Ověř OAuth token (vyhodí chybu pokud nejsou credentials)
  await getAccessToken()

  const contact = await findOrCreateContact(offerData)
  const items   = buildApiItems(offerData)
  if (items.length === 0) {
    throw new Error('Nabídka neobsahuje žádné položky s cenou. Vyplňte ceny v řádcích kalkulátoru.')
  }

  // Načti defaultní šablonu — obsahuje povinná pole jako DocumentSerialNumber, PaymentOptionId, BankId
  let defaults = {}
  try {
    const r = await apiGet('/SalesOrders/Default')
    defaults = r?.Data || {}
  } catch(e) { logger.warn('[iDoklad] /SalesOrders/Default:', e.message) }

  const customerName = (offerData.customer || '').trim()
  const body = {
    ...defaults,
    DateOfIssue:      parseDate(offerData.date || offerData.offerdate),
    DateOfExpiration: parseDate(offerData.valid || offerData.offervalid),
    Description:      offerData.poznamka || offerData.description || (customerName ? `Nabídka — ${customerName}` : 'Cenová nabídka'),
    CurrencyId:       1,   // 1 = CZK
    Items:            items,
  }
  if (contact?.id) body.PartnerId = contact.id

  logger.info(`[iDoklad] POST /SalesOrders — ${items.length} pol., kontakt: ${contact?.id || 'N/A'}`)
  const result = await apiPost('/SalesOrders', body)
  const id     = result?.Data?.Id || result?.Id
  const number = result?.Data?.DocumentNumber || result?.DocumentNumber
  if (!id) throw new Error(`iDoklad nevrátil ID: ${JSON.stringify(result).substring(0, 200)}`)
  logger.info(`[iDoklad] ✓ Nabídka vytvořena: ${number} (ID: ${id})`)
  if (number) { const m=number.match(/CN(\d{4})(\d{4})/); if (m) confirmNumber(parseInt(m[2]),parseInt(m[1])) }
  return {
    id, number,
    contactFound:   !!contact?.id,
    contactCreated: contact?.created || false,
    customerName:   offerData.customer || '',
    openUrl:        `https://app.idoklad.cz/SalesOrder/Detail/${id}`,
  }
}

async function updateSalesQuote(existingId, offerData) {
  await getAccessToken()

  // 1) Načti starou nabídku. Pokud ID neexistuje (404), zkus dohledat podle DocumentNumber.
  let existing = {}
  let resolvedId = existingId
  try {
    const r = await apiFetch('GET', `/SalesOrders/${existingId}`)
    existing = r?.Data || {}
    if (!existing?.Id) throw new Error('Nabídka nenalezena (prázdná odpověď)')
  } catch(e) {
    const is404 = /→ 404/.test(e.message) || /not found/i.test(e.message)
    if (!is404) throw new Error(`Nepodařilo se načíst existující nabídku ${existingId}: ${e.message}`)
    // Fallback: vyhledej podle čísla z offerData
    const docNum = (offerData.offernum || offerData.number || '').trim()
    logger.warn(`[iDoklad] ID ${existingId} neexistuje (404). Hledám podle čísla "${docNum}"…`)
    if (!docNum) {
      throw new Error(`Nabídka ID ${existingId} v iDokladu neexistuje a chybí číslo pro dohledání. Aktualizace přerušena — nová nabídka NEBYLA vytvořena.`)
    }
    try {
      const searchRes = await apiGet(`/SalesOrders?filter=DocumentNumber~eq~${encodeURIComponent(docNum)}&pageSize=1`)
      const found = (searchRes?.Data?.Items || [])[0]
      if (found?.Id) {
        resolvedId = found.Id
        existing = found
        logger.info(`[iDoklad] ✓ Nalezena nabídka podle čísla ${docNum}: ID ${resolvedId}`)
      } else {
        // NEVYTVÁŘET novou — user chce pouze aktualizovat existující.
        throw new Error(`Nabídka "${docNum}" v iDokladu neexistuje (ID ${existingId} i číslo ${docNum}). Aktualizace přerušena — nová nabídka NEBYLA vytvořena. Pokud chceš nabídku poslat do iDokladu nově, použij primární tlačítko "Uložit do iDokladu" v kalkulátoru.`)
      }
    } catch(e2) {
      // Pokud to je naše vyhozená chyba (nenalezeno), propagujeme. Jinou chybu síťovou zabalíme
      if (/NEBYLA vytvořena/.test(e2.message)) throw e2
      throw new Error(`Dohledání nabídky "${docNum}" v iDokladu selhalo: ${e2.message}. Aktualizace přerušena — nová nabídka NEBYLA vytvořena.`)
    }
  }
  const oldNumber = existing.DocumentNumber
  const oldSerial = existing.DocumentSerialNumber
  logger.info(`[iDoklad] Aktualizace nabídky ${oldNumber} (serial: ${oldSerial}, ID: ${resolvedId})`)
  existingId = resolvedId

  // 2) Připrav data
  const contact = await findOrCreateContact(offerData)
  const items   = buildApiItems(offerData)
  if (items.length === 0) throw new Error('Nabídka neobsahuje žádné položky s cenou.')

  // iDoklad v3 nepodporuje PATCH/PUT na /SalesOrders/{id} → musíme DELETE + POST s DocumentSerialNumber.
  // Uchovej existing jako safety copy (pro případný rollback).
  const safetyCopy = JSON.parse(JSON.stringify(existing))

  // 3) DELETE staré
  try {
    await apiFetch('DELETE', `/SalesOrders/${existingId}`)
    logger.info(`[iDoklad] ✓ Stará nabídka smazána (serial ${oldSerial})`)
  } catch(e) {
    throw new Error(`Smazání staré nabídky ${oldNumber} selhalo: ${e.message}. Nabídka v iDokladu zůstává beze změny.`)
  }

  // 4) POST novou se stejným DocumentSerialNumber — iDoklad vrátí stejný DocumentNumber
  let defaults = {}
  try {
    const r = await apiGet('/SalesOrders/Default')
    defaults = r?.Data || {}
  } catch(e) { logger.warn('[iDoklad] /SalesOrders/Default:', e.message) }

  const customerName = (offerData.customer || '').trim()
  const body = {
    ...defaults,
    DocumentSerialNumber: oldSerial || defaults.DocumentSerialNumber,
    DateOfIssue:      parseDate(offerData.date || offerData.offerdate),
    DateOfExpiration: parseDate(offerData.valid || offerData.offervalid),
    Description:      offerData.poznamka || offerData.description || (customerName ? `Nabídka — ${customerName}` : 'Cenová nabídka'),
    CurrencyId:       1,
    Items:            items,
  }
  if (contact?.id) body.PartnerId = contact.id

  logger.info(`[iDoklad] POST /SalesOrders (serial=${oldSerial}, očekávám ${oldNumber}) — ${items.length} pol.`)
  let result
  try {
    result = await apiPost('/SalesOrders', body)
  } catch(e) {
    // KRITICKÉ: POST selhal po DELETE — pokus o rollback (znovu vytvoř starou)
    logger.error(`[iDoklad] POST selhal po DELETE! Zkouším rollback…`)
    try {
      const rollback = { ...safetyCopy }
      delete rollback.Id  // iDoklad přidělí nové ID
      await apiPost('/SalesOrders', rollback)
      logger.info('[iDoklad] ✓ Rollback uspěl — stará nabídka obnovena')
    } catch(rollErr) {
      logger.error(`[iDoklad] Rollback selhal: ${rollErr.message}`)
    }
    throw new Error(`POST nové nabídky selhal: ${e.message}. Provedli jsme pokus o obnovu staré verze.`)
  }

  const id     = result?.Data?.Id || result?.Id
  const number = result?.Data?.DocumentNumber || result?.DocumentNumber
  if (!id) throw new Error(`iDoklad nevrátil ID: ${JSON.stringify(result).substring(0, 200)}`)
  if (number && number !== oldNumber) {
    logger.warn(`[iDoklad] ⚠ iDoklad přidělil ${number} místo ${oldNumber} — serial kolize. Očekávané chování pokud byl serial přeskočen.`)
  }
  logger.info(`[iDoklad] ✓ Nabídka aktualizována: ${number} (ID: ${id})`)
  if (number) { const m=number.match(/CN(\d{4})(\d{4})/); if (m) confirmNumber(parseInt(m[2]),parseInt(m[1])) }
  return {
    id, number, oldNumber,
    contactFound:   !!contact?.id,
    contactCreated: contact?.created || false,
    customerName:   offerData.customer || '',
    openUrl:        `https://app.idoklad.cz/SalesOrder/Detail/${id}`,
    updated:        true,
  }
}

// ── Otevři iDoklad okno na konkrétní URL ─────────────────────────
function openIdokladWindow(url) {
  // Pokud session okno existuje a je přihlášeno, použij ho jako hlavní okno
  if (_sessionWin && !_sessionWin.isDestroyed()) {
    _sessionWin.loadURL(url)
    _sessionWin.show()
    _sessionWin.focus()
    return _sessionWin
  }
  // Jinak otevři nové okno se stejnou session partition
  const win = new BrowserWindow({
    width: 1280, height: 900,
    title: 'iDoklad — Nabídky',
    webPreferences: { nodeIntegration: false, contextIsolation: true, partition: PARTITION }
  })
  win.setMenuBarVisibility(false)
  win.loadURL(url)
  win.show()
  return win
}

// ── Kontrola existence čísla nabídky ─────────────────────────────
async function checkNumberExists(docNum) {
  try {
    const r = await apiGet(`/SalesOrders?filter=DocumentNumber~eq~${encodeURIComponent(docNum)}&pageSize=1`)
    const items = r?.Data?.Items || []
    if (items.length > 0) return { exists: true, id: items[0].Id, number: items[0].DocumentNumber }
    return { exists: false }
  } catch { return { exists: false } }
}

// ── IPC registrace ────────────────────────────────────────────────
function register() {

  // Test připojení (OAuth token + načtení nabídek)
  ipcMain.handle('idoklad-test', async () => {
    try {
      await getAccessToken()
      const next = await fetchNextNumberFromIdoklad().catch(() => getNextNumber().formatted)
      return { ok: true, nextNumber: next }
    } catch(e) { return { ok: false, error: e.message } }
  })

  // Příští číslo — tichý fallback pokud OAuth selže
  ipcMain.handle('idoklad-next-number', async () => {
    try { return await fetchNextNumberFromIdoklad() }
    catch { return getNextNumber().formatted }
  })

  ipcMain.handle('idoklad-check-number', async (_, docNum) => {
    try { return { ok: true, ...(await checkNumberExists(docNum)) } }
    catch(e) { return { ok: false, exists: false, error: e.message } }
  })

  // ── HLAVNÍ: vytvoř nabídku ────────────────────────────────────
  ipcMain.handle('idoklad-create-quote', async (_, offerData) => {
    try {
      logger.info(`[iDoklad] Vytvářím nabídku pro: "${offerData.customer}"`)
      const result = await createSalesQuote(offerData)
      // Otevři hotovou nabídku v iDoklad okně
      openIdokladWindow(result.openUrl)
      const nextNumber = await fetchNextNumberFromIdoklad().catch(() => getNextNumber().formatted)
      return { ok: true, ...result, nextNumber }
    } catch(e) {
      logger.error('[iDoklad] create-quote:', e.message)
      return { ok: false, error: e.message }
    }
  })

  // Přeposlat nabídku do iDokladu: aktualizuj existující (PUT) — zachová číslo
  ipcMain.handle('idoklad-resend-quote', async (_, { offerData, oldId }) => {
    try {
      // Pokud chybí oldId, zkus dohledat podle čísla (DocumentNumber) — může existovat,
      // jen nebyl uložen ID v cloud meta (starší nabídky před floor→iDoklad integrací)
      if (!oldId) {
        const docNum = (offerData.offernum || offerData.number || '').trim()
        if (docNum) {
          try {
            await getAccessToken()
            const searchRes = await apiGet(`/SalesOrders?filter=DocumentNumber~eq~${encodeURIComponent(docNum)}&pageSize=1`)
            const found = (searchRes?.Data?.Items || [])[0]
            if (found?.Id) {
              oldId = found.Id
              logger.info(`[iDoklad] resend-quote: oldId byl null, dohledáno podle čísla "${docNum}" → ID ${oldId}`)
            }
          } catch(e) { logger.warn(`[iDoklad] resend-quote number lookup: ${e.message}`) }
        }
      }
      if (oldId) {
        logger.info(`[iDoklad] Aktualizuji nabídku (ID: ${oldId}) pro: "${offerData.customer}"`)
        const result = await updateSalesQuote(oldId, offerData)
        openIdokladWindow(result.openUrl)
        return { ok: true, ...result, resent: true }
      } else {
        logger.info(`[iDoklad] Vytvářím novou nabídku (žádné staré ID) pro: "${offerData.customer}"`)
        const result = await createSalesQuote(offerData)
        openIdokladWindow(result.openUrl)
        const nextNumber = await fetchNextNumberFromIdoklad().catch(() => getNextNumber().formatted)
        return { ok: true, ...result, nextNumber, resent: true }
      }
    } catch(e) {
      logger.error('[iDoklad] resend-quote:', e.message)
      return { ok: false, error: e.message }
    }
  })

  // Otevři existující nabídku v iDoklad okně (pro náhled)
  // Nejprve ověří existenci přes API — pokud byla smazána v iDokladu, vrátí chybu
  ipcMain.handle('idoklad-view-quote', async (_, id) => {
    if (!id) return { ok: false, error: 'Chybí ID nabídky' }
    try {
      const r = await apiFetch('GET', `/SalesOrders/${id}`)
      if (!r?.Data?.Id) return { ok: false, notFound: true, error: 'Nabídka v iDokladu neexistuje (možná smazána)' }
    } catch(e) {
      // 404 → už neexistuje
      if (/→ 404/.test(e.message)) return { ok: false, notFound: true, error: 'Nabídka v iDokladu neexistuje (možná smazána)' }
      // jiná chyba (síť, auth) — stejně zkus otevřít
      logger.warn('[iDoklad] view-quote ověření selhalo:', e.message)
    }
    openIdokladWindow(`https://app.idoklad.cz/SalesOrder/Detail/${id}`)
    return { ok: true }
  })

  // Seznam aktivních zálohových faktur (rozdělané zakázky)
  ipcMain.handle('idoklad-list-proformas', async (_, opts = {}) => {
    try {
      const includeBilled = opts.includeBilled !== false  // default: vše
      // Stránkování — načti všechny stránky proforem + paralelně všechny SalesOrders (nabídky)
      const pageSize = 200
      const fetchAllPages = async (endpoint) => {
        const first = await apiGet(`${endpoint}?pageSize=${pageSize}&page=1&sort=DateOfIssue~desc`)
        const totalPages = first?.Data?.TotalPages || 1
        let all = first?.Data?.Items || []
        for (let p = 2; p <= totalPages; p++) {
          const next = await apiGet(`${endpoint}?pageSize=${pageSize}&page=${p}&sort=DateOfIssue~desc`)
          all = all.concat(next?.Data?.Items || [])
        }
        return all
      }
      const [items, salesOrders] = await Promise.all([
        fetchAllPages('/ProformaInvoices'),
        fetchAllPages('/SalesOrders'),
      ])
      // Mapa SalesOrders podle DocumentNumber pro rychlé hledání
      const soMap = new Map()
      salesOrders.forEach(so => { if (so.DocumentNumber) soMap.set(so.DocumentNumber, so) })

      // Najdi CN číslo v popisu (např. "…dle cenové nabídky CN20250002" nebo "CN Gajdoš…")
      const extractCnNumber = (desc) => {
        if (!desc) return null
        const m = desc.match(/CN\d{8}/i)
        return m ? m[0].toUpperCase() : null
      }

      // Z položek SalesOrder spočítá: počet dveří + m² podlah (jeden prioritní řádek)
      const countItems = (so) => {
        if (!so) return { doors: 0, floorM2: 0, floorType: null }
        let doors = 0
        const accessoryRe = /^[^/|]{0,45}\b(klik[ay]|kování|zárub|montáž|doprava|sleva|zaokrouhl|oboustr|dojezd|víceprác|vícepráce|hoblování|kartáček|protiplech)\b/i
        const doorRe = /\bdveř[eí]\b|\b(standard|primum|premium|fabi|fabe)\b/i

        // Podlahy — prioritní hledání jedné položky: vinyl → laminát → dřevo → koberec → stěrka
        // Kvalifikuje jen položka s jednotkou m²/m2. Pokud název neobsahuje keyword,
        // zkus odvodit typ i z popisu nabídky (Description) — stěžejní info bývá tam.
        const floorCandidates = (so.Items || []).filter(it => /m²|m2/.test((it.Unit || '').toLowerCase()))
        const soDesc = so.Description || ''
        const findByName = (regex) => floorCandidates.find(it => regex.test(it.Name || ''))
        const fallbackBySoDesc = (regex) => (regex.test(soDesc) ? floorCandidates[0] : null)
        // vinyl zahrnuje i SPC, RIGID, LVT (komerční typy vinylových podlah)
        const vinylRe = /vinyl|\bSPC\b|rigid|\bLVT\b/i
        const floor = findByName(vinylRe)
          || findByName(/laminát/i)
          || findByName(/dřev|dřevě|parket/i)
          || findByName(/koberec|kobere/i)
          || findByName(/samoniv|stěrk/i)
          // Fallback: odvoď podle popisu nabídky
          || fallbackBySoDesc(vinylRe)
          || fallbackBySoDesc(/laminát/i)
          || fallbackBySoDesc(/dřev|dřevě|parket/i)
          || fallbackBySoDesc(/koberec|kobere/i)
          || fallbackBySoDesc(/samoniv|stěrk/i)
          // Poslední fallback: pokud SO description / item obsahuje "podlah", vezmi první m² položku
          || ((/podlah/i.test(soDesc) || floorCandidates.some(it => /podlah/i.test(it.Name || ''))) ? floorCandidates[0] : null)
        let floorM2 = 0, floorType = null
        if (floor) {
          floorM2 = parseFloat(floor.Amount) || 0
          const combined = (floor.Name || '') + ' ' + soDesc
          floorType = vinylRe.test(combined) ? 'vinyl'
                    : /laminát/i.test(combined) ? 'laminátová'
                    : /dřev|parket/i.test(combined) ? 'dřevěná'
                    : /koberec/i.test(combined) ? 'koberec'
                    : /samoniv|stěrk/i.test(combined) ? 'stěrka'
                    : 'podlaha'
        }

        // Dveře
        ;(so.Items || []).forEach(it => {
          const name = it.Name || ''
          const qty  = parseFloat(it.Amount) || 0
          if (doorRe.test(name) && !accessoryRe.test(name)) doors += qty
        })
        return { doors, floorM2, floorType }
      }

      const classify = (p) => {
        const text = [p.Description || '', ...(p.Items || []).map(i => i.Name || '')].join(' ').toLowerCase()
        if (/podlah|parket|vinyl|laminát|koberec/.test(text)) return 'podlahy'
        return 'dvere'
      }
      const validDate = (d) => d && !d.startsWith('1753') ? d : null

      // Normalizace jména pro fuzzy matching
      const normNick = s => (s||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim()
      // Fallback: najdi SalesOrder dle jména zákazníka + kategorie (podlahy/dveře)
      const findSoByCustomer = (proforma) => {
        const pNick = normNick(proforma.PartnerAddress?.NickName || proforma.PartnerAddress?.CompanyName || '')
        if (!pNick) return null
        const pText = ((proforma.Description || '') + ' ' + (proforma.Items || []).map(i => i.Name || '').join(' ')).toLowerCase()
        const pIsFloor = /podlah|parket|vinyl|laminát|koberec/.test(pText)
        const candidates = salesOrders.filter(so => {
          const soNick = normNick(so.PartnerAddress?.NickName || so.PartnerAddress?.CompanyName || '')
          return soNick && soNick === pNick
        })
        if (candidates.length === 0) return null
        if (candidates.length === 1) return candidates[0]
        // Více nabídek pro zákazníka → preferuj podle kategorie
        const matchCat = candidates.filter(so => {
          const soText = ((so.Description || '') + ' ' + (so.Items || []).map(i => i.Name || '').join(' ')).toLowerCase()
          const soIsFloor = /podlah|parket|vinyl|laminát|koberec/.test(soText)
          return pIsFloor === soIsFloor
        })
        return matchCat[0] || candidates[0]
      }

      const mapped = items
        .filter(p => includeBilled ? true : !p.AccountedByInvoiceId)
        .map(p => {
          const cnNum = extractCnNumber(p.Description) || extractCnNumber((p.Items || []).map(i => i.Name).join(' '))
          const so = (cnNum ? soMap.get(cnNum) : null) || findSoByCustomer(p)
          const counts = countItems(so)
          // Kategorii odvoď z reálných čísel — text v popisu bývá často nepřesný
          const realCategory = counts.doors > 0 ? 'dvere'
                             : counts.floorM2 > 0 ? 'podlahy'
                             : classify(p)
          return ({
          id:           p.Id,
          number:       p.DocumentNumber,
          customer:     p.PartnerAddress?.NickName || p.PartnerAddress?.CompanyName || '—',
          mistoStavby: (() => {
            // Preferuj DeliveryAddress (místo dodání = místo stavby), jinak PartnerAddress
            const a = p.DeliveryAddress && (p.DeliveryAddress.Street || p.DeliveryAddress.City)
              ? p.DeliveryAddress
              : p.PartnerAddress || {}
            const parts = [
              a.Street,
              [a.PostalCode, a.City].filter(Boolean).join(' ')
            ].filter(Boolean)
            return parts.length ? parts.join(', ') : '—'
          })(),
          dateIssue:    validDate(p.DateOfIssue),
          total:        (p.Items || []).reduce((s, i) => s + (i.Prices?.TotalWithVat || 0), 0),
          category:     realCategory,
          pocetDveri:   counts.doors,
          metryPodlah:  counts.floorM2,
          floorType:    counts.floorType,
          cnNumber:     cnNum,
          openUrl:      `https://app.idoklad.cz/ProformaInvoice/Detail/${p.Id}`,
        })})

      logger.info(`[iDoklad] ProformaInvoices: ${mapped.length} rozdělaných (celkem ${items.length})`)
      return { ok: true, items: mapped }
    } catch(e) {
      logger.error('[iDoklad] list-proformas:', e.message)
      return { ok: false, error: e.message }
    }
  })

  // Otevři zálohovou fakturu v iDokladu
  ipcMain.handle('idoklad-view-proforma', (_, id) => {
    if (!id) return { ok: false }
    openIdokladWindow(`https://app.idoklad.cz/ProformaInvoice/Detail/${id}`)
    return { ok: true }
  })

  // Najdi nabídku v iDokladu podle čísla dokladu (pro dohledání starých nabídek)
  ipcMain.handle('idoklad-find-by-number', async (_, docNumber) => {
    try {
      if (!docNumber) return { ok: false, error: 'Chybí číslo nabídky' }
      const r = await apiGet(`/SalesOrders?filter=DocumentNumber~eq~${encodeURIComponent(docNumber)}&pageSize=1`)
      const items = r?.Data?.Items || []
      if (items.length > 0) {
        return { ok: true, id: items[0].Id, number: items[0].DocumentNumber }
      }
      return { ok: false, notFound: true }
    } catch(e) { return { ok: false, error: e.message } }
  })

  ipcMain.handle('idoklad-sync-number', async (_, realNumber) => {
    try {
      if (!realNumber) return { ok: false }
      const m = realNumber.match(/CN(\d{4})(\d{4})/)
      if (!m) return { ok: false }
      confirmNumber(parseInt(m[2]), parseInt(m[1]))
      return { ok: true, nextNumber: getNextNumber().formatted }
    } catch(e) { return { ok: false, error: e.message } }
  })

  // Otevři iDoklad okno manuálně
  ipcMain.handle('idoklad-open-quote', async (_, id) => {
    const url = (!id || id === 'Create' || id === 'Add' || id === 'new')
      ? 'https://app.idoklad.cz/SalesOrder/Index'
      : `https://app.idoklad.cz/SalesOrder/Detail/${id}`
    openIdokladWindow(url)
    return { ok: true }
  })

  // Ruční ověření OAuth tokenu
  ipcMain.handle('idoklad-login', async () => {
    try {
      await getAccessToken()
      return { ok: true }
    } catch(e) { return { ok: false, error: e.message } }
  })

  // Odhlásit — vymaže OAuth token cache + session okna
  ipcMain.handle('idoklad-logout', async () => {
    try {
      _tokenCache = null
      if (_sessionWin && !_sessionWin.isDestroyed()) {
        const { session } = require('electron')
        const ses = session.fromPartition(PARTITION)
        await ses.clearStorageData({ storages: ['cookies', 'localstorage', 'sessionstorage'] })
        _sessionWin.destroy()
        _sessionWin = null
      }
      logger.info('[iDoklad] Odhlášení — token + session smazány')
      return { ok: true }
    } catch(e) { return { ok: false, error: e.message } }
  })
}

module.exports = { register, getNextNumber, formatDocNumber }
