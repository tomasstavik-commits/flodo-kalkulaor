'use strict'
/**
 * CAG formulář — generování Excel (.xlsx) souboru
 * Používá exceljs knihovnu
 * Umístění: src/ipc/cag-excel.js
 */

const path = require('path')
const fs   = require('fs')
const { app, shell } = require('electron')

function getExcelJs() {
  try { return require('exceljs') }
  catch(e) { throw new Error('exceljs není nainstalováno. Spusťte: npm install exceljs') }
}

// Barvy
const C = {
  navy:      '0D1035',
  navyLight: '1A1F5E',
  gold:      'C9963A',
  goldLight: 'F5D88A',
  white:     'FFFFFF',
  gray:      'F2F4F8',
  grayDark:  'D0D5E8',
  text:      '1A1A3E',
  border:    'B0B8D8',
  green:     '22C55E',
  red:       'EF4444',
}

async function generateCAGExcel(offerData) {
  const ExcelJS = getExcelJs()
  const wb = new ExcelJS.Workbook()
  wb.creator = 'FLODO Kalkulator'
  wb.created = new Date()

  // ── LIST 1: Souhrn objednávky ─────────────────────────────────
  const ws = wb.addWorksheet('CAG Formulář', {
    pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1 }
  })

  ws.columns = [
    { key: 'a', width: 5  },   // A — číslo
    { key: 'b', width: 28 },   // B — název/řada
    { key: 'c', width: 18 },   // C — podmodel
    { key: 'd', width: 12 },   // D — povrch
    { key: 'e', width: 8  },   // E — výplň
    { key: 'f', width: 7  },   // F — šířka
    { key: 'g', width: 7  },   // G — výška
    { key: 'h', width: 8  },   // H — strana
    { key: 'i', width: 14 },   // I — zárubně
    { key: 'j', width: 12 },   // J — kování
    { key: 'k', width: 7  },   // K — zárubeň mm
    { key: 'l', width: 8  },   // L — množství
    { key: 'm', width: 12 },   // M — cena/ks
    { key: 'n', width: 13 },   // N — celkem
    { key: 'o', width: 16 },   // O — poznámka
  ]

  // Helper funkce
  const fillCell = (cell, value, opts = {}) => {
    cell.value = value
    if (opts.bold)   cell.font = { ...(cell.font||{}), bold: true, name: 'Arial', size: opts.size || 10, color: { argb: 'FF' + (opts.color || C.text) } }
    else             cell.font = { name: 'Arial', size: opts.size || 10, color: { argb: 'FF' + (opts.color || C.text) } }
    if (opts.bg)     cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + opts.bg } }
    if (opts.align)  cell.alignment = { horizontal: opts.align, vertical: 'middle', wrapText: !!opts.wrap }
    else             cell.alignment = { vertical: 'middle', wrapText: !!opts.wrap }
    if (opts.format) cell.numFmt = opts.format
    if (opts.border) {
      const b = { style: 'thin', color: { argb: 'FF' + C.border } }
      cell.border = { top: b, left: b, bottom: b, right: b }
    }
  }

  const mergeFill = (ws, range, value, opts = {}) => {
    ws.mergeCells(range)
    const cell = ws.getCell(range.split(':')[0])
    fillCell(cell, value, opts)
  }

  let row = 1

  // ── HLAVIČKA ──────────────────────────────────────────────────
  ws.getRow(row).height = 36
  mergeFill(ws, `A${row}:I${row}`, '🚪  FLODO s.r.o. — Objednávkový formulář CAG České dveře', {
    bold: true, size: 14, color: C.white, bg: C.navy, align: 'left'
  })
  mergeFill(ws, `J${row}:O${row}`, '', { bg: C.navy })
  row++

  // ── INFO ŘÁDKY: zákazník + číslo objednávky ──────────────────
  ws.getRow(row).height = 18
  const firm = offerData.firm || {}
  mergeFill(ws, `A${row}:D${row}`, `Firma: ${firm.name || 'FLODO s.r.o.'}`, { bold: false, bg: C.navyLight, color: C.goldLight, size: 9 })
  mergeFill(ws, `E${row}:I${row}`, `IČO: ${firm.ico || ''}  |  Tel: ${firm.tel || ''}  |  ${firm.email || ''}`, { bg: C.navyLight, color: C.goldLight, size: 9 })
  mergeFill(ws, `J${row}:L${row}`, `Číslo nabídky: ${offerData.offernum || ''}`, { bold: true, bg: C.gold, color: C.white, align: 'center' })
  mergeFill(ws, `M${row}:O${row}`, `Datum: ${offerData.date || ''}`, { bold: true, bg: C.gold, color: C.white, align: 'center' })
  row++

  ws.getRow(row).height = 18
  mergeFill(ws, `A${row}:D${row}`, `Zákazník: ${offerData.customer || ''}`, { bold: true, size: 10, bg: C.gray })
  const custDetail = offerData.custDetail || {}
  mergeFill(ws, `E${row}:I${row}`, [custDetail.addr, custDetail.tel, custDetail.email].filter(Boolean).join('  |  '), { size: 9, bg: C.gray, color: '555577' })
  mergeFill(ws, `J${row}:L${row}`, `Místo stavby: ${offerData._misto || ''}`, { size: 9, bg: C.gray })
  mergeFill(ws, `M${row}:O${row}`, `IČO zákazníka: ${custDetail.ico || ''}`, { size: 9, bg: C.gray })
  row++

  row++ // Mezera

  // ── ZÁHLAVÍ TABULKY ───────────────────────────────────────────
  ws.getRow(row).height = 28
  const headers = [
    { col: 'A', label: '#',        align: 'center' },
    { col: 'B', label: 'Název pozice / Řada', align: 'left' },
    { col: 'C', label: 'Podmodel',  align: 'left' },
    { col: 'D', label: 'Povrch',    align: 'center' },
    { col: 'E', label: 'Výplň',     align: 'center' },
    { col: 'F', label: 'Š (cm)',    align: 'center' },
    { col: 'G', label: 'V (cm)',    align: 'center' },
    { col: 'H', label: 'Strana',    align: 'center' },
    { col: 'I', label: 'Zárubně',   align: 'left' },
    { col: 'J', label: 'Kování',    align: 'left' },
    { col: 'K', label: 'Zárubeň mm', align: 'center' },
    { col: 'L', label: 'Ks',        align: 'center' },
    { col: 'M', label: 'Cena/ks',   align: 'right' },
    { col: 'N', label: 'Celkem',    align: 'right' },
    { col: 'O', label: 'Poznámka',  align: 'left' },
  ]

  headers.forEach(h => {
    const cell = ws.getCell(`${h.col}${row}`)
    fillCell(cell, h.label, {
      bold: true, size: 9, color: C.white, bg: C.navyLight, align: h.align,
      border: true
    })
  })
  row++

  // ── ŘÁDKY POZIC ───────────────────────────────────────────────
  const dataRows = offerData.rows || []
  const firstDataRow = row
  let totalCelkem = 0

  dataRows.forEach((r, idx) => {
    const isEven = idx % 2 === 1
    const bg = isEven ? 'ECEEF6' : C.white
    const wr = ws.getRow(row)
    wr.height = 22

    // Zárubeň info
    const zarInfo = r.z?.open
      ? `${r.z.typ || ''} ${r.z.povrch || ''}`
      : (r.zarubne || '—')

    // Kování
    const kovanInfo = r.kovani
      ? `${r.kovani}`.substring(0, 20)
      : (r.surface ? r.surface.substring(0, 20) : '—')

    // Cena celkem pro řádek
    const cenaKs = parseFloat(r.price) || 0
    const qty    = parseInt(r.qty) || 1
    const disc   = parseFloat(r.disc) || 0
    const celkem = cenaKs * qty * (1 - disc / 100)
    totalCelkem += celkem

    const cells = [
      { col: 'A', val: r.num || (idx + 1), align: 'center' },
      { col: 'B', val: r.nazev || `${r.series || ''} ${r.submodel || ''}`.trim(), align: 'left' },
      { col: 'C', val: r.submodel || '', align: 'left' },
      { col: 'D', val: r.dekor || r.surface || '', align: 'center' },
      { col: 'E', val: r.vypln || '', align: 'center' },
      { col: 'F', val: r.sirka || '', align: 'center' },
      { col: 'G', val: r.vyska || '', align: 'center' },
      { col: 'H', val: r.strana || '', align: 'center' },
      { col: 'I', val: zarInfo, align: 'left' },
      { col: 'J', val: kovanInfo, align: 'left' },
      { col: 'K', val: r.sirkObl || '', align: 'center' },
      { col: 'L', val: qty, align: 'center' },
      { col: 'M', val: cenaKs > 0 ? cenaKs : '', align: 'right', format: '#,##0.00 Kč' },
      { col: 'N', val: celkem > 0 ? celkem : '', align: 'right', format: '#,##0.00 Kč', bold: true },
      { col: 'O', val: r.poznamka || '', align: 'left' },
    ]

    cells.forEach(c => {
      const cell = ws.getCell(`${c.col}${row}`)
      fillCell(cell, c.val, { bg, align: c.align, border: true, bold: c.bold, format: c.format, size: 9 })
    })
    row++
  })

  // Prázdné řádky pro doplnění (min 15 celkem)
  const minRows = 15
  for (let i = dataRows.length; i < minRows; i++) {
    const isEven = i % 2 === 1
    const bg = isEven ? 'ECEEF6' : C.white
    const wr = ws.getRow(row)
    wr.height = 22
    ;['A','B','C','D','E','F','G','H','I','J','K','L','M','N','O'].forEach(col => {
      const cell = ws.getCell(`${col}${row}`)
      fillCell(cell, '', { bg, border: true, size: 9 })
    })
    row++
  }

  // ── SOUČTOVÉ ŘÁDKY ────────────────────────────────────────────
  row++
  ws.getRow(row).height = 20

  const vat = parseFloat(offerData.vat) || 12
  const disc = parseFloat(offerData.globalDisc) || 0
  const subtotal = totalCelkem
  const discAmt = subtotal * disc / 100
  const subtotalAfterDisc = subtotal - discAmt
  const vatAmt = subtotalAfterDisc * vat / 100
  const total = subtotalAfterDisc + vatAmt + (parseFloat(offerData.doprava) || 0)

  const sumRows = [
    { label: 'Mezisoučet bez DPH:', val: subtotal },
    disc > 0 ? { label: `Sleva ${disc}%:`, val: -discAmt, color: C.red } : null,
    offerData.doprava > 0 ? { label: 'Doprava (tam + zpět):', val: parseFloat(offerData.doprava) } : null,
    { label: `DPH ${vat}%:`, val: vatAmt },
    { label: 'CELKEM K ÚHRADĚ:', val: total, bold: true, bg: C.gold, color: C.white, size: 11 },
  ].filter(Boolean)

  sumRows.forEach(sr => {
    ws.getRow(row).height = sr.bold ? 26 : 18
    mergeFill(ws, `A${row}:K${row}`, '', { bg: sr.bg || C.gray })
    mergeFill(ws, `L${row}:M${row}`, sr.label, {
      bold: sr.bold, size: sr.size || 9, align: 'right',
      bg: sr.bg || C.gray, color: sr.color || C.text
    })
    const cell = ws.getCell(`N${row}`)
    fillCell(cell, sr.val, {
      bold: sr.bold, size: sr.size || 10, align: 'right',
      bg: sr.bg || C.gray, color: sr.color || C.text,
      format: '#,##0.00 Kč', border: true
    })
    ws.getCell(`O${row}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + (sr.bg || C.gray) } }
    row++
  })

  // ── PATIČKA ───────────────────────────────────────────────────
  row += 2
  ws.getRow(row).height = 14
  mergeFill(ws, `A${row}:O${row}`,
    `Vygenerováno: FLODO Kalkulátor  |  ${new Date().toLocaleDateString('cs-CZ')}  |  ${firm.name || ''}  |  ${firm.tel || ''}  |  ${firm.email || ''}`,
    { size: 8, color: '888888', align: 'center' }
  )

  // ── FREEZE a FILTER ──────────────────────────────────────────
  ws.views = [{ state: 'frozen', xSplit: 0, ySplit: firstDataRow - 1 }]
  ws.autoFilter = { from: `A${firstDataRow - 1}`, to: `O${firstDataRow - 1}` }

  // ── LIST 2: Detailní kování ───────────────────────────────────
  const ws2 = wb.addWorksheet('Kování detail')
  ws2.columns = [
    { key: 'a', width: 5  },
    { key: 'b', width: 25 },
    { key: 'c', width: 25 },
    { key: 'd', width: 15 },
    { key: 'e', width: 10 },
    { key: 'f', width: 12 },
    { key: 'g', width: 12 },
    { key: 'h', width: 16 },
  ]

  let r2 = 1
  ws2.getRow(r2).height = 28
  mergeFill(ws2, `A${r2}:H${r2}`, 'Detailní přehled kování', {
    bold: true, size: 13, color: C.white, bg: C.navy, align: 'left'
  })
  r2++

  ws2.getRow(r2).height = 22
  ;[
    ['A', '#'], ['B', 'Pozice'], ['C', 'Kování'], ['D', 'Povrch kování'],
    ['E', 'Typ zámku'], ['F', 'Počet ks'], ['G', 'Cena kování'], ['H', 'Poznámka']
  ].forEach(([col, label]) => {
    const cell = ws2.getCell(`${col}${r2}`)
    fillCell(cell, label, { bold: true, size: 9, color: C.white, bg: C.navyLight, border: true, align: 'center' })
  })
  r2++

  dataRows.forEach((r, i) => {
    const bg = i % 2 === 1 ? 'ECEEF6' : C.white
    ws2.getRow(r2).height = 20
    const vals = [
      { col: 'A', val: r.num || i + 1, align: 'center' },
      { col: 'B', val: r.nazev || '', align: 'left' },
      { col: 'C', val: r.kovaniNazev || r.kovani || '', align: 'left' },
      { col: 'D', val: r.kovaniPovrch || r.surface || '', align: 'center' },
      { col: 'E', val: r.zamek || '', align: 'center' },
      { col: 'F', val: r.qty || 1, align: 'center' },
      { col: 'G', val: r.kovaniCena || '', align: 'right', format: '#,##0.00 Kč' },
      { col: 'H', val: r.poznamka || '', align: 'left' },
    ]
    vals.forEach(v => {
      const cell = ws2.getCell(`${v.col}${r2}`)
      fillCell(cell, v.val, { bg, align: v.align, border: true, size: 9, format: v.format })
    })
    r2++
  })

  // ── Ulož soubor ───────────────────────────────────────────────
  const tmpDir = app.getPath('temp')
  const customer = (offerData.customer || 'zakaznik').replace(/[/\\:*?"<>|]/g, '_')
  const filename = `CAG formulář - ${customer}.xlsx`
  const filePath = path.join(tmpDir, filename)

  await wb.xlsx.writeFile(filePath)

  // Otevři soubor v Excelu/LibreOffice
  shell.openPath(filePath)

  return { success: true, path: filePath, filename }
}

module.exports = { generateCAGExcel }
