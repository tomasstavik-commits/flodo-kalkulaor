'use strict'
const { ipcMain, BrowserWindow, dialog, shell } = require('electron')
const path = require('path')
const fs = require('fs')
const nodemailer = require('nodemailer')
const { ImapFlow } = require('imapflow')
const { simpleParser } = require('mailparser')
const { getImapConfig, getSmtpConfig, imap7to8, rawImapListFolders, rawImapFetchEmails, rawImapFetchBody } = require('../lib/imap')
const logger = require('../lib/logger')

// ── Raw IMAP stažení přílohy ─────────────────────────────────────

async function rawDownloadAttachment(user, pass, targetFolder, uid) {
  const tls = require('tls')
  return new Promise((resolve, reject) => {
    let buf = '', phase = 'greeting', currentTag = null
    let rawBody = '', expectedBytes = 0, bodyStarted = false
    let tagNum = 0
    const nextTag = (p = 'D') => p + String(++tagNum).padStart(2, '0')
    const send = (sock, cmd) => { currentTag = nextTag(); sock.write(`${currentTag} ${cmd}\r\n`) }

    const sock = tls.connect({ host: getImapConfig(user).host, port: 993, rejectUnauthorized: false }, () => {})
    sock.on('data', chunk => {
      buf += chunk.toString('binary')
      if (bodyStarted) {
        if (buf.length >= expectedBytes) {
          rawBody = buf.substring(0, expectedBytes); buf = buf.substring(expectedBytes)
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
          if (line.startsWith(currentTag + ' OK')) { phase = 'select'; send(sock, `SELECT "${targetFolder}"`) }
          else if (line.startsWith(currentTag + ' NO') || line.startsWith(currentTag + ' BAD')) {
            phase = 'auth2'
            send(sock, `LOGIN "${user}" "${pass.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
          }
        } else if (phase === 'auth2') {
          if (line.startsWith(currentTag + ' OK')) { phase = 'select'; send(sock, `SELECT "${targetFolder}"`) }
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
      if (!rawBody) { resolve(null); return }
      try { resolve(await simpleParser(Buffer.from(rawBody, 'binary'))) }
      catch { resolve(null) }
    })
    sock.on('error', reject)
    sock.setTimeout(30000, () => { sock.destroy(); reject(new Error('Timeout')) })
  })
}

// ── IPC registrace ────────────────────────────────────────────────

function register(mainWindow, getPendingOfferData) {

  // Seznam složek
  ipcMain.handle('imap-list-folders', async (_, { user, pass }) => {
    try {
      const rawFolders = await rawImapListFolders(user, pass)
      logger.debug('[IMAP] raw LIST:', rawFolders.map(f => `${f.path}(${f.flags})`).join(', '))

      const find = (flag) => rawFolders.find(f => f.flags.includes(flag))
      const folderMap = {
        Sent:  find('\\Sent')?.path  || null,
        Spam:  (find('\\Junk') || find('\\Spam'))?.path || null,
        Trash: find('\\Trash')?.path || null,
      }
      const folders = rawFolders.map(f => ({
        path: f.path,
        name: imap7to8(f.path),
        specialUse: f.flags.includes('\\Sent') ? '\\Sent' : f.flags.includes('\\Junk') ? '\\Junk' : f.flags.includes('\\Trash') ? '\\Trash' : null,
        delimiter: f.delimiter
      }))
      return { success: true, folders, folderMap }
    } catch (e) {
      logger.error('[IMAP] list-folders:', e.message)
      return { success: false, error: e.message }
    }
  })

  // Smazat email
  ipcMain.handle('imap-delete-email', async (_, { user, pass, folder, uid }) => {
    const client = new ImapFlow({ host: getImapConfig(user).host, port: 993, secure: true, auth: { user, pass }, logger: false })
    try {
      await client.connect()
      await client.mailboxOpen(folder || 'INBOX')
      await client.messageDelete({ uid }, { uid: true })
      await client.logout()
      return { success: true }
    } catch (e) {
      try { await client.logout() } catch { }
      logger.error('[IMAP] delete-email:', e.message)
      return { success: false, error: e.message }
    }
  })

  // Načíst seznam emailů
  ipcMain.handle('fetch-emails', async (_, { user, pass, folder, limit }) => {
    const targetFolder = folder || 'INBOX'
    logger.info('[IMAP] fetch-emails:', targetFolder)

    if (targetFolder === 'INBOX') {
      const client = new ImapFlow({ host: getImapConfig(user).host, port: 993, secure: true, auth: { user, pass }, logger: false })
      try {
        await client.connect()
        const lock = await client.getMailboxLock('INBOX')
        const emails = []
        try {
          const total = client.mailbox.exists
          if (total === 0) { lock.release(); await client.logout(); return { success: true, emails: [] } }
          const from = Math.max(1, total - (limit || 50) + 1)
          for await (const msg of client.fetch(`${from}:${total}`, { envelope: true, flags: true })) {
            try {
              const env = msg.envelope || {}
              emails.push({
                uid: msg.uid, seq: msg.seq,
                subject: env.subject || '(bez předmětu)',
                from: env.from?.[0] ? (env.from[0].name || env.from[0].address || '') : '',
                to: env.to?.[0]?.address || '',
                date: env.date,
                seen: msg.flags?.has('\\Seen') || false,
                preview: '', loaded: false
              })
            } catch { }
          }
        } finally { lock.release() }
        await client.logout()
        return { success: true, emails: emails.reverse() }
      } catch (e) {
        try { await client.logout() } catch { }
        logger.error('[IMAP] fetch-emails INBOX:', e.message)
        return { success: false, error: e.message }
      }
    } else {
      try {
        const emails = await rawImapFetchEmails(user, pass, targetFolder, limit)
        return { success: true, emails }
      } catch (e) {
        logger.error('[IMAP] fetch-emails raw:', e.message)
        return { success: false, error: e.message }
      }
    }
  })

  // Načíst tělo emailu
  ipcMain.handle('fetch-email-body', async (_, { user, pass, folder, uid }) => {
    const targetFolder = folder || 'INBOX'
    logger.info('[IMAP] fetch-email-body:', targetFolder, 'uid:', uid)

    if (targetFolder === 'INBOX') {
      const client = new ImapFlow({ host: getImapConfig(user).host, port: 993, secure: true, auth: { user, pass }, logger: false })
      try {
        await client.connect()
        const lock = await client.getMailboxLock('INBOX')
        let result = null
        try {
          for await (const msg of client.fetch({ uid }, { source: true }, { uid: true })) {
            try {
              const parsed = await simpleParser(msg.source)
              result = {
                subject: parsed.subject || '', from: parsed.from?.text || '',
                to: parsed.to?.text || '', date: parsed.date,
                text: parsed.text || '', html: parsed.html || '',
                attachments: (parsed.attachments || []).map(a => ({ filename: a.filename || 'příloha', contentType: a.contentType, size: a.size || 0 }))
              }
            } catch { }
          }
          if (result) { try { await client.messageFlagsAdd({ uid }, ['\\Seen'], { uid: true }) } catch { } }
        } finally { lock.release() }
        await client.logout()
        return result ? { success: true, ...result } : { success: false, error: 'Email nenalezen' }
      } catch (e) {
        try { await client.logout() } catch { }
        logger.error('[IMAP] fetch-email-body INBOX:', e.message)
        return { success: false, error: e.message }
      }
    } else {
      try {
        return await rawImapFetchBody(user, pass, targetFolder, uid)
      } catch (e) {
        logger.error('[IMAP] fetch-email-body raw:', e.message)
        return { success: false, error: e.message }
      }
    }
  })

  // Reply email
  ipcMain.handle('reply-email', async (_, { to, subject, html, smtpPassword, smtpUser }) => {
    try {
      const user = smtpUser || 'stavik@flodo.cz'
      const smtpCfg = getSmtpConfig(user)
      const transporter = nodemailer.createTransport({
        host: smtpCfg.host, port: smtpCfg.port, secure: smtpCfg.port === 465,
        auth: { user, pass: smtpPassword }
      })
      await transporter.sendMail({ from: user, to, subject, html })
      return { success: true }
    } catch (e) {
      logger.error('[SMTP] reply-email:', e.message)
      return { success: false, error: e.message }
    }
  })

  // Odeslat email s PDF přílohou
  ipcMain.handle('send-email', async (_, { to, subject, html, smtpPassword, smtpUser, offernum }) => {
    try {
      const user = smtpUser || 'stavik@flodo.cz'
      let pdfBuffer = null

      // Generuj PDF v skrytém okně
      try {
        const pdfWin = new BrowserWindow({
          width: 900, height: 1200, show: false,
          webPreferences: { nodeIntegration: false, contextIsolation: true, webSecurity: false, preload: path.join(__dirname, '..', '..', 'preload.js') }
        })
        await pdfWin.loadFile('src/nabidka_print.html')
        await new Promise(r => setTimeout(r, 600))
        const pendingData = getPendingOfferData()
        if (pendingData) {
          await pdfWin.webContents.executeJavaScript(`
            (function() {
              const d = ${JSON.stringify(pendingData)};
              if (typeof renderOffer === 'function') renderOffer(d);
              else { window.addEventListener('message', e => { if (e.data?.type === 'FLODO_OFFER') renderOffer(e.data.data); }); window.postMessage({ type: 'FLODO_OFFER', data: d }, '*'); }
            })();
          `)
        }
        await new Promise(r => setTimeout(r, 1500))
        pdfBuffer = await pdfWin.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { marginType: 'none' } })
        pdfWin.destroy()
      } catch (pdfErr) {
        logger.warn('[EMAIL] PDF generation failed:', pdfErr.message)
      }

      const smtpCfg = getSmtpConfig(user)
      const transporter = nodemailer.createTransport({
        host: smtpCfg.host, port: smtpCfg.port, secure: smtpCfg.port === 465,
        auth: { user, pass: smtpPassword }
      })
      await transporter.sendMail({
        from: `"${user}" <${user}>`, to, subject, html,
        attachments: pdfBuffer ? [{ filename: `FLODO_nabidka_${offernum || 'nabidka'}.pdf`, content: pdfBuffer, contentType: 'application/pdf' }] : []
      })
      return { success: true }
    } catch (e) {
      logger.error('[SMTP] send-email:', e.message)
      return { success: false, error: e.message }
    }
  })

  // Stáhnout přílohu
  ipcMain.handle('download-attachment', async (_, { user, pass, folder, uid, attachIndex, autoOpen }) => {
    const targetFolder = folder || 'INBOX'
    try {
      const parsed = await rawDownloadAttachment(user, pass, targetFolder, uid)
      if (!parsed?.attachments?.[attachIndex]) return { success: false, error: 'Příloha nenalezena' }

      const a = parsed.attachments[attachIndex]
      const attachData = { filename: a.filename || 'priloha', content: a.content, contentType: a.contentType }

      if (!attachData.content) return { success: false, error: 'Příloha je prázdná' }

      if (autoOpen) {
        const os = require('os')
        const tmpPath = path.join(os.tmpdir(), attachData.filename)
        fs.writeFileSync(tmpPath, attachData.content)
        shell.openPath(tmpPath)
        return { success: true, filePath: tmpPath }
      } else {
        const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
          title: 'Uložit přílohu', defaultPath: attachData.filename
        })
        if (canceled || !filePath) return { success: false }
        fs.writeFileSync(filePath, attachData.content)
        return { success: true, filePath }
      }
    } catch (e) {
      logger.error('[IMAP] download-attachment:', e.message)
      return { success: false, error: e.message }
    }
  })

}

module.exports = { register }
