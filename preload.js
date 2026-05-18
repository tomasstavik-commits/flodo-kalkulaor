const { contextBridge, ipcRenderer, webFrame } = require('electron')

contextBridge.exposeInMainWorld('electronAPI', {
  saveOffer: (data) => ipcRenderer.invoke('save-offer', data),
  loadOffer: () => ipcRenderer.invoke('load-offer'),
  exportPdf: (offernum) => ipcRenderer.invoke('export-pdf', offernum),
  isElectron: true,

  // Supabase — Nabídky
  sbGetNabidky: () => ipcRenderer.invoke('sb-get-nabidky'),
  sbGetNabidka: (id) => ipcRenderer.invoke('sb-get-nabidka', id),
  sbSaveNabidka: (payload) => ipcRenderer.invoke('sb-save-nabidka', payload),
  sbDeleteNabidka: (id) => ipcRenderer.invoke('sb-delete-nabidka', id),

  // Verzování nabídek
  nabidkaGetVerze: (offernum) => ipcRenderer.invoke('nabidka-get-verze', offernum),
  nabidkaLoadVerze: (offernum, verze) => ipcRenderer.invoke('nabidka-load-verze', { offernum, verze }),

  // Supabase — Zákazníci
  sbGetZakaznici: () => ipcRenderer.invoke('sb-get-zakaznici'),
  sbSaveZakaznik: (payload) => ipcRenderer.invoke('sb-save-zakaznik', payload),
  sbUpdateZakaznik: (id, payload) => ipcRenderer.invoke('sb-update-zakaznik', id, payload),
  sbDeleteZakaznik: (id) => ipcRenderer.invoke('sb-delete-zakaznik', id),

  // Doprava
  dopravaVypocti: (from, to) => ipcRenderer.invoke('doprava-vypocti', from, to),

  // Supabase — Firma
  sbGetFirma: () => ipcRenderer.invoke('sb-get-firma'),
  sbSaveFirma: (payload) => ipcRenderer.invoke('sb-save-firma', payload),
  refocusWindow: () => ipcRenderer.invoke('refocus-window'),
  openKatalog: () => ipcRenderer.invoke('open-katalog'),
  openCagCenik: () => ipcRenderer.invoke('open-cag-cenik'),
  openCagPrirucka: () => ipcRenderer.invoke('open-cag-prirucka'),
  setOfferData: (data) => ipcRenderer.invoke('set-offer-data', data),
  getOfferData: () => ipcRenderer.invoke('get-offer-data'),
  matUseGet: () => ipcRenderer.invoke('mat-use-get'),
  matUseSet: (data) => ipcRenderer.invoke('mat-use-set', data),
  cnbGetEurRate: () => ipcRenderer.invoke('cnb-get-eur-rate'),
  sbListBackups: (offernum) => ipcRenderer.invoke('sb-list-backups', offernum),
  sbGetBackup: (fileName) => ipcRenderer.invoke('sb-get-backup', fileName),

  // Tisk / PDF
  printPreviewPdf: (filename) => ipcRenderer.invoke('print-preview-pdf', filename),
  savePdf: (filename) => ipcRenderer.invoke('print-preview-pdf', filename),

  // Email — IMAP / SMTP
  imapListFolders: (cfg) => ipcRenderer.invoke('imap-list-folders', cfg),
  fetchEmails: (cfg) => ipcRenderer.invoke('fetch-emails', cfg),
  fetchEmailBody: (cfg) => ipcRenderer.invoke('fetch-email-body', cfg),
  imapDeleteEmail: (cfg) => ipcRenderer.invoke('imap-delete-email', cfg),
  replyEmail: (cfg) => ipcRenderer.invoke('reply-email', cfg),
  sendEmail:  (cfg) => ipcRenderer.invoke('send-email', cfg),
  downloadAttachment: (cfg) => ipcRenderer.invoke('download-attachment', cfg),
  quitApp: () => ipcRenderer.invoke('quit-app'),

  // Zoom (přes Electron webFrame — neovlivňuje pozici fixed modalů)
  setZoomFactor: (f) => { try { webFrame.setZoomFactor(Number(f) || 1); return true; } catch(e) { return false; } },

  // CAG formulář
  generateCagForm: (data) => ipcRenderer.invoke('generate-cag-form', data),
  generateCAGForm: (data) => ipcRenderer.invoke('generate-cag-form', data),

  // Offline / cache
  checkOnline: () => ipcRenderer.invoke('check-online'),
  cacheClear: () => ipcRenderer.invoke('cache-clear'),

  // Session persistence (uložení přihlášených uživatelů na disk)
  saveSession:  (data) => ipcRenderer.invoke('save-session', data),
  loadSession:  () => ipcRenderer.invoke('load-session'),
  clearSession: () => ipcRenderer.invoke('clear-session'),

  // Aktualizace
  checkUpdates: () => ipcRenderer.invoke('check-updates'),

  // Události z main procesu → HTML
  onConnectionStatus: (cb) => ipcRenderer.on('connection-status', (_, data) => cb(data)),
  onUpdateDownloading: (cb) => ipcRenderer.on('update-downloading', () => cb()),
  onUpdateProgress: (cb) => ipcRenderer.on('update-progress', (_, pct) => cb(pct)),

  // Sync události
  onSyncStarted:  (cb) => ipcRenderer.on('sync-started', () => cb()),
  onSyncProgress: (cb) => ipcRenderer.on('sync-progress', (_, data) => cb(data)),
  onSyncDone:     (cb) => ipcRenderer.on('sync-done', (_, data) => cb(data)),

  // Manuální sync + počet čekajících
  syncPending:      () => ipcRenderer.invoke('sync-pending'),
  syncPendingCount: () => ipcRenderer.invoke('sync-pending-count'),
  appVersion: () => ipcRenderer.invoke('get-app-version'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),

  // MEGA Cloud Upload
  megaGetStorage:     ()       => ipcRenderer.invoke('mega-get-storage'),
  megaHasCreds:       ()       => ipcRenderer.invoke('mega-has-creds'),
  megaLoadCreds:      ()       => ipcRenderer.invoke('mega-load-creds'),
  megaClearCreds:     ()       => ipcRenderer.invoke('mega-clear-creds'),
  megaUploadZakazka:  (opts)   => ipcRenderer.invoke('mega-upload-zakazka', opts),
  megaSaveTempPdf:    (data)   => ipcRenderer.invoke('mega-save-temp-pdf', data),
  onMegaProgress:     (cb)     => ipcRenderer.on('mega-progress', (_, data) => cb(data)),
  megaGeneratePdf:    (opts)   => ipcRenderer.invoke('mega-generate-pdf', opts),
  generateCAGExcel:   (data, opts) => ipcRenderer.invoke('generate-cag-excel', data, opts),

  // iDoklad integrace
  idokladTest:        ()       => ipcRenderer.invoke('idoklad-test'),
  idokladNextNumber:  ()       => ipcRenderer.invoke('idoklad-next-number'),
  idokladCreateQuote: (data)   => ipcRenderer.invoke('idoklad-create-quote', data),
  idokladResendQuote: (payload) => ipcRenderer.invoke('idoklad-resend-quote', payload),
  idokladViewQuote:   (id)      => ipcRenderer.invoke('idoklad-view-quote', id),
  idokladFindByNumber:(num)     => ipcRenderer.invoke('idoklad-find-by-number', num),
  idokladListProformas: ()      => ipcRenderer.invoke('idoklad-list-proformas'),
  idokladViewProforma: (id)     => ipcRenderer.invoke('idoklad-view-proforma', id),
  idokladCheckNumber: (num)         => ipcRenderer.invoke('idoklad-check-number', num),
  idokladOpenQuote:   (id, fill)    => ipcRenderer.invoke('idoklad-open-quote', id, fill),
  idokladSyncNumber:  (num)         => ipcRenderer.invoke('idoklad-sync-number', num),
  onIdokladNumber:    (cb)          => ipcRenderer.on('idoklad-number-sync', (_, num) => cb(num)),

  // Google Reviews
  googleReviews: () => ipcRenderer.invoke('google-reviews'),
})
