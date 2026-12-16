import { describe, expect, it } from 'vitest'
import {
  describeAccessRole,
  normaliseRoleDescription,
  normaliseRoleName,
  parseRoleByVenue,
  sanitiseRolePermissionKeys,
  validateAccessRoleInput,
} from './access-roles'

describe('normaliseRoleName', () => {
  it('trims, collapses whitespace and uppercases', () => {
    expect(normaliseRoleName('  calendar   +   parking ')).toBe('CALENDAR + PARKING')
    expect(normaliseRoleName(null)).toBe('')
    expect(normaliseRoleName(42)).toBe('')
  })

  it('caps the name length', () => {
    expect(normaliseRoleName('x'.repeat(200)).length).toBe(80)
  })
})

describe('normaliseRoleDescription', () => {
  it('collapses whitespace and blanks to null', () => {
    expect(normaliseRoleDescription('  front   desk  ')).toBe('front desk')
    expect(normaliseRoleDescription('   ')).toBeNull()
    expect(normaliseRoleDescription(undefined)).toBeNull()
  })
})

describe('sanitiseRolePermissionKeys', () => {
  it('drops unknown keys and adds the implied sub-area view', () => {
    const keys = sanitiseRolePermissionKeys([
      'calendar.calendar.view',
      'performance.parking.view',
      'performance.parking.nope',
      'not.a.real.key',
      42,
    ])
    expect(keys).toEqual(expect.arrayContaining(['calendar.calendar.view', 'performance.parking.view']))
    expect(keys).not.toContain('performance.parking.nope')
    expect(keys).not.toContain('not.a.real.key')
  })

  it('brings the view key when only a leaf function is supplied', () => {
    expect(sanitiseRolePermissionKeys(['performance.parking.export'])).toEqual(
      expect.arrayContaining(['performance.parking.export', 'performance.parking.view']),
    )
  })

  it('returns an empty list for malformed input', () => {
    expect(sanitiseRolePermissionKeys('calendar.calendar.view')).toEqual([])
    expect(sanitiseRolePermissionKeys(null)).toEqual([])
  })
})

describe('validateAccessRoleInput', () => {
  it('requires a name and normalises the rest', () => {
    const missing = validateAccessRoleInput({ permissionKeys: ['calendar.calendar.view'] })
    expect(missing.error).toBe('ROLE NAME IS REQUIRED')

    const ok = validateAccessRoleInput({
      name: '  calendar + parking ',
      description: '  desk only ',
      permissionKeys: ['calendar.calendar.view', 'unknown.key'],
    })
    expect(ok.error).toBeNull()
    expect(ok.value.name).toBe('CALENDAR + PARKING')
    expect(ok.value.description).toBe('desk only')
    expect(ok.value.permissionKeys).toEqual(['calendar.calendar.view'])
  })
})

describe('describeAccessRole', () => {
  it('summarises the area labels and key count', () => {
    expect(describeAccessRole([])).toBe('NO PERMISSIONS')
    expect(describeAccessRole(['calendar.calendar.view'])).toBe('1 PERMISSION: CALENDAR')
    expect(describeAccessRole(['calendar.calendar.edit', 'performance.parking.view'])).toBe(
      '2 PERMISSIONS: CALENDAR + PERFORMANCE',
    )
    expect(describeAccessRole(['not.real'])).toBe('NO PERMISSIONS')
  })
})

describe('parseRoleByVenue', () => {
  it('normalises a valid list and treats blank role ids as clearing', () => {
    expect(parseRoleByVenue([{ venueId: 'v1', roleId: 'r1' }, { venueId: ' v2 ', roleId: '' }])).toEqual({
      error: null,
      entries: [
        { venueId: 'v1', roleId: 'r1' },
        { venueId: 'v2', roleId: null },
      ],
    })
  })

  it('rejects duplicate venues and malformed payloads', () => {
    expect(parseRoleByVenue('nope').error).toBe('INVALID ROLE ASSIGNMENTS')
    expect(parseRoleByVenue([{ venueId: 'v1' }, { venueId: 'v1' }]).error).toBe(
      'DUPLICATE VENUE IN ROLE ASSIGNMENTS',
    )
    expect(parseRoleByVenue([{ venueId: '', roleId: null }]).error).toBe(
      'ROLE ASSIGNMENT NEEDS A VENUE',
    )
  })
})
