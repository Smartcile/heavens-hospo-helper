import { describe, expect, it } from 'vitest'
import {
  MPI_RECALLS_URL,
  matchRecalls,
  parseRecallEntries,
  recallMatchKindLabel,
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

  it('handles empty html', () => {
    expect(parseRecallEntries('')).toEqual([])
  })
})

describe('recallNameMatches', () => {
  it('drops stopwords and short tokens', () => {
    expect(recallTokens('Fresh Foods Ltd')).toEqual([])
    expect(recallTokens('Tasti Products Limited')).toEqual(['tasti'])
    expect(recallTokens('Frozen Chicken Breasts')).toEqual(['chicken', 'breast'])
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
})

describe('matchRecalls', () => {
  it('returns matched entities for suppliers, inventory items and menu items', () => {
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
      recallTitle: 'Tasti & Co sesame snack recalled due to undeclared allergen',
    }))
    expect(matches).toContainEqual(expect.objectContaining({ kind: 'INVENTORY_ITEM', id: 'i1' }))
    expect(matches.some((m) => m.kind === 'MENU_ITEM')).toBe(false)
    // Deduped per (recall, kind, entity)
    expect(matches.filter((m) => m.kind === 'SUPPLIER' && m.id === 's1')).toHaveLength(1)
    expect(recallMatchKindLabel('INVENTORY_ITEM')).toBe('INVENTORY ITEM')
  })
})
