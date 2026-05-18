'use strict'
const { describe, it } = require('node:test')
const assert = require('node:assert/strict')

// Importujeme pouze čisté funkce — bez Electronu
const { tloustkaZ, povrchMap } = require('../src/ipc/cag')

// ── tloustkaZ — převod cm na mm string ───────────────────────────

describe('tloustkaZ()', () => {
  it('převede celé cm na mm', () => {
    assert.equal(tloustkaZ('15'), '150 mm')
  })
  it('převede desetinné cm na mm zaokrouhlené na desítky', () => {
    assert.equal(tloustkaZ('7.5'), '80 mm')
    assert.equal(tloustkaZ('6.1'), '60 mm')
  })
  it('vrátí prázdný string pro prázdnou hodnotu', () => {
    assert.equal(tloustkaZ(''), '')
    assert.equal(tloustkaZ(null), '')
    assert.equal(tloustkaZ(undefined), '')
  })
  it('vrátí prázdný string pro nečíselnou hodnotu', () => {
    assert.equal(tloustkaZ('abc'), '')
  })
  it('správně zpracuje minimální hodnotu (6 cm = 60 mm)', () => {
    assert.equal(tloustkaZ('6'), '60 mm')
  })
  it('správně zpracuje maximální hodnotu (54 cm = 540 mm)', () => {
    assert.equal(tloustkaZ('54'), '540 mm')
  })
  it('zapíše přesnou hodnotu i mimo rozsah dropdownu', () => {
    assert.equal(tloustkaZ('60'), '600 mm')
  })
})

// ── povrchMap — mapování povrchu na CAG hodnoty ──────────────────

describe('povrchMap()', () => {
  it('převede laminát na CPL', () => {
    assert.equal(povrchMap('laminát', ''), 'CPL')
  })
  it('převede laminát plus na CPL plus', () => {
    assert.equal(povrchMap('laminát plus', 'Bílá'), 'CPL plus Bílá')
  })
  it('převede laminát real na CPL real', () => {
    assert.equal(povrchMap('laminát real', 'Dub'), 'CPL real Dub')
  })
  it('nezmění jiné povrchy', () => {
    assert.equal(povrchMap('dřevěná dýha', 'Ořech'), 'dřevěná dýha Ořech')
  })
  it('vrátí prázdný string pro undefined', () => {
    assert.equal(povrchMap(undefined, ''), '')
    assert.equal(povrchMap(null, ''), '')
  })
  it('správně pracuje bez dekoru', () => {
    assert.equal(povrchMap('laminát', null), 'CPL')
  })
})
