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
})

describe('licenceReportFileName', () => {
  it('includes the today key and a status slug when filtered', () => {
    expect(licenceReportFileName('2026-12-14')).toBe('licence-register-2026-12-14.pdf')
    expect(licenceReportFileName('2026-12-14', { status: 'EXPIRES_TODAY' })).toBe(
      'licence-register-expires-today-2026-12-14.pdf',
    )
  })
})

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
})
