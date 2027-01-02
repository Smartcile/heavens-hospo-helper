import { describe, expect, it } from 'vitest'
import { ALLERGENS, parseAllergens } from './allergens'
import {
  ALLERGY_INFO_MAX_LENGTH,
  mapOpenFoodFactsAllergens,
  normaliseAllergenTag,
} from './allergen-mapping'

describe('normaliseAllergenTag', () => {
  it('strips language prefixes, separators and surrounding whitespace', () => {
    expect(normaliseAllergenTag('en:sulphur-dioxide-and-sulphites')).toBe(
      'SULPHUR DIOXIDE AND SULPHITES',
    )
    expect(normaliseAllergenTag('  fr:  lait ')).toBe('LAIT')
    expect(normaliseAllergenTag('en_soybeans')).toBe('EN SOYBEANS')
    expect(normaliseAllergenTag(42)).toBe('')
    expect(normaliseAllergenTag(null)).toBe('')
  })
})

describe('mapOpenFoodFactsAllergens (#717)', () => {
  it('maps EU tags to canonical HOSPO allergens', () => {
    const mapped = mapOpenFoodFactsAllergens([
      'EGGS',
      'SOYBEANS',
      'CRUSTACEANS',
      'MOLLUSCS',
      'CEREALS CONTAINING GLUTEN',
      'SULPHUR DIOXIDE AND SULPHITES',
      'MILK',
      'PEANUTS',
      'SESAME SEEDS',
      'LUPIN',
      'FISH',
    ])
    expect(mapped.canonical).toEqual([
      'EGG',
      'SOY',
      'CRUSTACEAN',
      'MOLLUSC',
      'GLUTEN',
      'SULPHITES',
      'MILK',
      'PEANUT',
      'SESAME',
      'LUPIN',
      'FISH',
    ])
    expect(mapped.unmapped).toEqual([])
    expect(mapped.allergyInfo).toBe(
      'EGG, SOY, CRUSTACEAN, MOLLUSC, GLUTEN, SULPHITES, MILK, PEANUT, SESAME, LUPIN, FISH',
    )
    for (const allergen of mapped.canonical) {
      expect(ALLERGENS).toContain(allergen)
    }
    expect(parseAllergens(mapped.allergyInfo)).toEqual(mapped.canonical)
  })

  it('accepts raw OFF tag syntax and maps specific nut/grain tags', () => {
    const mapped = mapOpenFoodFactsAllergens([
      'en:eggs',
      'en:milk',
      'en:soybeans',
      'en:almonds',
      'en:hazelnuts',
      'en:oats',
      'en:wheat',
      'en:brazil-nuts',
      'en:pine-nuts',
      'en:macadamia-nuts',
    ])
    expect(mapped.canonical).toEqual([
      'EGG',
      'MILK',
      'SOY',
      'ALMOND',
      'HAZELNUT',
      'OATS',
      'WHEAT',
      'BRAZIL NUT',
      'PINE NUT',
      'MACADAMIA',
    ])
    expect(mapped.unmapped).toEqual([])
  })

  it('keeps unmapped tags as free text instead of dropping them', () => {
    const mapped = mapOpenFoodFactsAllergens([
      'en:milk',
      'en:celery',
      'en:mustard',
      'en:tree-nuts',
      'en:nuts',
      'en:milk',
    ])
    expect(mapped.canonical).toEqual(['MILK'])
    expect(mapped.unmapped).toEqual(['CELERY', 'MUSTARD', 'TREE NUTS', 'NUTS'])
    expect(mapped.allergyInfo).toBe('MILK, CELERY, MUSTARD, TREE NUTS, NUTS')
    // Canonical entries remain visible to recipe logic; free text is inert.
    expect(parseAllergens(mapped.allergyInfo)).toEqual(['MILK'])
  })

  it('deduplicates tags and ignores blanks/non-strings', () => {
    const mapped = mapOpenFoodFactsAllergens([
      'MILK',
      'en:milk',
      'MILKS',
      'CELERY',
      'celery',
      '',
      '   ',
      null,
      12,
      undefined,
    ])
    expect(mapped.canonical).toEqual(['MILK'])
    expect(mapped.unmapped).toEqual(['CELERY'])
    expect(mapped.allergyInfo).toBe('MILK, CELERY')
  })

  it('handles empty and non-array input', () => {
    for (const input of [[], null, undefined]) {
      expect(mapOpenFoodFactsAllergens(input)).toEqual({
        canonical: [],
        unmapped: [],
        allergyInfo: '',
      })
    }
  })

  it('caps allergyInfo at 200 characters without cutting a token', () => {
    const tags = Array.from({ length: 30 }, (_, index) => `unmapped allergen ${String(index).padStart(2, '0')}`)
    const mapped = mapOpenFoodFactsAllergens(tags)
    expect(mapped.unmapped).toHaveLength(30)
    expect(mapped.allergyInfo.length).toBeLessThanOrEqual(ALLERGY_INFO_MAX_LENGTH)
    expect(mapped.allergyInfo).toBe(mapped.allergyInfo.trim())
    const tokens = mapped.allergyInfo.split(', ')
    expect(tokens.length).toBeGreaterThan(1)
    for (const token of tokens) {
      expect(token).toMatch(/^UNMAPPED ALLERGEN \d{2}$/)
    }
  })

  it('truncates a single overlong unmapped tag to the 200-character cap', () => {
    const mapped = mapOpenFoodFactsAllergens(['x'.repeat(400)])
    expect(mapped.allergyInfo.length).toBe(ALLERGY_INFO_MAX_LENGTH)
    expect(mapped.allergyInfo).toBe('X'.repeat(ALLERGY_INFO_MAX_LENGTH))
  })
})
