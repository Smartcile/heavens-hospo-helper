import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  prisma,
  getServerSession,
  guardAccess,
  staffHasPermission,
  generateSupplierListPdf,
  supplierListPdfToBuffer,
} = vi.hoisted(() => ({
  prisma: {
    supplier: { findMany: vi.fn() },
    venue: { findUnique: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
  generateSupplierListPdf: vi.fn(),
  supplierListPdfToBuffer: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))
vi.mock('@/lib/supplier-list-pdf', () => ({
  generateSupplierListPdf,
  supplierListPdfToBuffer,
  supplierListFileName: (day: string) => `supplier-list-${day}.pdf`,
}))

import { GET } from './route'

const req = (qs = '') =>
  new NextRequest(`http://localhost/api/admin/suppliers/pdf${qs ? `?${qs}` : ''}`)

const SUPPLIER = {
  id: 's1',
  venueId: 'v1',
  name: 'BIDFOOD',
  contact: 'JO',
  email: 'orders@bidfood.co.nz',
  phone: '0800 123',
  notes: 'DO NOT PUT NOTES IN THE PDF',
  isActive: false,
  deliveryDays: [1, 4],
  orderingDays: [3],
  minimumDeliverySpend: 150,
  minimumOrderQty: 2.5,
  freightCharge: 20,
  freightFreeThreshold: 250,
  repName: 'JANE DOE',
  repRole: 'ACCOUNT MANAGER',
  repEmail: 'jane@bidfood.co.nz',
  repPhone: '021 555',
  leadTimeDays: 2,
  deliveryWindowFrom: '06:00',
  deliveryWindowTo: '12:00',
  deliveryMethod: 'COURIER',
  orderCutoffDay: 2,
  orderCutoffTime: '15:00',
  orderingMethods: ['EMAIL', 'PORTAL'],
  orderingUrl: 'https://portal.example.com/order',
  orderingNotes: 'ORDER BEFORE 8AM',
  portalShareEnabled: true,
  portalShareCreatedAt: new Date('2026-12-01T10:00:00.000Z'),
  portalShareTokenHash: 'HASH-SECRET-TOKEN',
  supplierGroups: [
    { supplierGroup: { name: 'BAR', sortOrder: 2 } },
    { supplierGroup: { name: 'KITCHEN', sortOrder: 1 } },
  ],
  deletedAt: null,
}

describe('GET /api/admin/suppliers/pdf', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(null)
    staffHasPermission.mockResolvedValue(true)
    prisma.venue.findUnique.mockResolvedValue({ name: 'TEST VENUE' })
    prisma.supplier.findMany.mockResolvedValue([SUPPLIER])
    generateSupplierListPdf.mockReturnValue({ getNumberOfPages: () => 1 })
    supplierListPdfToBuffer.mockReturnValue(new Uint8Array([37, 80, 68, 70]).buffer)
  })

  it('requires a session, the view grant and venue access', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(req())).status).toBe(401)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(req())).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.view')

    guardAccess.mockResolvedValue(null)
    staffHasPermission.mockResolvedValue(false)
    expect((await GET(req())).status).toBe(403)
    expect(prisma.supplier.findMany).not.toHaveBeenCalled()

    staffHasPermission.mockResolvedValue(true)
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    const res = await GET(req('venueId=v3'))
    expect(res.status).toBe(403)
    expect(prisma.supplier.findMany).not.toHaveBeenCalled()
  })

  it('renders non-deleted suppliers as a private PDF download with the term fields', async () => {
    const res = await GET(req())

    expect(res.status).toBe(200)
    expect(staffHasPermission).toHaveBeenCalledWith('u1', 'v1', 'ops.inventory.view')
    expect(prisma.supplier.findMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', deletedAt: null },
      orderBy: { name: 'asc' },
      include: {
        supplierGroups: {
          where: { supplierGroup: { deletedAt: null } },
          select: {
            supplierGroup: { select: { name: true, sortOrder: true } },
          },
        },
      },
    })
    expect(prisma.venue.findUnique).toHaveBeenCalledWith({
      where: { id: 'v1' },
      select: { name: true },
    })

    const model = generateSupplierListPdf.mock.calls[0][0]
    expect(model.venueName).toBe('TEST VENUE')
    expect(model.suppliers).toHaveLength(1)
    expect(model.suppliers[0]).toMatchObject({
      name: 'BIDFOOD',
      isActive: false,
      contact: 'JO',
      email: 'orders@bidfood.co.nz',
      phone: '0800 123',
      deliveryDays: [1, 4],
      orderingDays: [3],
      minimumDeliverySpend: 150,
      minimumOrderQty: 2.5,
      freightCharge: 20,
      freightFreeThreshold: 250,
      repName: 'JANE DOE',
      repRole: 'ACCOUNT MANAGER',
      repEmail: 'jane@bidfood.co.nz',
      repPhone: '021 555',
      leadTimeDays: 2,
      deliveryWindowFrom: '06:00',
      deliveryWindowTo: '12:00',
      deliveryMethod: 'COURIER',
      orderCutoffDay: 2,
      orderCutoffTime: '15:00',
      orderingMethods: ['EMAIL', 'PORTAL'],
      orderingUrl: 'https://portal.example.com/order',
      orderingNotes: 'ORDER BEFORE 8AM',
      groups: [{ name: 'KITCHEN' }, { name: 'BAR' }],
    })
    expect(model.suppliers[0]).not.toHaveProperty('notes')
    // Supplier ordering accounts/credentials are never included in the PDF (#679).
    expect(model.suppliers[0]).not.toHaveProperty('orderingAccounts')
    expect(JSON.stringify(model)).not.toMatch(/passwordEncrypted|credentialReveals|"v1:/)
    // The supplier portal token hash is never included in the PDF (#681).
    expect(model.suppliers[0]).not.toHaveProperty('portalShareTokenHash')
    expect(JSON.stringify(model)).not.toMatch(/portalShare|HASH-SECRET-TOKEN/)
    expect(model.suppliers[0]).not.toHaveProperty('supplierGroups')

    expect(res.headers.get('Content-Type')).toBe('application/pdf')
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    expect(res.headers.get('Content-Disposition')).toMatch(
      /^attachment; filename="supplier-list-\d{4}-\d{2}-\d{2}\.pdf"$/,
    )
  })

  it('handles an empty supplier list and locks a single-venue session to its own venue', async () => {
    prisma.supplier.findMany.mockResolvedValue([])

    const res = await GET(req('venueId=v-other'))

    expect(res.status).toBe(200)
    expect(prisma.supplier.findMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', deletedAt: null },
      orderBy: { name: 'asc' },
      include: {
        supplierGroups: {
          where: { supplierGroup: { deletedAt: null } },
          select: {
            supplierGroup: { select: { name: true, sortOrder: true } },
          },
        },
      },
    })
    expect(generateSupplierListPdf.mock.calls[0][0].suppliers).toEqual([])
  })
})
