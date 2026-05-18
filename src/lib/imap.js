'use strict'
const tls = require('tls')
const logger = require('./logger')

// ── Detekce IMAP / SMTP serveru podle domény ──────────────────────

function getImapConfig(email) {
  const domain = (email || '').split('@')[1]?.toLowerCase() || ''
  if (domain === 'gmail.com' || domain === 'googlemail.com')
    return { host: 'imap.gmail.com', port: 993 }
  if (['seznam.cz','email.cz','post.cz','sbcglobal.net','flodo.cz'].includes(domain))
    return { host: 'imap.seznam.cz', port: 993 }
  if (['centrum.cz','volny.cz','atlas.cz'].includes(domain))
    return { host: 'imap.centrum.cz', port: 993 }
  if (['outlook.com','hotmail.com','live.com','msn.com'].includes(domain))
    return { host: 'outlook.office365.com', port: 993 }
  if (domain === 'yahoo.com' || domain === 'yahoo.co.uk')
    return { host: 'imap.mail.yahoo.com', port: 993 }
  return { host: `imap.${domain}`, port: 993 }
}

function getSmtpConfig(email) {
  const domain = (email || '').split('@')[1]?.toLowerCase() || ''
  if (domain === 'gmail.com' || domain === 'googlemail.com')
    return { host: 'smtp.gmail.com', port: 465 }
  if (['seznam.cz','email.cz','post.cz','flodo.cz'].includes(domain))
    return { host: 'smtp.seznam.cz', port: 465 }
  if (['centrum.cz','volny.cz','atlas.cz'].includes(domain))
    return { host: 'smtp.centrum.cz', port: 465 }
  if (['outlook.com','hotmail.com','live.com','msn.com'].includes(domain))
    return { host: 'smtp.office365.com', port: 587 }
  if (domain === 'yahoo.com')
    return { host: 'smtp.mail.yahoo.com', port: 465 }
  return { host: `smtp.${domain}`, port: 465 }
}

// ── Dekódování IMAP Modified UTF-7 ───────────────────────────────

function imap7to8(str) {
  if (!str || !str.includes('&')) return str
  try {
    return str.replace(/&([^-]*)-/g, (_, b64) => {
      if (!b64) return '&'
      const bytes = Buffer.from(b64.replace(/,/g, '/'), 'base64')
      let out = ''
      for (let i = 0; i < bytes.length; i += 2)
        out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1])
      return out
    })
  } catch { return str }
}

// ── Dekódování MIME encoded-word ─────────────────────────────────

function decodeMime(str) {
  if (!str || !str.includes('=?')) return str
  return str.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_, charset, enc, text) => {
    try {
      if (enc.toUpperCase() === 'B') return Buffer.from(text, 'base64').toString('utf8')
      if (enc.toUpperCase() === 'Q')
        return Buffer.from(
          text.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))),
          'binary'
        ).toString('utf8')
    } catch { }
    return text
  })
}

// ── Pomocná funkce pro raw TLS socket ────────────────────────────

function createSocket(email) {
  return tls.connect({ host: getImapConfig(email).host, port: 993, rejectUnauthorized: false }, () => {})
}

function tagGenerator() {
  let n = 0
  return (prefix = 'T') => prefix + String(++n).padStart(2, '0')
}

// ── Raw IMAP LIST složek ─────────────────────────────────────────

async function rawImapListFolders(user, pass) {
  return new Promise((resolve, reject) => {
    const folders = []
    let buf = '', phase = 'greeting', currentTag = null
    const nextTag = tagGenerator()
    const send = (sock, cmd) => { currentTag = nextTag(); sock.write(`${currentTag} ${cmd}\r\n`) }

    const sock = createSocket(user)
    sock.on('data', chunk => {
      buf += chunk.toString()
      let idx
      while ((idx = buf.indexOf('\r\n')) !== -1) {
        const line = buf.substring(0, idx); buf = buf.substring(idx + 2)
        logger.debug('[LIST<<]', line.substring(0, 120))

        if (phase === 'greeting' && line.startsWith('* OK')) {
          phase = 'auth'
          send(sock, `AUTHENTICATE PLAIN ${Buffer.from('\0' + user + '\0' + pass).toString('base64')}`)
        } else if (phase === 'auth') {
          if (line.startsWith(currentTag + ' OK')) { phase = 'list'; send(sock, 'LIST "" "*"') }
          else if (line.startsWith(currentTag + ' NO') || line.startsWith(currentTag + ' BAD')) {
            phase = 'auth2'
            send(sock, `LOGIN "${user}" "${pass.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
          }
        } else if (phase === 'auth2') {
          if (line.startsWith(currentTag + ' OK')) { phase = 'list'; send(sock, 'LIST "" "*"') }
          else { sock.destroy(); reject(new Error('Přihlášení selhalo')) }
        } else if (phase === 'list') {
          const m = line.match(/^\* LIST \(([^)]*)\) "([^"]*)" "?([^"]+)"?$/)
          if (m) folders.push({ flags: m[1], delimiter: m[2], path: m[3] })
          if (line.startsWith(currentTag + ' OK')) { phase = 'logout'; send(sock, 'LOGOUT') }
        } else if (phase === 'logout') {
          if (line.includes('BYE') || line.startsWith(currentTag + ' OK')) { sock.destroy(); resolve(folders) }
        }
      }
    })
    sock.on('error', reject)
    sock.setTimeout(15000, () => { sock.destroy(); reject(new Error('Timeout')) })
  })
}

// ── Raw IMAP FETCH seznam emailů ─────────────────────────────────

async function rawImapFetchEmails(user, pass, mailbox, limit) {
  return new Promise((resolve, reject) => {
    const emails = []
    let buf = '', phase = 'greeting', currentTag = null, total = 0
    const nextTag = tagGenerator()
    const send = (sock, cmd) => {
      currentTag = nextTag()
      const safe = cmd.startsWith('AUTHENTICATE') || cmd.startsWith('LOGIN')
      logger.debug('[RAW>>]', currentTag, safe ? cmd.split(' ')[0] + ' ***' : cmd.substring(0, 80))
      sock.write(`${currentTag} ${cmd}\r\n`)
    }

    const sock = createSocket(user)
    sock.on('data', chunk => {
      buf += chunk.toString()
      let idx
      while ((idx = buf.indexOf('\r\n')) !== -1) {
        const line = buf.substring(0, idx); buf = buf.substring(idx + 2)
        if (!line.includes('FLAGS') && !line.includes('FETCH')) logger.debug('[RAW<<]', line.substring(0, 100))

        if (phase === 'greeting' && line.startsWith('* OK')) {
          phase = 'auth'
          send(sock, `AUTHENTICATE PLAIN ${Buffer.from('\0' + user + '\0' + pass).toString('base64')}`)
        } else if (phase === 'auth') {
          if (line.startsWith(currentTag + ' OK')) { phase = 'select'; send(sock, `SELECT "${mailbox}"`) }
          else if (line.startsWith(currentTag + ' NO') || line.startsWith(currentTag + ' BAD')) {
            phase = 'auth2'
            send(sock, `LOGIN "${user}" "${pass.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
          }
        } else if (phase === 'auth2') {
          if (line.startsWith(currentTag + ' OK')) { phase = 'select'; send(sock, `SELECT "${mailbox}"`) }
          else { sock.destroy(); reject(new Error('Přihlášení selhalo: ' + line)) }
        } else if (phase === 'select') {
          const em = line.match(/^\* (\d+) EXISTS/)
          if (em) total = parseInt(em[1])
          if (line.startsWith(currentTag + ' OK')) {
            if (total === 0) { phase = 'logout'; send(sock, 'LOGOUT') }
            else {
              phase = 'fetch'
              const from = Math.max(1, total - (limit || 50) + 1)
              send(sock, `FETCH ${from}:${total} (UID FLAGS ENVELOPE)`)
            }
          } else if (line.startsWith(currentTag + ' NO') || line.startsWith(currentTag + ' BAD')) {
            sock.destroy(); reject(new Error('SELECT failed: ' + line))
          }
        } else if (phase === 'fetch') {
          if (line.startsWith('* ') && line.includes('FETCH')) {
            try {
              const uidM = line.match(/UID (\d+)/)
              const flagsM = line.match(/FLAGS \(([^)]*)\)/)
              const seen = !!(flagsM && flagsM[1].includes('\\Seen'))
              let subject = '(bez předmětu)', from = '', date = null

              const envIdx = line.indexOf('ENVELOPE (')
              if (envIdx !== -1) {
                const rest = line.substring(envIdx + 10)
                const tokens = []
                let i = 0
                while (i < rest.length && tokens.length < 3) {
                  if (rest[i] === '"') {
                    let s = '', j = i + 1
                    while (j < rest.length) {
                      if (rest[j] === '\\') { s += rest[j + 1]; j += 2 }
                      else if (rest[j] === '"') { j++; break }
                      else { s += rest[j++] }
                    }
                    tokens.push(s); i = j
                  } else if (rest.substring(i, i + 3) === 'NIL') { tokens.push(null); i += 3 }
                  else i++
                }
                if (tokens[0]) { try { date = new Date(tokens[0]) } catch { } }
                if (tokens[1]) subject = decodeMime(tokens[1])
                const fromM = rest.match(/\(\("([^"]*)" NIL "([^"]*)" "([^"]*)"\)/)
                if (fromM) from = decodeMime(fromM[1] ? `${fromM[1]} <${fromM[2]}@${fromM[3]}>` : `${fromM[2]}@${fromM[3]}`)
              }

              emails.push({ uid: uidM ? parseInt(uidM[1]) : 0, seq: emails.length, subject, from, date, seen, preview: '', loaded: false, to: '' })
            } catch (e) { logger.warn('[RAW] parse err:', e.message) }
          }
          if (line.startsWith(currentTag + ' OK')) { phase = 'logout'; send(sock, 'LOGOUT') }
          else if (line.startsWith(currentTag + ' NO') || line.startsWith(currentTag + ' BAD')) {
            sock.destroy(); reject(new Error('FETCH failed: ' + line))
          }
        } else if (phase === 'logout') {
          if (line.includes('BYE') || line.startsWith(currentTag + ' OK')) { sock.destroy(); resolve(emails.reverse()) }
        }
      }
    })
    sock.on('error', err => { logger.error('[RAW] error:', err.message); reject(err) })
    sock.on('close', () => { try { resolve(emails.reverse()) } catch { } })
    sock.setTimeout(20000, () => { sock.destroy(); reject(new Error('Timeout')) })
  })
}

// ── Raw IMAP FETCH tělo emailu ────────────────────────────────────

async function rawImapFetchBody(user, pass, mailbox, uid) {
  const { simpleParser } = require('mailparser')
  return new Promise((resolve, reject) => {
    let buf = '', phase = 'greeting', currentTag = null
    let rawBody = '', expectedBytes = 0, bodyStarted = false
    const nextTag = tagGenerator()
    const send = (sock, cmd) => { currentTag = nextTag(); sock.write(`${currentTag} ${cmd}\r\n`) }

    const sock = createSocket(user)
    sock.on('data', chunk => {
      buf += chunk.toString('binary')
      if (bodyStarted) {
        if (buf.length >= expectedBytes) {
          rawBody = buf.substring(0, expectedBytes)
          buf = buf.substring(expectedBytes)
          bodyStarted = false; phase = 'logout'; send(sock, 'LOGOUT')
        }
        return
      }
      let idx
      while ((idx = buf.indexOf('\r\n')) !== -1) {
        const line = buf.substring(0, idx); buf = buf.substring(idx + 2)
        if (phase === 'greeting' && line.startsWith('* OK')) {
          phase = 'auth'
          send(sock, `AUTHENTICATE PLAIN ${Buffer.from('\0' + user + '\0' + pass).toString('base64')}`)
        } else if (phase === 'auth') {
          if (line.startsWith(currentTag + ' OK')) { phase = 'select'; send(sock, `SELECT "${mailbox}"`) }
          else if (line.startsWith(currentTag + ' NO') || line.startsWith(currentTag + ' BAD')) {
            phase = 'auth2'
            send(sock, `LOGIN "${user}" "${pass.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
          }
        } else if (phase === 'auth2') {
          if (line.startsWith(currentTag + ' OK')) { phase = 'select'; send(sock, `SELECT "${mailbox}"`) }
          else { sock.destroy(); reject(new Error('Přihlášení selhalo')) }
        } else if (phase === 'select') {
          if (line.startsWith(currentTag + ' OK')) { phase = 'fetch'; send(sock, `UID FETCH ${uid} BODY.PEEK[]`) }
          else if (line.match(new RegExp(`^${currentTag} (NO|BAD)`))) { sock.destroy(); reject(new Error('SELECT failed: ' + line)) }
        } else if (phase === 'fetch') {
          const m = line.match(/\{(\d+)\}$/)
          if (m) {
            expectedBytes = parseInt(m[1]); bodyStarted = true
            if (buf.length >= expectedBytes) {
              rawBody = buf.substring(0, expectedBytes); buf = buf.substring(expectedBytes)
              bodyStarted = false; phase = 'logout'; send(sock, 'LOGOUT')
            }
            return
          }
          if (line.match(new RegExp(`^${currentTag} (NO|BAD)`))) { sock.destroy(); reject(new Error('FETCH failed: ' + line)) }
        } else if (phase === 'logout') {
          if (line.includes('BYE') || line.startsWith(currentTag + ' OK')) sock.destroy()
        }
      }
    })
    sock.on('close', async () => {
      if (!rawBody) { resolve({ success: false, error: 'Email nenalezen nebo prázdný' }); return }
      try {
        const parsed = await simpleParser(Buffer.from(rawBody, 'binary'))
        resolve({
          success: true,
          subject: parsed.subject || '',
          from: parsed.from?.text || '',
          to: parsed.to?.text || '',
          date: parsed.date,
          text: parsed.text || '',
          html: parsed.html || '',
          attachments: (parsed.attachments || []).map(a => ({ filename: a.filename || 'příloha', contentType: a.contentType, size: a.size || 0 }))
        })
      } catch (e) { resolve({ success: false, error: 'Parse error: ' + e.message }) }
    })
    sock.on('error', reject)
    sock.setTimeout(30000, () => { sock.destroy(); reject(new Error('Timeout')) })
  })
}

module.exports = { getImapConfig, getSmtpConfig, imap7to8, rawImapListFolders, rawImapFetchEmails, rawImapFetchBody }
