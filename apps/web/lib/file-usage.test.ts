import { describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => {
  const empty = () => vi.fn().mockResolvedValue([])
  return {
    prisma: {
      giftCardTemplate: { findMany: empty() },
      giftCard: { findMany: empty() },
      staff: { findMany: empty() },
      taskCompletion: { findMany: empty() },
      trainingStep: { findMany: empty() },
      guideStep: { findMany: empty() },
      inventoryItem: { findMany: empty() },
      menuItem: { findMany: empty() },
      breachNotice: { findMany: empty() },
      supplierCertificate: { findMany: empty() },
    },
  }
})

vi.mock('@hospo-ops/db', () => ({ prisma }))

import { fileUsages, fileUsagesForNames } from './file-usage'

const breach = {
  id: 'b1',
  numberplate: 'ABC123',
  breachDate: new Date('2026-11-01T00:00:00Z'),
  attachmentUrls: ['/api/upload/abc-photo.jpg'],
}

describe('fileUsages breach notices', () => {
  it('reports a breach attachment as in use', async () => {
    prisma.breachNotice.findMany.mockResolvedValue([breach])
    const usages = await fileUsages('abc-photo.jpg')
    expect(usages).toContainEqual({
      kind: 'breach-notice',
      label: 'BREACH NOTICE ATTACHMENT',
      ref: 'ABC123 2026-11-01',
      id: 'b1',
    })
  })

  it('groups breach attachments for the file browser', async () => {
    prisma.breachNotice.findMany.mockResolvedValue([breach])
    const grouped = await fileUsagesForNames(['abc-photo.jpg', 'other.jpg'])
    expect(grouped['abc-photo.jpg']).toContainEqual(
      expect.objectContaining({ kind: 'breach-notice', id: 'b1' }),
    )
    expect(grouped['other.jpg']).toBeUndefined()
  })
})

describe('fileUsages supplier certificates', () => {
  const cert = {
    id: 'sc1',
    title: 'Food Registration',
    filePath: 'supplier-certificates/venue-1/sc1/1234-food-registration.pdf',
    supplier: { name: 'ACME FOODS' },
  }

  it('reports a live supplier certificate as in use', async () => {
    prisma.supplierCertificate.findMany.mockReset()
    prisma.supplierCertificate.findMany.mockResolvedValue([cert])
    const usages = await fileUsages('1234-food-registration.pdf')
    expect(usages).toContainEqual({
      kind: 'supplier-certificate',
      label: 'SUPPLIER CERTIFICATE',
      ref: 'ACME FOODS — Food Registration',
      id: 'sc1',
    })
    // Soft-deleted certificate rows are excluded; a live row still counts even
    // when its supplier was soft-deleted (no nested supplier filter).
    expect(prisma.supplierCertificate.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { deletedAt: null, filePath: { contains: '1234-food-registration.pdf' } },
      }),
    )
  })

  it('groups supplier certificate files for the file browser and ignores other names', async () => {
    prisma.supplierCertificate.findMany.mockReset()
    prisma.supplierCertificate.findMany.mockResolvedValue([cert])
    const grouped = await fileUsagesForNames(['1234-food-registration.pdf', 'other.pdf'])
    expect(grouped['1234-food-registration.pdf']).toContainEqual(
      expect.objectContaining({
        kind: 'supplier-certificate',
        label: 'SUPPLIER CERTIFICATE',
        ref: 'ACME FOODS — Food Registration',
        id: 'sc1',
      }),
    )
    expect(grouped['other.pdf']).toBeUndefined()
    expect(prisma.supplierCertificate.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { deletedAt: null, filePath: { not: null } } }),
    )
  })

  it('falls back to SUPPLIER REMOVED when the supplier relation is missing', async () => {
    prisma.supplierCertificate.findMany.mockReset()
    prisma.supplierCertificate.findMany.mockResolvedValue([{ ...cert, supplier: null }])
    const usages = await fileUsages('1234-food-registration.pdf')
    expect(usages).toContainEqual(
      expect.objectContaining({
        kind: 'supplier-certificate',
        ref: 'SUPPLIER REMOVED — Food Registration',
        id: 'sc1',
      }),
    )
  })
})
