import { describe, expect, it } from 'vitest'
import {
  areaOptionLabel,
  componentNamesLabel,
  componentPickerRooms,
  isCombination,
  isCompleteCombination,
  isIncompleteCombination,
  normaliseComponentAreaIds,
  occupancyFamily,
  validateCombinationComponents,
} from './area-combinations'

const rooms = {
  plain: { id: 'main', name: 'MAIN DINING', isActive: true, components: [] },
  bar: { id: 'bar', name: 'BAR', isActive: true, components: [] },
  deck: { id: 'deck', name: 'DECK', isActive: true, components: [] },
  inactive: { id: 'old', name: 'OLD ROOM', isActive: false, components: [] },
  combined: { id: 'restaurant', name: 'RESTAURANT', isActive: true, components: [{ id: 'bar' }, { id: 'deck' }] },
}

describe('normaliseComponentAreaIds', () => {
  it('trims, drops blanks and non-strings, and de-dupes in order', () => {
    expect(
      normaliseComponentAreaIds([' b ', '', 42, 'a', 'b', null, '  ', 'c']),
    ).toEqual(['b', 'a', 'c'])
  })

  it('returns an empty list for anything that is not an array', () => {
    expect(normaliseComponentAreaIds(undefined)).toEqual([])
    expect(normaliseComponentAreaIds('a')).toEqual([])
    expect(normaliseComponentAreaIds([])).toEqual([])
  })
})

describe('validateCombinationComponents', () => {
  it('accepts an empty set (clear) and a valid pair', () => {
    expect(validateCombinationComponents({ componentIds: [], rooms: [] })).toBeNull()
    expect(
      validateCombinationComponents({ componentIds: ['main', 'bar'], rooms: [rooms.plain, rooms.bar] }),
    ).toBeNull()
  })

  it('rejects a room combined with itself', () => {
    expect(
      validateCombinationComponents({
        selfId: 'main',
        componentIds: ['main', 'bar'],
        rooms: [rooms.plain, rooms.bar],
      }),
    ).toBe('A ROOM CANNOT BE COMBINED WITH ITSELF')
  })

  it('needs at least two rooms', () => {
    expect(
      validateCombinationComponents({ componentIds: ['main'], rooms: [rooms.plain] }),
    ).toBe('A COMBINATION NEEDS AT LEAST TWO ROOMS')
  })

  it('rejects an unknown or other-venue id', () => {
    expect(
      validateCombinationComponents({ componentIds: ['main', 'missing'], rooms: [rooms.plain] }),
    ).toBe('ROOM NOT FOUND IN THIS VENUE')
  })

  it('rejects an inactive room', () => {
    expect(
      validateCombinationComponents({
        componentIds: ['main', 'old'],
        rooms: [rooms.plain, rooms.inactive],
      }),
    ).toBe('ROOM INACTIVE — ACTIVATE IT FIRST')
  })

  it('rejects a room that is already a combination (one level only)', () => {
    expect(
      validateCombinationComponents({
        componentIds: ['main', 'restaurant'],
        rooms: [rooms.plain, rooms.combined],
      }),
    ).toBe('ROOM IS ALREADY A COMBINATION — ONE LEVEL ONLY')
  })

  it('rejects making a component room into a combination', () => {
    expect(
      validateCombinationComponents({
        selfId: 'main',
        componentIds: ['bar', 'deck'],
        rooms: [rooms.bar, rooms.deck],
        selfUsedIn: [{ id: 'restaurant', name: 'RESTAURANT' }],
      }),
    ).toBe('THIS ROOM IS PART OF RESTAURANT — A COMBINATION CANNOT BE A COMPONENT')
  })

  it('keeps an existing live link whose room is no longer visible to the venue', () => {
    expect(
      validateCombinationComponents({
        selfId: 'restaurant',
        componentIds: ['bar', 'gone'],
        rooms: [rooms.bar],
        existingComponentIds: ['gone'],
      }),
    ).toBeNull()
  })

  it('still rejects a new component that is not visible to the venue', () => {
    expect(
      validateCombinationComponents({
        selfId: 'restaurant',
        componentIds: ['bar', 'gone'],
        rooms: [rooms.bar],
        existingComponentIds: ['bar'],
      }),
    ).toBe('ROOM NOT FOUND IN THIS VENUE')
  })

  it('allows a component that already belongs to another combination', () => {
    const elsewhere = {
      id: 'bar',
      name: 'BAR',
      isActive: true,
      components: [],
      usedIn: [{ id: 'r1', name: 'RESTAURANT' }],
    }
    expect(
      validateCombinationComponents({
        componentIds: ['bar', 'main'],
        rooms: [elsewhere, rooms.plain],
      }),
    ).toBeNull()
    expect(componentPickerRooms([elsewhere, rooms.combined]).map((r) => r.id)).toEqual(['bar'])
  })
})

describe('combination state', () => {
  it('derives combined/incomplete from the live components', () => {
    expect(isCombination({ components: [] })).toBe(false)
    expect(isCombination({ components: [{ id: 'bar' }] })).toBe(true)
    expect(isCompleteCombination({ components: [{ id: 'bar' }] })).toBe(false)
    expect(isCompleteCombination({ components: [{ id: 'bar' }, { id: 'deck' }] })).toBe(true)
    expect(isIncompleteCombination({ components: [{ id: 'bar' }] })).toBe(true)
  })
})

describe('areaOptionLabel', () => {
  it('leaves a plain room alone', () => {
    expect(areaOptionLabel({ name: 'BAR' })).toBe('BAR')
    expect(areaOptionLabel({ name: 'BAR', components: [] })).toBe('BAR')
  })

  it('names up to three components', () => {
    expect(
      areaOptionLabel({
        name: 'RESTAURANT',
        components: [{ name: 'MAIN DINING' }, { name: 'BAR' }, { name: 'DECK' }],
      }),
    ).toBe('RESTAURANT (MAIN DINING + BAR + DECK)')
  })

  it('caps at three then +N', () => {
    expect(
      areaOptionLabel({
        name: 'RESTAURANT',
        components: [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }, { name: 'E' }],
      }),
    ).toBe('RESTAURANT (A + B + C +2)')
  })
})

describe('componentNamesLabel', () => {
  it('joins names and caps the tail', () => {
    expect(componentNamesLabel([{ name: 'A' }, { name: 'B' }])).toBe('A + B')
    expect(
      componentNamesLabel([{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }]),
    ).toBe('A + B + C +1')
    expect(componentNamesLabel(undefined)).toBe('')
  })
})

describe('componentPickerRooms', () => {
  const all = [rooms.plain, rooms.bar, rooms.deck, rooms.combined]
  it('excludes the edited room and rooms already combined', () => {
    expect(componentPickerRooms(all, 'main').map((r) => r.id)).toEqual(['bar', 'deck'])
    expect(componentPickerRooms(all).map((r) => r.id)).toEqual(['main', 'bar', 'deck'])
  })
})

describe('occupancyFamily', () => {
  const self = { id: 'restaurant', name: 'RESTAURANT' }

  it('returns just the room for a plain room', () => {
    expect(occupancyFamily(self, [], [])).toEqual([self])
  })

  it('adds the components of a combined room', () => {
    const family = occupancyFamily(
      self,
      [{ id: 'main', name: 'MAIN DINING' }, { id: 'bar', name: 'BAR' }],
      [],
    )
    expect(family.map((r) => r.id)).toEqual(['restaurant', 'main', 'bar'])
  })

  it('adds every combination a component belongs to and never siblings', () => {
    const bar = { id: 'bar', name: 'BAR' }
    const family = occupancyFamily(
      bar,
      [],
      [{ id: 'restaurant', name: 'RESTAURANT' }, { id: 'terrace', name: 'TERRACE' }],
    )
    expect(family.map((r) => r.id)).toEqual(['bar', 'restaurant', 'terrace'])
    expect(family.map((r) => r.id)).not.toContain('main')
  })

  it('dedupes and keeps self first', () => {
    const family = occupancyFamily(
      self,
      [{ id: 'bar', name: 'BAR' }, { id: 'bar', name: 'BAR' }],
      [{ id: 'restaurant', name: 'RESTAURANT' }],
    )
    expect(family.map((r) => r.id)).toEqual(['restaurant', 'bar'])
  })
})
