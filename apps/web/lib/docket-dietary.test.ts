import { describe, it, expect } from 'vitest'
import {
  buildDocketDietaryMap,
  docketLineAllergens,
  normaliseDocketCode,
} from '@/lib/docket-dietary'

describe('docket dietary mapping (#396)', () => {
  it('normalises codes by trimming and uppercasing', () => {
    expect(normaliseDocketCode('  flat white ')).toBe('FLAT WHITE')
    expect(normaliseDocketCode(null)).toBe('')
    expect(normaliseDocketCode(undefined)).toBe('')
  })

  it('maps exact/case-insensitive codes from dietaryInfo and recipe allergens', () => {
    const map = buildDocketDietaryMap([
      { swiftPosId: 'STEAK', dietaryInfo: 'milk, gluten' },
      {
        swiftPosId: ' cake ',
        dietaryInfo: null,
        recipe: {
          lineItems: [
            { inventoryItem: { id: 'i1', name: 'FLOUR', allergyInfo: 'GLUTEN, WHEAT' } },
            { inventoryItem: { id: 'i2', name: 'BUTTER', allergyInfo: 'MILK' } },
          ],
        },
      },
    ])

    expect(map).toEqual({
      STEAK: ['GLUTEN', 'MILK'],
      CAKE: ['GLUTEN', 'MILK', 'WHEAT'],
    })
    expect(docketLineAllergens(map, 'steak')).toEqual(['GLUTEN', 'MILK'])
    expect(docketLineAllergens(map, '  CAKE  ')).toEqual(['GLUTEN', 'MILK', 'WHEAT'])
  })

  it('unions duplicate swiftPosId rows instead of picking one silently', () => {
    const map = buildDocketDietaryMap([
      { swiftPosId: 'BURGER', dietaryInfo: 'GLUTEN' },
      { swiftPosId: ' burger ', dietaryInfo: 'SESAME' },
      {
        swiftPosId: 'Burger',
        recipe: {
          lineItems: [
            { inventoryItem: { id: 'i1', name: 'MILK', allergyInfo: 'MILK' } },
          ],
        },
      },
    ])
    expect(map).toEqual({ BURGER: ['GLUTEN', 'MILK', 'SESAME'] })
  })

  it('keeps unknown/unlinked codes neutral and skips blank or allergen-free rows', () => {
    const map = buildDocketDietaryMap([
      { swiftPosId: '  ', dietaryInfo: 'MILK' },
      { swiftPosId: 'PLAIN WATER', dietaryInfo: null },
      { swiftPosId: 'TOAST', dietaryInfo: 'WHEAT' },
    ])
    expect(map).toEqual({ TOAST: ['WHEAT'] })
    expect(docketLineAllergens(map, 'PLAIN WATER')).toBeNull()
    expect(docketLineAllergens(map, 'UNKNOWN')).toBeNull()
    expect(docketLineAllergens(map, '')).toBeNull()
    expect(docketLineAllergens(null, 'TOAST')).toBeNull()
  })
})
