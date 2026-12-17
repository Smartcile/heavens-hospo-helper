import { describe, it, expect } from 'vitest'
import {
  DOCKET_PLATE_COUNT_MAX,
  deriveDocketInstructionFields,
  mergeDocketAllergenChips,
  parseDocketInstruction,
} from '@/lib/docket-instructions'

describe('parseDocketInstruction (#464)', () => {
  it('classifies plate-count instructions in the conservative forms', () => {
    expect(parseDocketInstruction('2 PLATES')).toMatchObject({ kind: 'PLATE_COUNT', plateCount: 2 })
    expect(parseDocketInstruction('2')).toMatchObject({ kind: 'PLATE_COUNT', plateCount: 2 })
    expect(parseDocketInstruction('1 PLATE')).toMatchObject({ kind: 'PLATE_COUNT', plateCount: 1 })
    expect(parseDocketInstruction('PLATES 3')).toMatchObject({ kind: 'PLATE_COUNT', plateCount: 3 })
    expect(parseDocketInstruction('4X PLATES')).toMatchObject({ kind: 'PLATE_COUNT', plateCount: 4 })
    // Conservative: non-plate quantities, zero and over-cap stay generic.
    expect(parseDocketInstruction('2 BOTTLES')).toMatchObject({ kind: 'GENERIC', plateCount: null })
    expect(parseDocketInstruction('0 PLATES')).toMatchObject({ kind: 'GENERIC', plateCount: null })
    expect(parseDocketInstruction(`${DOCKET_PLATE_COUNT_MAX + 1} PLATES`).kind).toBe('GENERIC')
  })

  it('classifies hold phrases with LINE or TICKET scope', () => {
    expect(parseDocketInstruction('HOLD')).toMatchObject({ kind: 'HOLD', holdScope: 'LINE' })
    expect(parseDocketInstruction('ON HOLD')).toMatchObject({ kind: 'HOLD', holdScope: 'LINE' })
    expect(parseDocketInstruction('ITEM ON HOLD')).toMatchObject({ kind: 'HOLD', holdScope: 'LINE' })
    expect(parseDocketInstruction('WHOLE DOCKET ON HOLD')).toMatchObject({
      kind: 'HOLD',
      holdScope: 'TICKET',
    })
    expect(parseDocketInstruction('HOLD ALL')).toMatchObject({ kind: 'HOLD', holdScope: 'TICKET' })
    expect(parseDocketInstruction('DOCKET ON HOLD')).toMatchObject({
      kind: 'HOLD',
      holdScope: 'TICKET',
    })
    expect(parseDocketInstruction('NO SAUCE').kind).toBe('GENERIC')
    expect(parseDocketInstruction('HOLDING PATTERN').kind).toBe('GENERIC')
  })

  it('classifies allergen names from the shared lexicon — exact names only', () => {
    expect(parseDocketInstruction('gluten')).toMatchObject({
      kind: 'ALLERGEN',
      allergens: ['GLUTEN'],
    })
    expect(parseDocketInstruction('BRAZIL NUT')).toMatchObject({
      kind: 'ALLERGEN',
      allergens: ['BRAZIL NUT'],
    })
    expect(parseDocketInstruction('MILK / EGG')).toMatchObject({
      kind: 'ALLERGEN',
      allergens: ['EGG', 'MILK'],
    })
    expect(parseDocketInstruction('EGG, MILK').allergens).toEqual(['EGG', 'MILK'])
    expect(parseDocketInstruction('ALLERGEN: SOY')).toMatchObject({
      kind: 'ALLERGEN',
      allergens: ['SOY'],
    })
    expect(parseDocketInstruction('PEANUT ALLERGY')).toMatchObject({
      kind: 'ALLERGEN',
      allergens: ['PEANUT'],
    })
    // Never interpreted as an allergen warning:
    expect(parseDocketInstruction('GLUTEN FREE')).toMatchObject({
      kind: 'GENERIC',
      allergens: [],
    })
    expect(parseDocketInstruction('NUTS')).toMatchObject({ kind: 'GENERIC', allergens: [] })
    expect(parseDocketInstruction('GLUTEN / NOT AN ALLERGEN').kind).toBe('GENERIC')
  })

  it('always preserves raw text verbatim and falls back to GENERIC', () => {
    expect(parseDocketInstruction('  No ice please  ')).toEqual({
      text: 'No ice please',
      kind: 'GENERIC',
      plateCount: null,
      holdScope: null,
      allergens: [],
    })
    expect(parseDocketInstruction('').kind).toBe('GENERIC')
    expect(parseDocketInstruction(null).kind).toBe('GENERIC')
    expect(parseDocketInstruction(undefined)).toMatchObject({ text: '', kind: 'GENERIC' })
  })

  it('derives the DocketLine instruction fields without rewriting the text', () => {
    expect(deriveDocketInstructionFields('2 PLATES')).toEqual({
      instructionKind: 'PLATE_COUNT',
      plateCount: 2,
      instructionHoldScope: null,
      instructionAllergens: [],
    })
    expect(deriveDocketInstructionFields('WHOLE DOCKET ON HOLD')).toEqual({
      instructionKind: 'HOLD',
      plateCount: null,
      instructionHoldScope: 'TICKET',
      instructionAllergens: [],
    })
    expect(deriveDocketInstructionFields('GLUTEN')).toEqual({
      instructionKind: 'ALLERGEN',
      plateCount: null,
      instructionHoldScope: null,
      instructionAllergens: ['GLUTEN'],
    })
    expect(deriveDocketInstructionFields('NO SAUCE')).toEqual({
      instructionKind: 'GENERIC',
      plateCount: null,
      instructionHoldScope: null,
      instructionAllergens: [],
    })
  })
})

describe('mergeDocketAllergenChips (#464)', () => {
  it('unions local menu allergens with SwiftPOS instruction allergens, tagged by source', () => {
    expect(mergeDocketAllergenChips(['MILK'], ['GLUTEN', 'MILK'])).toEqual([
      { allergen: 'MILK', source: 'MENU' },
      { allergen: 'GLUTEN', source: 'POS_INSTRUCTION' },
    ])
  })

  it('orders instruction-only allergens canonically and dedupes duplicates', () => {
    expect(mergeDocketAllergenChips(null, ['WHEAT', 'EGG', 'WHEAT'])).toEqual([
      { allergen: 'EGG', source: 'POS_INSTRUCTION' },
      { allergen: 'WHEAT', source: 'POS_INSTRUCTION' },
    ])
    expect(mergeDocketAllergenChips(['GLUTEN', 'gluten'], null)).toEqual([
      { allergen: 'GLUTEN', source: 'MENU' },
    ])
    expect(mergeDocketAllergenChips([], [])).toEqual([])
  })
})
