import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, staffHasPermission, extractPdfText } = vi.hoisted(() => ({
  prisma: {
    supplierInvoiceTemplate: { findFirst: vi.fn(), update: vi.fn() },
    supplierItemCode: { findMany: vi.fn() },
    supplierItemAlias: { findMany: vi.fn() },
    inventoryItem: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
  extractPdfText: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))
vi.mock('@/lib/pdf-text.server', () => ({ extractPdfText }))

import { POST } from './route'

const postReq = (body: unknown) => ({ json: async () => body } as unknown as NextRequest)
const pdfBase64 = Buffer.from('%PDF-1.4\nfake').toString('base64')

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  prisma.supplierInvoiceTemplate.findFirst.mockResolvedValue({
    id: 't1',
    supplierId: 's1',
    config: { header: {}, columns: { description: 0, qty: 1, unitPrice: 2, lineTotal: 3 } },
    supplier: { id: 's1', name: 'BIDFOOD' },
  })
  prisma.supplierInvoiceTemplate.update.mockResolvedValue({})
  prisma.supplierItemCode.findMany.mockResolvedValue([])
  prisma.supplierItemAlias.findMany.mockResolvedValue([])
  prisma.inventoryItem.findMany.mockResolvedValue([])
})

describe('POST /api/admin/supplier-templates/[id]/test', () => {
  it('returns 422 JSON with detail when PDF extraction fails', async () => {
    extractPdfText.mockRejectedValue(new Error('PDF TEXT EXTRACTION FAILED: worker missing'))

    const res = await POST(
      postReq({ venueId: 'v1', fileBase64: pdfBase64 }),
      { params: { id: 't1' } },
    )
    const body = await res.json()

    expect(res.status).toBe(422)
    expect(body).toEqual({
      error: 'COULD NOT READ THE PDF',
      detail: 'PDF TEXT EXTRACTION FAILED: worker missing',
    })
    expect(prisma.supplierInvoiceTemplate.update).not.toHaveBeenCalled()
  })

  it('still tests pasted text', async () => {
    const res = await POST(
      postReq({ venueId: 'v1', text: 'FLOUR  1  2.00  2.00' }),
      { params: { id: 't1' } },
    )

    expect(res.status).toBe(200)
    expect(prisma.supplierInvoiceTemplate.update).toHaveBeenCalled()
  })
})
