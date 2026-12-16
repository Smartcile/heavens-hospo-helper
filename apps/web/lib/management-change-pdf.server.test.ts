import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PDFDocument } from 'pdf-lib'

const { venueFindUnique, venueLicenceFindMany } = vi.hoisted(() => ({
  venueFindUnique: vi.fn(),
  venueLicenceFindMany: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({
  prisma: {
    venue: { findUnique: venueFindUnique },
    venueLicence: { findMany: venueLicenceFindMany },
  },
}))

import {
  generateManagementChangeNoticePdf,
  loadManagementChangeFormVenue,
  loadManagementChangeNoticeTemplate,
  noticeTemplatePath,
} from './management-change-pdf.server'
import { buildManagementChangeNoticeData } from './management-change-pdf'

beforeEach(() => {
  vi.clearAllMocks()
  venueFindUnique.mockResolvedValue({
    name: 'VENUE NAME',
    address: 'VENUE ADDRESS',
    alcoholContactPhone: '09 555 0100',
    alcoholContactFax: null,
    alcoholSignatoryName: 'JANE LICENSEE',
    alcoholSignatoryPosition: 'DIRECTOR',
  })
  venueLicenceFindMany.mockResolvedValue([
    {
      licenceType: 'ON-LICENCE',
      premisesName: 'OLD PREMISES',
      licenseeName: 'OLD LICENSEE',
      licenceNumber: '001/ON/0001/2024',
      premisesAddress: '1 Old Road',
      expiresOn: new Date('2025-06-30T00:00:00.000Z'),
      createdAt: new Date('2024-01-01T00:00:00.000Z'),
    },
    {
      licenceType: 'ON-LICENCE',
      premisesName: 'CURRENT PREMISES',
      licenseeName: 'CURRENT LICENSEE',
      licenceNumber: '007/ON/0000/2026',
      premisesAddress: '1 Example Street',
      expiresOn: new Date('2027-06-30T00:00:00.000Z'),
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    },
  ])
})

describe('loadManagementChangeFormVenue', () => {
  it('loads the venue contact/signatory settings and picks the current licence by latest expiry', async () => {
    const context = await loadManagementChangeFormVenue('v1')
    expect(venueFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'v1' },
        select: expect.objectContaining({
          alcoholContactPhone: true,
          alcoholContactFax: true,
          alcoholSignatoryName: true,
          alcoholSignatoryPosition: true,
        }),
      }),
    )
    expect(venueLicenceFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v1', deletedAt: null } }),
    )
    expect(context.venue).toEqual({
      name: 'VENUE NAME',
      address: 'VENUE ADDRESS',
      alcoholContactPhone: '09 555 0100',
      alcoholContactFax: null,
      alcoholSignatoryName: 'JANE LICENSEE',
      alcoholSignatoryPosition: 'DIRECTOR',
    })
    expect(context.licence).toEqual({
      premisesName: 'CURRENT PREMISES',
      licenseeName: 'CURRENT LICENSEE',
      licenceNumber: '007/ON/0000/2026',
      premisesAddress: '1 Example Street',
    })
  })

  it('returns a null licence when the venue has none (premises falls back in the builder)', async () => {
    venueLicenceFindMany.mockResolvedValue([])
    const context = await loadManagementChangeFormVenue('v1')
    expect(context.licence).toBeNull()
    const data = buildManagementChangeNoticeData({
      venue: context.venue,
      licence: context.licence,
      change: { kind: 'TERMINATION', staffName: 'JANE DOE', effectiveFrom: '2026-12-18' },
    })
    expect(data.venue.premisesName).toBe('VENUE NAME')
    expect(data.venue.premisesAddress).toBe('VENUE ADDRESS')
    expect(data.venue.licenseeName).toBeNull()
  })
})

describe('template loading + generation', () => {
  it('resolves the committed template path under apps/web/content/forms', () => {
    expect(noticeTemplatePath().replace(/\\/g, '/')).toMatch(/content\/forms\/notice-management-change\.pdf$/)
  })

  it('loads the committed template and returns a valid single-page PDF', async () => {
    const template = await loadManagementChangeNoticeTemplate()
    expect(template.byteLength).toBeGreaterThan(1000)
    const data = buildManagementChangeNoticeData({
      venue: {
        name: 'VENUE NAME',
        address: 'VENUE ADDRESS',
        alcoholContactPhone: '09 555 0100',
        alcoholSignatoryName: 'JANE LICENSEE',
        alcoholSignatoryPosition: 'DIRECTOR',
      },
      licence: {
        premisesName: 'CURRENT PREMISES',
        licenseeName: 'CURRENT LICENSEE',
        licenceNumber: '007/ON/0000/2026',
        premisesAddress: '1 Example Street',
      },
      change: {
        kind: 'NEW_CERTIFICATE_HOLDER',
        staffName: 'JANE DOE',
        effectiveFrom: '2026-12-18',
        certificateNumber: 'DM-2026/00417',
        certificateExpiry: '2027-06-05',
      },
    })
    const pdf = await generateManagementChangeNoticePdf(data)
    const doc = await PDFDocument.load(pdf)
    expect(doc.getPageCount()).toBe(1)
    expect(doc.getForm().getFields()).toHaveLength(0)
  })
})
