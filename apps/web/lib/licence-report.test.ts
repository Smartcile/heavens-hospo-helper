import { describe, expect, it } from 'vitest'
import {
  LICENCE_REPORT_MAX_ROWS,
  buildLicenceReportModel,
  licenceReportFileName,
  licenceReportFilterLabel,
  type LicenceReportRowInput,
} from './licence-report'

const ROWS: LicenceReportRowInput[] = [
  {
    staffName: 'JANE DOE',
    typeName: 'LCQ',
    typeCategory: 'ALCOHOL',
    licenceNumber: 'LCQ-1',
    issuedOn: '2025-01-01',
    expiresOn: '2026-12-01',
    status: 'EXPIRED',
    writable: true,
  },
  {
    staffName: 'BEN SMITH',
    typeName: 'FOOD SAFETY CERTIFICATE',
    typeCategory: 'FOOD_SAFETY',
    licenceNumber: null,
    issuedOn: '2025-02-01',
    expiresOn: '2026-12-24',
    status: 'EXPIRING',
    writable: false,
  },
]

describe('licenceReportFilterLabel', () => {
  it('defaults to ALL LICENCES', () => {
    expect(licenceReportFilterLabel()).toBe('ALL LICENCES')
    expect(licenceReportFilterLabel({})).toBe('ALL LICENCES')
  })

  it('lists the person, type and status filters', () => {
    expect(
      licenceReportFilterLabel({ staffName: 'Jane Doe', typeName: 'LCQ', status: 'EXPIRED' }),
    ).toBe('PERSON JANE DOE · TYPE LCQ · STATUS EXPIRED')
    expect(licenceReportFilterLabel({ status: 'EXPIRES_TODAY' })).toBe('STATUS EXPIRES TODAY')
  })

  it('includes a validated venue licence type facet (#431)', () => {
    expect(licenceReportFilterLabel({ venueLicenceType: 'on licence' })).toBe(
      'VENUE LICENCE ON-LICENCE',
    )
    expect(
      licenceReportFilterLabel({ venueLicenceType: 'CLUB LICENCE', status: 'EXPIRED' }),
    ).toBe('STATUS EXPIRED · VENUE LICENCE CLUB LICENCE')
  })
})

describe('licenceReportFileName', () => {
  it('includes the today key and a status slug when filtered', () => {
    expect(licenceReportFileName('2026-12-14')).toBe('licence-register-2026-12-14.pdf')
    expect(licenceReportFileName('2026-12-14', { status: 'EXPIRES_TODAY' })).toBe(
      'licence-register-expires-today-2026-12-14.pdf',
    )
    expect(
      licenceReportFileName('2026-12-14', { venueLicenceType: 'OFF-LICENCE' }),
    ).toBe('licence-register-venue-off-licence-2026-12-14.pdf')
  })
})

const VENUE_ROWS = [
  {
    licenceType: 'ON-LICENCE',
    licenceNumber: 'ON-1',
    licenseeName: 'TEST VENUE LTD',
    premisesName: 'TEST VENUE',
    issuedOn: '2025-01-01',
    expiresOn: '2026-12-01',
    status: 'EXPIRED' as const,
  },
  {
    licenceType: 'OFF-LICENCE',
    licenceNumber: null,
    licenseeName: null,
    premisesName: 'BOTTLE SHOP',
    issuedOn: null,
    expiresOn: null,
    status: 'NO_EXPIRY' as const,
  },
]

describe('buildLicenceReportModel', () => {
  it('maps rows, categories, statuses and the recording venue', () => {
    const model = buildLicenceReportModel({
      venueName: 'TEST VENUE',
      today: '2026-12-14',
      generatedAt: '2026-12-14T09:00:00.000Z',
      filters: { staffName: 'Jane Doe' },
      rows: ROWS,
    })
    expect(model).toMatchObject({
      venueName: 'TEST VENUE',
      title: 'LICENCE REGISTER',
      today: '2026-12-14',
      filtersLabel: 'PERSON JANE DOE',
      total: 2,
      truncated: false,
    })
    expect(model.rows[0]).toMatchObject({
      holder: 'JANE DOE',
      typeName: 'LCQ',
      categoryLabel: 'ALCOHOL',
      statusLabel: 'EXPIRED',
      recordedVenue: 'TEST VENUE',
      isOtherVenue: false,
    })
    expect(model.rows[1]).toMatchObject({
      categoryLabel: 'FOOD SAFETY',
      statusLabel: 'EXPIRING',
      recordedVenue: 'OTHER VENUE',
      isOtherVenue: true,
    })
  })

  it('surfaces truncation at the list cap', () => {
    const rows: LicenceReportRowInput[] = Array.from({ length: LICENCE_REPORT_MAX_ROWS }, (_, i) => ({
      ...ROWS[0],
      staffName: `PERSON ${i}`,
    }))
    const model = buildLicenceReportModel({ venueName: 'TEST VENUE', today: '2026-12-14', rows })
    expect(model.total).toBe(LICENCE_REPORT_MAX_ROWS)
    expect(model.truncated).toBe(true)
  })

  it('defaults the venue licence block to an empty array (backwards-compatible)', () => {
    const model = buildLicenceReportModel({ venueName: 'TEST VENUE', today: '2026-12-14', rows: ROWS })
    expect(model.venueLicences).toEqual([])
    expect(model.venueLicenceSummary?.map((entry) => entry.licenceType)).toEqual([
      'ON-LICENCE',
      'OFF-LICENCE',
      'CLUB LICENCE',
      'SPECIAL LICENCE',
    ])
    expect(model.venueLicenceSummary?.every((entry) => entry.total === 0)).toBe(true)
  })

  it('maps the venue licence rows and builds the per-type summary (#431)', () => {
    const model = buildLicenceReportModel({
      venueName: 'TEST VENUE',
      today: '2026-12-14',
      filters: { venueLicenceType: 'ON-LICENCE' },
      rows: ROWS,
      venueLicences: VENUE_ROWS,
    })
    expect(model.filtersLabel).toBe('VENUE LICENCE ON-LICENCE')
    expect(model.venueLicences).toEqual([
      {
        licenceType: 'ON-LICENCE',
        licenceNumber: 'ON-1',
        licenseeName: 'TEST VENUE LTD',
        premisesName: 'TEST VENUE',
        issuedOn: '2025-01-01',
        expiresOn: '2026-12-01',
        status: 'EXPIRED',
        statusLabel: 'EXPIRED',
      },
      {
        licenceType: 'OFF-LICENCE',
        licenceNumber: null,
        licenseeName: null,
        premisesName: 'BOTTLE SHOP',
        issuedOn: null,
        expiresOn: null,
        status: 'NO_EXPIRY',
        statusLabel: 'NO EXPIRY',
      },
    ])
    const byType = Object.fromEntries(
      (model.venueLicenceSummary ?? []).map((entry) => [entry.licenceType, entry]),
    )
    expect(byType['ON-LICENCE']).toMatchObject({ total: 1, expired: 1, needsAttention: 1 })
    expect(byType['OFF-LICENCE']).toMatchObject({ total: 1, noExpiry: 1, needsAttention: 0 })
    expect(byType['CLUB LICENCE']).toMatchObject({ total: 0 })
    expect(byType['SPECIAL LICENCE']).toMatchObject({ total: 0 })
  })
})
