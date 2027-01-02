import { describe, expect, it } from 'vitest'
import {
  composeProductName,
  isLookupableBarcode,
  parseOpenFoodFactsResponse,
} from './open-food-facts'

describe('isLookupableBarcode (#704)', () => {
  it('accepts 8/12/13/14 digit numeric codes', () => {
    expect(isLookupableBarcode('12345678')).toBe(true)
    expect(isLookupableBarcode('012345678905')).toBe(true)
    expect(isLookupableBarcode('3017620422003')).toBe(true)
    expect(isLookupableBarcode('12345678901234')).toBe(true)
    expect(isLookupableBarcode(' 3017620422003 ')).toBe(true)
  })

  it('rejects non-GTIN lengths, letters, internal codes and non-strings', () => {
    for (const bad of [
      '',
      '1234567',
      '123456789',
      '123456789012345',
      'BARCODE-01',
      'https://example.com/x',
      'G789',
      12345678,
      null,
      undefined,
    ]) {
      expect(isLookupableBarcode(bad), String(bad)).toBe(false)
    }
  })
})

describe('parseOpenFoodFactsResponse (#704)', () => {
  it('maps a full product into a reviewable draft', () => {
    const parsed = parseOpenFoodFactsResponse({
      status: 1,
      product: {
        product_name: 'Nutella',
        brands: 'Ferrero,  Ferrero  SpA,',
        quantity: '400 g',
        image_front_url: 'https://images.openfoodfacts.org/front.jpg',
        image_url: 'https://images.openfoodfacts.org/back.jpg',
        ingredients_text: '<span>SUGAR &amp; palm oil</span> &#39;stuff&#39;',
        allergens_tags: ['en:milk', 'en:tree-nuts', 'en:milk'],
        categories: 'Spreads, Sweet spreads, spreads',
      },
    })
    expect(parsed).toEqual({
      status: 'found',
      draft: {
        name: 'Nutella',
        brand: 'Ferrero, Ferrero SpA',
        quantity: '400 g',
        imageUrl: 'https://images.openfoodfacts.org/front.jpg',
        ingredients: "SUGAR & palm oil 'stuff'",
        allergens: ['MILK', 'TREE NUTS'],
        categories: ['Spreads', 'Sweet spreads'],
      },
    })
  })

  it('falls back to generic/abbreviated names, product_quantity and image_url', () => {
    expect(
      parseOpenFoodFactsResponse({
        status: 1,
        product: {
          product_name: '',
          generic_name: '  Sparkling   water ',
          quantity: '',
          product_quantity: 330,
          product_quantity_unit: 'ml',
          image_url: 'http://images.openfoodfacts.org/bottle.jpg',
          allergens: 'milk, soya; gluten',
          categories: 42,
        },
      }),
    ).toEqual({
      status: 'found',
      draft: {
        name: 'Sparkling water',
        brand: null,
        quantity: '330 ml',
        imageUrl: 'http://images.openfoodfacts.org/bottle.jpg',
        ingredients: null,
        allergens: ['MILK', 'SOYA', 'GLUTEN'],
        categories: [],
      },
    })

    const abbreviated = parseOpenFoodFactsResponse({
      status: 1,
      product: { abbreviated_product_name: 'COLA 330ML' },
    })
    expect(abbreviated.status).toBe('found')
    if (abbreviated.status === 'found') expect(abbreviated.draft.name).toBe('COLA 330ML')
  })

  it('tolerates status 0, a missing or malformed product and non-string fields', () => {
    expect(parseOpenFoodFactsResponse({ status: 0, status_verbose: 'product not found' })).toEqual({
      status: 'no_match',
    })
    expect(parseOpenFoodFactsResponse({ status: '0' })).toEqual({ status: 'no_match' })
    expect(parseOpenFoodFactsResponse({ status: 1 })).toEqual({ status: 'no_match' })
    expect(parseOpenFoodFactsResponse({ status: 1, product: 'nope' })).toEqual({
      status: 'no_match',
    })
    expect(parseOpenFoodFactsResponse({ status: 1, product: { product_name: '   ' } })).toEqual({
      status: 'no_match',
    })
    expect(parseOpenFoodFactsResponse(null)).toEqual({ status: 'no_match' })
    expect(parseOpenFoodFactsResponse('not json')).toEqual({ status: 'no_match' })
    expect(parseOpenFoodFactsResponse([])).toEqual({ status: 'no_match' })

    const messy = parseOpenFoodFactsResponse({
      status: 1,
      product: {
        product_name: '  MESSY  ',
        brands: 123,
        quantity: 99,
        product_quantity: 'not-a-number',
        image_front_url: 'javascript:alert(1)',
        ingredients_text: { text: 'not a string' },
        allergens_tags: ['en:milk', 12, null],
        categories: ['not', 'a', 'string'],
      },
    })
    expect(messy).toEqual({
      status: 'found',
      draft: {
        name: 'MESSY',
        brand: null,
        quantity: null,
        imageUrl: null,
        ingredients: null,
        allergens: ['MILK'],
        categories: [],
      },
    })
  })
})

describe('composeProductName (#704)', () => {
  it('folds the brand in front of the name', () => {
    expect(composeProductName('nutella', 'ferrero')).toBe('FERRERO NUTELLA')
    expect(composeProductName('  cola   zero ', ' coca-cola ')).toBe('COCA-COLA COLA ZERO')
  })

  it('does not duplicate an existing brand or invent one', () => {
    expect(composeProductName('Ferrero Nutella', 'FERRERO')).toBe('FERRERO NUTELLA')
    expect(composeProductName('nutella', '   ')).toBe('NUTELLA')
    expect(composeProductName('', 'FERRERO')).toBe('FERRERO')
    expect(composeProductName('   ', '   ')).toBe('')
  })
})
