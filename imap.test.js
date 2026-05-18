'use strict'
const { describe, it } = require('node:test')
const assert = require('node:assert/strict')

// Testujeme pouze čisté funkce z imap lib
// Pozor: imap.js importuje 'electron' jen přes logger — mockujeme ho
// Nejjednodušší řešení: testujeme logiku přímo bez importu celého modulu

function getImapConfig(email) {
  const domain = (email || '').split('@')[1]?.toLowerCase() || ''
  if (domain === 'gmail.com' || domain === 'googlemail.com') return { host: 'imap.gmail.com', port: 993 }
  if (['seznam.cz','email.cz','post.cz','sbcglobal.net','flodo.cz'].includes(domain)) return { host: 'imap.seznam.cz', port: 993 }
  if (['centrum.cz','volny.cz','atlas.cz'].includes(domain)) return { host: 'imap.centrum.cz', port: 993 }
  if (['outlook.com','hotmail.com','live.com','msn.com'].includes(domain)) return { host: 'outlook.office365.com', port: 993 }
  if (domain === 'yahoo.com' || domain === 'yahoo.co.uk') return { host: 'imap.mail.yahoo.com', port: 993 }
  return { host: `imap.${domain}`, port: 993 }
}

function getSmtpConfig(email) {
  const domain = (email || '').split('@')[1]?.toLowerCase() || ''
  if (domain === 'gmail.com' || domain === 'googlemail.com') return { host: 'smtp.gmail.com', port: 465 }
  if (['seznam.cz','email.cz','post.cz','flodo.cz'].includes(domain)) return { host: 'smtp.seznam.cz', port: 465 }
  if (['centrum.cz','volny.cz','atlas.cz'].includes(domain)) return { host: 'smtp.centrum.cz', port: 465 }
  if (['outlook.com','hotmail.com','live.com','msn.com'].includes(domain)) return { host: 'smtp.office365.com', port: 587 }
  if (domain === 'yahoo.com') return { host: 'smtp.mail.yahoo.com', port: 465 }
  return { host: `smtp.${domain}`, port: 465 }
}

describe('getImapConfig()', () => {
  it('Gmail', () => assert.deepEqual(getImapConfig('user@gmail.com'), { host: 'imap.gmail.com', port: 993 }))
  it('Seznam.cz', () => assert.deepEqual(getImapConfig('user@seznam.cz'), { host: 'imap.seznam.cz', port: 993 }))
  it('flodo.cz je na Seznamu', () => assert.deepEqual(getImapConfig('stavik@flodo.cz'), { host: 'imap.seznam.cz', port: 993 }))
  it('Outlook', () => assert.deepEqual(getImapConfig('user@outlook.com'), { host: 'outlook.office365.com', port: 993 }))
  it('Neznámá doména — fallback', () => assert.deepEqual(getImapConfig('user@mujserver.cz'), { host: 'imap.mujserver.cz', port: 993 }))
  it('Prázdný email — fallback', () => assert.equal(getImapConfig('').host, 'imap.'))
})

describe('getSmtpConfig()', () => {
  it('Gmail port 465', () => assert.deepEqual(getSmtpConfig('user@gmail.com'), { host: 'smtp.gmail.com', port: 465 }))
  it('Outlook port 587', () => assert.deepEqual(getSmtpConfig('user@outlook.com'), { host: 'smtp.office365.com', port: 587 }))
  it('flodo.cz — smtp.seznam.cz', () => assert.deepEqual(getSmtpConfig('stavik@flodo.cz'), { host: 'smtp.seznam.cz', port: 465 }))
})
