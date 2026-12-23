import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SWIFTPOS_MEMBER_MAPPING,
  groupAreaLabels,
  normaliseAreas,
  normaliseGroupInput,
  normaliseGroupSlug,
  normaliseSwiftPosMapping,
} from './customer-groups'

describe('customer-groups', () => {
  it('builds a stable slug', () => {
    expect(normaliseGroupSlug('Yacht Club & Trust')).toBe('yacht-club-and-trust')
    expect(normaliseGroupSlug('  RAYC Members  ')).toBe('rayc-members')
  })

  it('normalises a group and falls back to the default areas', () => {
    const result = normaliseGroupInput({ name: 'rayc members' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.name).toBe('RAYC MEMBERS')
    expect(result.value.slug).toBe('rayc-members')
    expect(result.value.areas).toEqual(['CUSTOMERS', 'BOOKINGS', 'ORDERS'])
    expect(result.value.mapping).toEqual(DEFAULT_SWIFTPOS_MEMBER_MAPPING)
  })

  it('always gives a gift card group its areas', () => {
    const result = normaliseGroupInput({ name: 'Gift Cards', kind: 'GIFT_CARD', areas: ['BOOKINGS'] })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.areas).toEqual(expect.arrayContaining(['CUSTOMERS', 'GIFT_CARDS']))
  })

  it('adds the parking area when a parking type is linked', () => {
    const result = normaliseGroupInput({ name: 'Yacht Club', parkingTypeId: 'parking-1' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.parkingTypeId).toBe('parking-1')
    expect(result.value.areas).toContain('PARKING')
  })

  it('rejects a blank name', () => {
    expect(normaliseGroupInput({ name: '   ' })).toEqual({ ok: false, error: 'NAME IS REQUIRED' })
  })

  it('filters unknown areas and keeps a known default', () => {
    expect(normaliseAreas(['bookings', 'NOPE', 'PARKING'])).toEqual(['BOOKINGS', 'PARKING'])
    expect(normaliseAreas(undefined)).toEqual(['CUSTOMERS', 'BOOKINGS', 'ORDERS'])
  })

  it('validates the SwiftPOS mapping values', () => {
    const mapping = normaliseSwiftPosMapping({
      swiftPosTypeActive: 4,
      swiftPosStatusActive: 1,
      swiftPosTypeRemoved: 9,
      swiftPosStatusRemoved: 0,
      exportEncoding: 'utf8',
    })
    expect(mapping.typeActive).toBe(4)
    expect(mapping.exportEncoding).toBe('UTF8')
    expect(mapping.groupCode).toBeNull()
  })

  it('parses the SwiftPOS group code scope (blank/null, 0, valid and invalid values)', () => {
    expect(normaliseSwiftPosMapping({ swiftPosGroupCode: 0 }).groupCode).toBe(0)
    expect(normaliseSwiftPosMapping({ swiftPosGroupCode: ' 0 ' }).groupCode).toBe(0)
    expect(normaliseSwiftPosMapping({ swiftPosGroupCode: 2 }).groupCode).toBe(2)
    expect(normaliseSwiftPosMapping({ swiftPosGroupCode: '12' }).groupCode).toBe(12)
    expect(normaliseSwiftPosMapping({ swiftPosGroupCode: '' }).groupCode).toBeNull()
    expect(normaliseSwiftPosMapping({ swiftPosGroupCode: '   ' }).groupCode).toBeNull()
    expect(normaliseSwiftPosMapping({ swiftPosGroupCode: null }).groupCode).toBeNull()
    for (const invalid of ['abc', '-1', 1.5, -2, Number.NaN, 3_000_000_000, true, {}]) {
      expect(normaliseSwiftPosMapping({ swiftPosGroupCode: invalid }).groupCode).toBeNull()
    }
  })

  it('preserves an existing mapping when the SwiftPOS fields are omitted on update', () => {
    const existing = {
      typeActive: 4,
      statusActive: 2,
      typeRemoved: 10,
      statusRemoved: 5,
      exportEncoding: 'UTF8',
      groupCode: 0,
    }
    expect(normaliseSwiftPosMapping({ name: 'GIFT CARDS' }, existing)).toEqual(existing)
    // Exported encoding omitted also keeps the existing value.
    expect(normaliseSwiftPosMapping({ swiftPosGroupCode: 3 }, existing)).toEqual({
      ...existing,
      groupCode: 3,
    })
    const group = normaliseGroupInput({ name: 'Gift Cards', kind: 'GIFT_CARD' }, existing)
    expect(group.ok).toBe(true)
    if (!group.ok) return
    expect(group.value.mapping).toEqual(existing)
  })

  it('renders the area labels', () => {
    expect(groupAreaLabels(['CUSTOMERS', 'PARKING'])).toBe('CUSTOMERS · PARKING')
    expect(groupAreaLabels([])).toBe('NO AREAS')
  })
})
