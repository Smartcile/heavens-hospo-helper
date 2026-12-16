import { describe, expect, it } from 'vitest'
import {
  VENUE_LICENCE_DISABLED_NOTICE,
  VENUE_LICENCE_REMINDER_DAYS,
  VENUE_LICENCE_TYPES,
  describeLicenceDate,
  filterVenueLicences,
  isVenueLicenceType,
  licenceDaysLeft,
  licenceFileError,
  licenceStatus,
  licenceSummary,
  normaliseVenueLicenceInput,
  normaliseVenueLicenceType,
  parseVenueLicenceFilters,
  pickCurrentVenueLicence,
  sortVenueLicencesByExpiry,
  sortVenueLicencesNewestFirst,
  venueLicenceTypeLabel,
  venueLicenceTypeSummary,
  type VenueLicenceType,
} from './venue-licences'

const TODAY = '2026-12-14'

describe('venue licence type registry', () => {
  it('lists the four Sale and Supply of Alcohol Act 2012 types in order', () => {
    expect(VENUE_LICENCE_TYPES.map((type) => type.key)).toEqual([
      'ON-LICENCE',
      'OFF-LICENCE',
      'CLUB LICENCE',
      'SPECIAL LICENCE',
    ])
    expect(VENUE_LICENCE_TYPES.every((type) => type.key === type.label)).toBe(true)
    expect(VENUE_LICENCE_REMINDER_DAYS).toBe(30)
  })

  it('normalises hyphen / space / underscore / case variants tolerantly', () => {
    const cases: [string, VenueLicenceType][] = [
      ['ON-LICENCE', 'ON-LICENCE'],
      ['on licence', 'ON-LICENCE'],
      ['On_Licence', 'ON-LICENCE'],
      ['off licence', 'OFF-LICENCE'],
      ['OFF-LICENCE', 'OFF-LICENCE'],
      ['club licence', 'CLUB LICENCE'],
      ['CLUB-LICENCE', 'CLUB LICENCE'],
      ['special licence', 'SPECIAL LICENCE'],
      ['SPECIAL_LICENCE', 'SPECIAL LICENCE'],
      ['  on-licence  ', 'ON-LICENCE'],
    ]
    for (const [input, expected] of cases) {
      expect(normaliseVenueLicenceType(input)).toBe(expected)
    }
    expect(normaliseVenueLicenceType('temporary authority')).toBeNull()
    expect(normaliseVenueLicenceType(null)).toBeNull()
    expect(normaliseVenueLicenceType(42)).toBeNull()
  })

  it('isVenueLicenceType accepts only the exact stored label', () => {
    expect(isVenueLicenceType('ON-LICENCE')).toBe(true)
    expect(isVenueLicenceType('on licence')).toBe(false)
    expect(isVenueLicenceType('OFF-LICENCE')).toBe(true)
  })

  it('labels an unknown stored value with its raw string', () => {
    expect(venueLicenceTypeLabel('club licence')).toBe('CLUB LICENCE')
    expect(venueLicenceTypeLabel('LEGACY TYPE')).toBe('LEGACY TYPE')
  })
})

describe('normaliseVenueLicenceInput', () => {
  it('requires a valid venue licence type', () => {
    expect(normaliseVenueLicenceInput({ licenceType: '' })).toEqual({
      ok: false,
      error: 'CHOOSE A VENUE LICENCE TYPE',
    })
    expect(normaliseVenueLicenceInput({ licenceType: 'BYO' })).toEqual({
      ok: false,
      error: 'CHOOSE A VENUE LICENCE TYPE',
    })
  })

  it('stores the exact uppercase label from a tolerant input', () => {
    const result = normaliseVenueLicenceInput({ licenceType: 'club licence' })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value.licenceType).toBe('CLUB LICENCE')
  })

  it('preserves the licence number exactly (case, slashes, dashes) and trims edges', () => {
    const result = normaliseVenueLicenceInput({
      licenceType: 'ON-LICENCE',
      licenceNumber: '  on-2026/00417-a  ',
    })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value.licenceNumber).toBe('on-2026/00417-a')
  })

  it('uppercases licensee/premises names, keeps the address case and caps text', () => {
    const result = normaliseVenueLicenceInput({
      licenceType: 'OFF-LICENCE',
      licenseeName: '  test venue ltd ',
      premisesName: 'the bottle shop',
      premisesAddress: '  12 Main St, Auckland ',
      notes: ' x '.repeat(800),
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.licenseeName).toBe('TEST VENUE LTD')
    expect(result.value.premisesName).toBe('THE BOTTLE SHOP')
    expect(result.value.premisesAddress).toBe('12 Main St, Auckland')
    expect(result.value.notes?.length).toBe(1000)
  })

  it('accepts real calendar dates and rejects invalid or rollover dates', () => {
    const ok = normaliseVenueLicenceInput({
      licenceType: 'ON-LICENCE',
      issuedOn: '2026-02-28',
      expiresOn: '2027-02-28',
    })
    expect(ok.ok).toBe(true)

    const badIssue = normaliseVenueLicenceInput({
      licenceType: 'ON-LICENCE',
      issuedOn: '2026-02-30',
    })
    expect(badIssue).toEqual({ ok: false, error: 'THE ISSUE DATE IS NOT A VALID DATE' })

    const badExpiry = normaliseVenueLicenceInput({
      licenceType: 'ON-LICENCE',
      expiresOn: '2026-13-01',
    })
    expect(badExpiry).toEqual({ ok: false, error: 'THE EXPIRY DATE IS NOT A VALID DATE' })
  })

  it('rejects an expiry before the issue date', () => {
    const result = normaliseVenueLicenceInput({
      licenceType: 'ON-LICENCE',
      issuedOn: '2026-12-01',
      expiresOn: '2026-11-30',
    })
    expect(result).toEqual({
      ok: false,
      error: 'THE EXPIRY DATE CANNOT BE BEFORE THE ISSUE DATE',
    })
  })

  it('allows a blank expiry and resolves NO_EXPIRY through the shared status rule', () => {
    const result = normaliseVenueLicenceInput({
      licenceType: 'SPECIAL LICENCE',
      issuedOn: '2026-01-01',
      expiresOn: '',
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.expiresOn).toBeNull()
    expect(
      licenceStatus({
        expiresOn: result.value.expiresOn,
        reminderDays: VENUE_LICENCE_REMINDER_DAYS,
        today: TODAY,
      }),
    ).toBe('NO_EXPIRY')
  })
})

describe('venue licence status helper reuse', () => {
  it('uses the fixed 30-day reminder boundary', () => {
    const status = (expiresOn: string) =>
      licenceStatus({ expiresOn, reminderDays: VENUE_LICENCE_REMINDER_DAYS, today: TODAY })
    expect(status('2026-12-13')).toBe('EXPIRED')
    expect(status('2026-12-14')).toBe('EXPIRES_TODAY')
    expect(status('2026-12-15')).toBe('EXPIRING')
    expect(status('2027-01-13')).toBe('EXPIRING')
    expect(status('2027-01-14')).toBe('VALID')
    expect(licenceDaysLeft('2027-01-13', TODAY)).toBe(30)
    expect(describeLicenceDate('2026-12-14')).toBe('14-12-2026')
  })

  it('reuses the PDF file validation helper', () => {
    expect(licenceFileError({ name: 'cert.pdf', type: 'application/pdf', size: 10 })).toBeNull()
    expect(licenceFileError({ name: 'cert.png', type: 'image/png', size: 10 })).toContain('PDF')
    expect(licenceFileError({ name: 'cert.pdf', type: 'application/pdf', size: 0 })).toContain('EMPTY')
  })

  it('re-exports the summary helper and the off notice copy', () => {
    expect(licenceSummary([{ status: 'EXPIRED' }, { status: 'VALID' }])).toMatchObject({
      total: 2,
      expired: 1,
      valid: 1,
      needsAttention: 1,
    })
    expect(VENUE_LICENCE_DISABLED_NOTICE).toBe(
      'ALCOHOL LICENCE TRACKING IS OFF — TURN ON IN SETTINGS',
    )
  })
})

interface SortableRow {
  id: string
  licenceType: string
  expiresOn: string | null
  createdAt?: string
}

const SORT_ROWS: SortableRow[] = [
  { id: 'a', licenceType: 'OFF-LICENCE', expiresOn: null, createdAt: '2026-01-01' },
  { id: 'b', licenceType: 'SPECIAL LICENCE', expiresOn: '2027-06-01', createdAt: '2026-02-01' },
  { id: 'c', licenceType: 'ON-LICENCE', expiresOn: '2026-12-01', createdAt: '2026-03-01' },
  { id: 'd', licenceType: 'CLUB LICENCE', expiresOn: '2027-06-01', createdAt: '2026-04-01' },
]

describe('sort / current helpers', () => {
  it('sorts by expiry soonest with no-expiry last and type tie-break', () => {
    expect(sortVenueLicencesByExpiry(SORT_ROWS).map((row) => row.id)).toEqual([
      'c',
      'd',
      'b',
      'a',
    ])
  })

  it('sorts history newest-expiry first and newest record first', () => {
    expect(sortVenueLicencesNewestFirst(SORT_ROWS).map((row) => row.id)).toEqual([
      'd',
      'b',
      'c',
      'a',
    ])
  })

  it('picks the current licence as the row with the latest expiry', () => {
    expect(pickCurrentVenueLicence(SORT_ROWS)?.id).toBe('d')
    expect(pickCurrentVenueLicence([])).toBeNull()
    const noExpiry: SortableRow[] = [
      { id: 'old', licenceType: 'ON-LICENCE', expiresOn: null, createdAt: '2025-01-01' },
      { id: 'new', licenceType: 'OFF-LICENCE', expiresOn: null, createdAt: '2026-01-01' },
    ]
    expect(pickCurrentVenueLicence(noExpiry)?.id).toBe('new')
  })
})

describe('filters and report facets', () => {
  const rows = [
    { licenceType: 'ON-LICENCE', status: 'VALID' as const },
    { licenceType: 'ON-LICENCE', status: 'EXPIRED' as const },
    { licenceType: 'off licence', status: 'EXPIRING' as const },
  ]

  it('parses venueLicenceType tolerantly and ignores unknown values', () => {
    expect(
      parseVenueLicenceFilters(new URLSearchParams('venueLicenceType=on licence&status=expired')),
    ).toEqual({ licenceType: 'ON-LICENCE', status: 'EXPIRED' })
    expect(
      parseVenueLicenceFilters(new URLSearchParams('venueLicenceType=nope&status=nope')),
    ).toEqual({})
  })

  it('filters rows by normalised type and status', () => {
    expect(filterVenueLicences(rows, { licenceType: 'ON-LICENCE' })).toHaveLength(2)
    expect(filterVenueLicences(rows, { licenceType: 'OFF-LICENCE' })).toHaveLength(1)
    expect(filterVenueLicences(rows, { status: 'EXPIRED' })).toHaveLength(1)
  })

  it('summarises the four types for the report facet', () => {
    const summary = venueLicenceTypeSummary(rows)
    expect(summary.map((entry) => entry.licenceType)).toEqual([
      'ON-LICENCE',
      'OFF-LICENCE',
      'CLUB LICENCE',
      'SPECIAL LICENCE',
    ])
    expect(summary[0]).toMatchObject({ total: 2, valid: 1, expired: 1, needsAttention: 1 })
    expect(summary[1]).toMatchObject({ total: 1, expiring: 1 })
    expect(summary[2]).toMatchObject({ total: 0 })
    expect(summary[3]).toMatchObject({ total: 0 })
  })
})
