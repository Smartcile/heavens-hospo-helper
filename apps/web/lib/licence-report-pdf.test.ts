import { describe, expect, it } from 'vitest'
import { buildLicenceReportModel, type LicenceReportRowInput } from './licence-report'
import { generateLicenceReportPdf, licenceReportPdfToBuffer } from './licence-report-pdf'

const BASE_ROW: LicenceReportRowInput = {
  staffName: 'JANE DOE',
  typeName: 'LCQ',
  typeCategory: 'ALCOHOL',
  licenceNumber: 'LCQ-1',
  issuedOn: '2025-01-01',
  expiresOn: '2026-12-01',
  status: 'VALID',
  writable: true,
}

function modelWith(rows: LicenceReportRowInput[], truncated = false) {
  const model = buildLicenceReportModel({
    venueName: 'AKARANA EATERY',
    today: '2026-12-14',
    generatedAt: '2026-12-14T09:00:00.000Z',
    filters: { staffName: 'Jane Doe', status: 'EXPIRED' },
    rows,
  })
  return { ...model, truncated }
}

describe('generateLicenceReportPdf', () => {
  it('generates a valid PDF buffer', () => {
    const doc = generateLicenceReportPdf(modelWith([BASE_ROW]))
    const buffer = licenceReportPdfToBuffer(doc)
    expect(buffer).toBeInstanceOf(ArrayBuffer)
    expect(buffer.byteLength).toBeGreaterThan(100)
  })

  it('fits a short report on one page and renders every status tint', () => {
    const rows: LicenceReportRowInput[] = [
      { ...BASE_ROW, status: 'EXPIRED' },
      { ...BASE_ROW, status: 'EXPIRES_TODAY', staffName: 'BEN SMITH' },
      { ...BASE_ROW, status: 'EXPIRING', staffName: 'AMY TAUTAU' },
      { ...BASE_ROW, status: 'VALID', staffName: 'SAM PEP' },
      { ...BASE_ROW, status: 'NO_EXPIRY', staffName: 'PAT TEST', expiresOn: null, writable: false },
    ]
    const doc = generateLicenceReportPdf(modelWith(rows))
    expect(doc.getNumberOfPages()).toBe(1)
    expect(licenceReportPdfToBuffer(doc).byteLength).toBeGreaterThan(100)
  })

  it('adds pages for a long register', () => {
    const rows: LicenceReportRowInput[] = Array.from({ length: 80 }, (_, i) => ({
      ...BASE_ROW,
      staffName: `PERSON ${i + 1} WITH A LONG NAME FOR WRAPPING`,
      status: i % 2 === 0 ? 'VALID' : 'EXPIRED',
    }))
    const doc = generateLicenceReportPdf(modelWith(rows))
    expect(doc.getNumberOfPages()).toBeGreaterThan(1)
  })

  it('handles an empty filtered report and the truncation notice', () => {
    const empty = generateLicenceReportPdf(modelWith([]))
    expect(empty.getNumberOfPages()).toBe(1)
    const truncated = generateLicenceReportPdf(modelWith([BASE_ROW], true))
    expect(licenceReportPdfToBuffer(truncated).byteLength).toBeGreaterThan(100)
  })

  it('renders the venue licence block above the staff table (#431)', () => {
    const model = buildLicenceReportModel({
      venueName: 'AKARANA EATERY',
      today: '2026-12-14',
      generatedAt: '2026-12-14T09:00:00.000Z',
      filters: { venueLicenceType: 'ON-LICENCE' },
      rows: [BASE_ROW],
      venueLicences: [
        {
          licenceType: 'ON-LICENCE',
          licenceNumber: 'ON-42',
          licenseeName: 'AKARANA EATERY LTD',
          premisesName: 'AKARANA EATERY',
          issuedOn: '2025-01-01',
          expiresOn: '2026-12-01',
          status: 'EXPIRED',
        },
        {
          licenceType: 'OFF-LICENCE',
          licenceNumber: null,
          licenseeName: null,
          premisesName: 'BOTTLE SHOP',
          issuedOn: null,
          expiresOn: null,
          status: 'NO_EXPIRY',
        },
      ],
    })
    const doc = generateLicenceReportPdf(model)
    expect(doc.getNumberOfPages()).toBe(1)
    expect(licenceReportPdfToBuffer(doc).byteLength).toBeGreaterThan(100)
  })

  it('renders a venue-only report with no staff rows', () => {
    const model = buildLicenceReportModel({
      venueName: 'AKARANA EATERY',
      today: '2026-12-14',
      generatedAt: '2026-12-14T09:00:00.000Z',
      rows: [],
      venueLicences: [
        {
          licenceType: 'CLUB LICENCE',
          licenceNumber: 'CL-1',
          licenseeName: 'CLUB INC',
          premisesName: 'CLUB ROOM',
          issuedOn: '2025-05-01',
          expiresOn: '2027-05-01',
          status: 'VALID',
        },
      ],
    })
    const doc = generateLicenceReportPdf(model)
    expect(doc.getNumberOfPages()).toBe(1)
    expect(licenceReportPdfToBuffer(doc).byteLength).toBeGreaterThan(100)
  })
})
