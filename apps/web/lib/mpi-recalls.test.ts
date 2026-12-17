import { describe, expect, it } from 'vitest'
import {
  MPI_RECALLS_CHALLENGE_HTML,
  MPI_RECALLS_EMPTY_HTML,
  MPI_RECALLS_LIST_HTML,
} from './__fixtures__/mpi-pages'
import {
  MPI_RECALLS_LAYOUT_WARNING,
  MPI_RECALLS_URL,
  classifyRecallPage,
  matchRecalls,
  parseRecallEntries,
  recallMatchConfidenceLabel,
  recallMatchKindLabel,
  recallMatchReasonLabel,
  recallNameMatch,
  recallNameMatches,
  recallTokens,
} from './mpi-recalls'

const PAGE_HTML = `
<nav><a href="https://www.mpi.govt.nz/food-safety-home/food-recalls-and-complaints/">Food recalls and complaints</a>
<a href="https://www.mpi.govt.nz/food-safety-home/food-recalls-and-complaints/recalled-food-products">Recalled food products</a>
<a href="https://www.mpi.govt.nz/food-safety-home/food-recalls-and-complaints/recalled-food-products?page=2">Next</a></nav>
<h2>2026</h2>
<ul>
  <li><a href="/food-safety-home/food-recalls-and-complaints/recalled-food-products/tasti-sesame-snack">Tasti &amp; Co sesame snack recalled due to undeclared allergen</a></li>
  <li><a href="https://www.mpi.govt.nz/food-safety-home/food-recalls-and-complaints/recalled-food-products/chicken-breast">Chicken breast products recalled - Ministry for Primary Industries</a></li>
  <li><a href="https://www.mpi.govt.nz/food-safety-home/food-recalls-and-complaints/recalled-food-products/tasti-sesame-snack">Tasti &amp; Co sesame snack recalled due to undeclared allergen</a></li>
  <li><a href="/about/contact">Contact us</a></li>
</ul>
<h2>2025</h2>
<a href="https://www.mpi.govt.nz/food-safety-home/food-recalls-and-complaints/recalled-food-products/old-milk">Old milk recall</a>
<a href="https://www.mpi.govt.nz/food-safety-home/food-recalls-and-complaints/recalled-food-products/old-milk">Read more</a>
`

describe('parseRecallEntries', () => {
  it('parses recall anchors, carries the year heading and drops nav/generic links', () => {
    const entries = parseRecallEntries(PAGE_HTML)
    expect(entries).toHaveLength(3)
    expect(entries[0].title).toBe('Tasti & Co sesame snack recalled due to undeclared allergen')
    expect(entries[0].url).toContain('/recalled-food-products/tasti-sesame-snack')
    expect(entries[0].year).toBe('2026')
    expect(entries[1].title).toBe('Chicken breast products recalled')
    expect(entries[2]).toMatchObject({ title: 'Old milk recall', year: '2025' })
    expect(entries.some((e) => e.url === MPI_RECALLS_URL)).toBe(false)
  })

  it('parses the trimmed recalls list fixture and drops nav links', () => {
    const entries = parseRecallEntries(MPI_RECALLS_LIST_HTML)
    expect(entries).toHaveLength(3)
    expect(entries[0]).toMatchObject({
      title: 'Tasti & Co sesame snack recalled due to undeclared allergen',
      year: '2026',
    })
    expect(entries[1]).toMatchObject({ title: 'Chicken breast products recalled', year: '2026' })
    expect(entries[2]).toMatchObject({ title: 'Old milk recall', year: '2025' })
    expect(entries.some((entry) => /contact us/i.test(entry.title))).toBe(false)
    expect(entries.some((entry) => entry.url.includes('page=2'))).toBe(false)
  })

  it('handles empty html', () => {
    expect(parseRecallEntries('')).toEqual([])
  })
})

describe('classifyRecallPage', () => {
  it('classifies parsed recalls as OK', () => {
    const entries = parseRecallEntries(MPI_RECALLS_LIST_HTML)
    expect(classifyRecallPage(MPI_RECALLS_LIST_HTML, entries)).toBe('OK')
  })

  it('classifies a real page shell with no recalls as EMPTY', () => {
    const entries = parseRecallEntries(MPI_RECALLS_EMPTY_HTML)
    expect(entries).toEqual([])
    expect(classifyRecallPage(MPI_RECALLS_EMPTY_HTML, entries)).toBe('EMPTY')
  })

  it('classifies the Incapsula challenge page as UNEXPECTED', () => {
    const entries = parseRecallEntries(MPI_RECALLS_CHALLENGE_HTML)
    expect(entries).toEqual([])
    expect(classifyRecallPage(MPI_RECALLS_CHALLENGE_HTML, entries)).toBe('UNEXPECTED')
    expect(classifyRecallPage(MPI_RECALLS_CHALLENGE_HTML, [])).toBe('UNEXPECTED')
  })

  it('classifies empty bodies and unrecognised markup as UNEXPECTED', () => {
    expect(classifyRecallPage('', [])).toBe('UNEXPECTED')
    const changed = '<html><body><main><h1>Site maintenance</h1><p>Please check back later for updates.</p></main></body></html>'
    expect(classifyRecallPage(changed, [])).toBe('UNEXPECTED')
    expect(MPI_RECALLS_LAYOUT_WARNING).toContain('LAYOUT CHANGED')
  })
})

describe('recallNameMatches', () => {
  it('drops stopwords and short tokens', () => {
    expect(recallTokens('Fresh Foods Ltd')).toEqual([])
    expect(recallTokens('Tasti Products Limited')).toEqual(['tasti'])
    expect(recallTokens('Frozen Chicken Breasts')).toEqual(['chicken', 'breast'])
  })

  it('normalises diacritics, possessives, ampersands and hyphenated names', () => {
    expect(recallTokens('Tasti’s Café & Co')).toEqual(['tasti', 'cafe'])
    expect(recallTokens('Coca-Cola')).toEqual(['coca', 'cola'])
    expect(recallTokens('Kellogg’s')).toEqual(['kellogg'])
    expect(recallNameMatches('Nestlé', 'Nestle recalled chocolate')).toBe(true)
    expect(recallNameMatches("Kellogg's", 'Kelloggs cereals recalled')).toBe(true)
    expect(recallNameMatches('Tasti & Co', 'Tasti-Co snack recalled')).toBe(true)
  })

  it('matches suppliers and products conservatively', () => {
    expect(recallNameMatches('Tasti Products Limited', 'Tasti & Co sesame snack recalled')).toBe(true)
    expect(recallNameMatches('Bidfood', 'Bidfood frozen berries recalled')).toBe(true)
    expect(recallNameMatches('Milk', 'Milk brand recall')).toBe(true)
    expect(recallNameMatches('Frozen Chicken', 'Chicken breast products recalled')).toBe(true)
    expect(recallNameMatches('Chicken Breast', 'Chicken breast products recalled')).toBe(true)
    expect(recallNameMatches('House Sauce', 'Tasti sauce recalled')).toBe(false)
    expect(recallNameMatches('AB', 'AB recall')).toBe(false)
    expect(recallNameMatches('', 'anything recalled')).toBe(false)
  })

  it('flags brand matches versus generic product matches and keeps generic single words low-confidence', () => {
    expect(recallNameMatch('Tasti Products Limited', 'Tasti & Co sesame snack recalled')).toEqual({
      reason: 'BRAND',
      confidence: 'HIGH',
    })
    expect(recallNameMatch('Bidfood', 'Bidfood frozen berries recalled')).toEqual({
      reason: 'BRAND',
      confidence: 'HIGH',
    })
    expect(recallNameMatch('Milk', 'Milk brand recall')).toEqual({
      reason: 'PRODUCT',
      confidence: 'LOW',
    })
    expect(recallNameMatch('Chicken Breast', 'Chicken breast products recalled')).toEqual({
      reason: 'PRODUCT',
      confidence: 'HIGH',
    })
    expect(recallNameMatch('Frozen Chicken', 'Chicken breast products recalled')).toEqual({
      reason: 'PRODUCT',
      confidence: 'LOW',
    })
    expect(recallNameMatch('House Sauce', 'Tasti sauce recalled')).toBeNull()
  })

  it('matches brand variants through the compact normalised comparison', () => {
    expect(recallNameMatch('Tip Top', 'TipTop ice cream recalled')).toEqual({
      reason: 'BRAND',
      confidence: 'HIGH',
    })
    expect(recallNameMatch('Tasti', 'Tastico snack recalled')).toEqual({
      reason: 'BRAND',
      confidence: 'HIGH',
    })
  })

  it('labels match kind, reason and confidence', () => {
    expect(recallMatchKindLabel('SUPPLIER')).toBe('SUPPLIER')
    expect(recallMatchKindLabel('INVENTORY_ITEM')).toBe('INVENTORY ITEM')
    expect(recallMatchKindLabel('MENU_ITEM')).toBe('MENU ITEM')
    expect(recallMatchReasonLabel('BRAND')).toBe('BRAND MATCH')
    expect(recallMatchReasonLabel('PRODUCT')).toBe('PRODUCT MATCH')
    expect(recallMatchConfidenceLabel('LOW')).toBe('LOW CONFIDENCE')
    expect(recallMatchConfidenceLabel('HIGH')).toBe('HIGH CONFIDENCE')
  })
})

describe('matchRecalls', () => {
  it('returns matched entities for suppliers, inventory items and menu items with reason/confidence', () => {
    const recalls = parseRecallEntries(PAGE_HTML)
    const matches = matchRecalls({
      recalls,
      suppliers: [{ id: 's1', name: 'Tasti Products Limited' }, { id: 's2', name: 'Bidfood' }],
      inventoryItems: [{ id: 'i1', name: 'Chicken Breast 5KG' }],
      menuItems: [{ id: 'm1', name: 'HOUSE BURGER' }],
    })
    expect(matches).toContainEqual(expect.objectContaining({
      kind: 'SUPPLIER',
      id: 's1',
      name: 'Tasti Products Limited',
      reason: 'BRAND',
      confidence: 'HIGH',
      recallTitle: 'Tasti & Co sesame snack recalled due to undeclared allergen',
    }))
    expect(matches).toContainEqual(expect.objectContaining({
      kind: 'INVENTORY_ITEM',
      id: 'i1',
      reason: 'PRODUCT',
      confidence: 'HIGH',
    }))
    expect(matches.some((m) => m.kind === 'MENU_ITEM')).toBe(false)
    // Deduped per (recall, kind, entity)
    expect(matches.filter((m) => m.kind === 'SUPPLIER' && m.id === 's1')).toHaveLength(1)
    expect(recallMatchKindLabel('INVENTORY_ITEM')).toBe('INVENTORY ITEM')
  })
})
