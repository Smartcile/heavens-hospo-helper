import { describe, expect, it } from 'vitest'
import {
  LICENCE_CATEGORIES,
  SUGGESTED_LICENCE_TYPES,
  describeLicenceDaysLeft,
  filterLicences,
  isLicenceCategory,
  isLicenceDay,
  licenceCategoryLabel,
  licenceDaysLeft,
  licenceStatus,
  licenceStatusLabel,
  licenceStatusVariant,
  licenceSummary,
  normaliseLicenceInput,
  normaliseLicenceTypeInput,
  parseLicenceFilters,
  sortLicencesByExpiry,
  type LicenceStatus,
} from './licences'

const TODAY = '2026-12-14'

describe('licence days left', () => {
  it('counts whole days against the venue-local today', () => {
    expect(licenceDaysLeft('2026-12-14', TODAY)).toBe(0)
    expect(licenceDaysLeft('2026-12-15', TODAY)).toBe(1)
    expect(licenceDaysLeft('2026-12-13', TODAY)).toBe(-1)
    expect(licenceDaysLeft('2027-01-13', TODAY)).toBe(30)
  })

  it('returns null for a missing or impossible date', () => {
    expect(licenceDaysLeft(null, TODAY)).toBeNull()
    expect(licenceDaysLeft(undefined, TODAY)).toBeNull()
    expect(licenceDaysLeft('2026-02-30', TODAY)).toBeNull()
    expect(licenceDaysLeft('2026-12-14', 'nonsense')).toBeNull()
  })

  it('accepts a stored Date (UTC midnight) as a day', () => {
    expect(licenceDaysLeft(new Date('2026-12-24T00:00:00.000Z'), TODAY)).toBe(10)
  })

  it('validates calendar days strictly', () => {
    expect(isLicenceDay('2026-12-14')).toBe(true)
    expect(isLicenceDay('2026-02-29')).toBe(false)
    expect(isLicenceDay('14-12-2026')).toBe(false)
    expect(isLicenceDay('')).toBe(false)
  })
})

describe('licence status', () => {
  const status = (expiresOn: string | null, reminderDays = 30) =>
    licenceStatus({ expiresOn, reminderDays, today: TODAY })

  it('EXPIRED when the day has passed', () => {
    expect(status('2026-12-13')).toBe('EXPIRED')
    expect(status('2025-12-13')).toBe('EXPIRED')
  })

  it('EXPIRES_TODAY on the expiry day (still valid until end of day)', () => {
    expect(status('2026-12-14')).toBe('EXPIRES_TODAY')
  })

  it('EXPIRING inside the type reminder window', () => {
    expect(status('2026-12-15')).toBe('EXPIRING')
    expect(status('2027-01-13')).toBe('EXPIRING') // 30 days
  })

  it('VALID outside the reminder window', () => {
    expect(status('2027-01-14')).toBe('VALID') // 31 days
    expect(status('2027-12-14', 0)).toBe('VALID')
  })

  it('a zero-day reminder still flags the expiry day', () => {
    expect(status('2026-12-14', 0)).toBe('EXPIRES_TODAY')
    expect(status('2026-12-15', 0)).toBe('VALID')
  })

  it('NO_EXPIRY when expiresOn is null', () => {
    expect(status(null)).toBe('NO_EXPIRY')
  })

  it('maps labels and badge variants', () => {
    expect(licenceStatusLabel('EXPIRED')).toBe('EXPIRED')
    expect(licenceStatusLabel('EXPIRES_TODAY')).toBe('EXPIRES TODAY')
    expect(licenceStatusLabel('NO_EXPIRY')).toBe('NO EXPIRY')
    expect(licenceStatusVariant('EXPIRED')).toBe('danger')
    expect(licenceStatusVariant('EXPIRING')).toBe('warning')
    expect(licenceStatusVariant('VALID')).toBe('success')
    expect(licenceStatusVariant('NO_EXPIRY')).toBe('default')
  })

  it('formats days left for the row', () => {
    expect(describeLicenceDaysLeft(null)).toBe('—')
    expect(describeLicenceDaysLeft(0)).toBe('TODAY')
    expect(describeLicenceDaysLeft(-3)).toBe('3 DAYS AGO')
    expect(describeLicenceDaysLeft(-1)).toBe('1 DAY AGO')
    expect(describeLicenceDaysLeft(1)).toBe('IN 1 DAY')
    expect(describeLicenceDaysLeft(14)).toBe('IN 14 DAYS')
  })
})

describe('licence summary and sorting', () => {
  const rows = [
    { status: 'EXPIRED' as LicenceStatus, expiresOn: '2026-12-01', staffName: 'B', typeName: 'LCQ' },
    { status: 'EXPIRING' as LicenceStatus, expiresOn: '2026-12-20', staffName: 'A', typeName: 'LCQ' },
    { status: 'EXPIRES_TODAY' as LicenceStatus, expiresOn: '2026-12-14', staffName: 'C', typeName: 'LCQ' },
    { status: 'VALID' as LicenceStatus, expiresOn: '2027-06-01', staffName: 'D', typeName: 'LCQ' },
    { status: 'NO_EXPIRY' as LicenceStatus, expiresOn: null, staffName: 'E', typeName: 'LCQ' },
    { status: 'EXPIRED' as LicenceStatus, expiresOn: '2026-11-01', staffName: 'F', typeName: 'LCQ' },
  ]

  it('counts every bucket and the attention total', () => {
    expect(licenceSummary(rows)).toEqual({
      total: 6,
      expired: 2,
      expiresToday: 1,
      expiring: 1,
      valid: 1,
      noExpiry: 1,
      needsAttention: 4,
    })
  })

  it('sorts EXPIRING SOONEST with expired first and no-expiry last', () => {
    const sorted = sortLicencesByExpiry(rows)
    expect(sorted.map((row) => row.staffName)).toEqual(['F', 'B', 'C', 'A', 'D', 'E'])
  })

  it('uses person/type as a stable tie-break', () => {
    const same = [
      { expiresOn: '2026-12-20', staffName: 'ZED', typeName: 'LCQ' },
      { expiresOn: '2026-12-20', staffName: 'AMY', typeName: 'LCQ' },
    ]
    expect(sortLicencesByExpiry(same).map((r) => r.staffName)).toEqual(['AMY', 'ZED'])
  })
})

describe('licence filters', () => {
  const rows = [
    { staffId: 's1', licenceTypeId: 't1', status: 'EXPIRED' as LicenceStatus },
    { staffId: 's2', licenceTypeId: 't1', status: 'VALID' as LicenceStatus },
    { staffId: 's2', licenceTypeId: 't2', status: 'EXPIRING' as LicenceStatus },
  ]

  it('filters person, type and status independently', () => {
    expect(filterLicences(rows, { staffId: 's2' })).toHaveLength(2)
    expect(filterLicences(rows, { licenceTypeId: 't1' })).toHaveLength(2)
    expect(filterLicences(rows, { status: 'EXPIRED' })).toHaveLength(1)
    expect(filterLicences(rows, { staffId: 's2', status: 'EXPIRING' })).toHaveLength(1)
    expect(filterLicences(rows, {})).toHaveLength(3)
  })

  it('parses URL filters and drops nonsense', () => {
    expect(
      parseLicenceFilters(new URLSearchParams('staffId=s2&status=expiring&licenceTypeId=t1')),
    ).toEqual({ staffId: 's2', licenceTypeId: 't1', status: 'EXPIRING' })
    expect(parseLicenceFilters(new URLSearchParams('status=bogus&staffId='))).toEqual({})
  })
})

describe('licence type input', () => {
  it('stores the name ALL CAPS and applies defaults', () => {
    const parsed = normaliseLicenceTypeInput({ name: '  LCQ  ' })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.value).toEqual({
      name: 'LCQ',
      category: 'ALCOHOL',
      issuingAuthority: null,
      requiresExpiry: true,
      reminderDays: 30,
      isActive: true,
      sortOrder: 0,
    })
  })

  it('accepts a known category and rejects an unknown one', () => {
    const ok = normaliseLicenceTypeInput({ name: 'FIRST AID', category: 'other' })
    expect(ok.ok && ok.value.category).toBe('OTHER')
    const bad = normaliseLicenceTypeInput({ name: 'X', category: 'MAGIC' })
    expect(bad.ok).toBe(false)
  })

  it('requires a name and clamps the reminder window', () => {
    expect(normaliseLicenceTypeInput({ name: '   ' }).ok).toBe(false)
    const parsed = normaliseLicenceTypeInput({ name: 'A', reminderDays: 9999 })
    expect(parsed.ok && parsed.value.reminderDays).toBe(365)
    const negative = normaliseLicenceTypeInput({ name: 'A', reminderDays: -10 })
    expect(negative.ok && negative.value.reminderDays).toBe(0)
  })

  it('keeps the issuing authority as typed (no uppercasing)', () => {
    const parsed = normaliseLicenceTypeInput({
      name: 'lcq',
      issuingAuthority: '  District Licensing Committee ',
    })
    expect(parsed.ok && parsed.value.issuingAuthority).toBe('District Licensing Committee')
  })

  it('exposes the registry and the suggested catalogue', () => {
    expect(LICENCE_CATEGORIES.map((c) => c.key)).toEqual(['ALCOHOL', 'FOOD_SAFETY', 'OTHER'])
    expect(isLicenceCategory('ALCOHOL')).toBe(true)
    expect(isLicenceCategory('alcohol')).toBe(false)
    expect(licenceCategoryLabel('FOOD_SAFETY')).toBe('FOOD SAFETY')
    for (const suggested of SUGGESTED_LICENCE_TYPES) {
      expect(suggested.name).toBe(suggested.name.toUpperCase())
      expect(isLicenceCategory(suggested.category)).toBe(true)
      expect(suggested.reminderDays).toBeGreaterThanOrEqual(0)
    }
    expect(SUGGESTED_LICENCE_TYPES.map((s) => s.name)).toContain('NZ MANAGERS CERTIFICATE')
  })
})

describe('licence input', () => {
  const base = {
    staffId: 's1',
    licenceTypeId: 't1',
    licenceNumber: '  lcq-1234a ',
    issuedOn: '2025-01-10',
    expiresOn: '2026-01-10',
    notes: '  photocopy held in the office ',
  }

  it('never uppercases the licence number', () => {
    const parsed = normaliseLicenceInput(base, { requiresExpiry: true })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.value.licenceNumber).toBe('lcq-1234a')
    expect(parsed.value.notes).toBe('photocopy held in the office')
  })

  it('requires person and type', () => {
    expect(normaliseLicenceInput({ ...base, staffId: '' }, { requiresExpiry: true }).ok).toBe(false)
    expect(normaliseLicenceInput({ ...base, licenceTypeId: '' }, { requiresExpiry: true }).ok).toBe(false)
  })

  it('enforces the type expiry requirement', () => {
    const parsed = normaliseLicenceInput({ ...base, expiresOn: '' }, { requiresExpiry: true })
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.error).toContain('REQUIRES AN EXPIRY DATE')

    const optional = normaliseLicenceInput({ ...base, expiresOn: '' }, { requiresExpiry: false })
    expect(optional.ok && optional.value.expiresOn).toBeNull()
  })

  it('rejects an expiry before the issue date', () => {
    const parsed = normaliseLicenceInput(
      { ...base, issuedOn: '2026-01-10', expiresOn: '2025-01-10' },
      { requiresExpiry: true },
    )
    expect(parsed.ok).toBe(false)
  })

  it('rejects impossible dates', () => {
    expect(
      normaliseLicenceInput({ ...base, expiresOn: '2026-02-30' }, { requiresExpiry: true }).ok,
    ).toBe(false)
    expect(
      normaliseLicenceInput({ ...base, issuedOn: '10/01/2025' }, { requiresExpiry: true }).ok,
    ).toBe(false)
  })

  it('allows a historical (already expired) certificate', () => {
    const parsed = normaliseLicenceInput(
      { ...base, issuedOn: '2020-01-10', expiresOn: '2021-01-10' },
      { requiresExpiry: true },
    )
    expect(parsed.ok).toBe(true)
  })
})
