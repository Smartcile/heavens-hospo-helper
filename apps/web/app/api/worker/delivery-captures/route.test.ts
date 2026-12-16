import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))
import type { NextRequest } from 'next/server'

const { getWorkerSession, saveDeliveryCapturePhoto, prisma } = vi.hoisted(() => ({
  getWorkerSession: vi.fn(),
  saveDeliveryCapturePhoto: vi.fn(),
  prisma: {
    supplier: { findFirst: vi.fn() },
    venue: { findUnique: vi.fn() },
    deliveryCapture: { create: vi.fn() },
    delivery: { create: vi.fn() },
    hsAlert: { createMany: vi.fn() },
  },
}))

vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/delivery-captures.server', () => ({ saveDeliveryCapturePhoto }))
vi.mock('@hospo-ops/db', () => ({ prisma }))

import { POST } from './route'

function photo(name = 'docket.jpg', type = 'image/jpeg') {
  return new File([new Uint8Array([1, 2, 3])], name, { type })
}

function formWith(files: File[], fields: Record<string, string> = {}) {
  const form = new FormData()
  for (const file of files) form.append('photos', file)
  for (const [key, value] of Object.entries(fields)) form.append(key, value)
  return form
}

function reqWith(form: FormData): NextRequest {
  return { formData: async () => form } as unknown as NextRequest
}

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 'st1', venueId: 'v1', role: 'STAFF', firstName: 'ALEX' })
  prisma.supplier.findFirst.mockResolvedValue({ id: 's1', name: 'BIDFOOD' })
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
  prisma.deliveryCapture.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'c1',
    ...data,
  }))
  saveDeliveryCapturePhoto.mockImplementation(
    async ({ file, venueId }: { file: File; venueId: string }) => `delivery-captures/${venueId}/2026-12-15/${file.name}`,
  )
})

describe('POST /api/worker/delivery-captures', () => {
  it('requires a worker session', async () => {
    getWorkerSession.mockResolvedValue(null)
    const res = await POST(reqWith(formWith([photo()])))
    expect(res.status).toBe(401)
    expect(saveDeliveryCapturePhoto).not.toHaveBeenCalled()
  })

  it('rejects a capture with no photos', async () => {
    const res = await POST(reqWith(formWith([])))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('TAKE AT LEAST ONE PHOTO')
    expect(prisma.deliveryCapture.create).not.toHaveBeenCalled()
  })

  it('rejects a non-image file and an oversized photo', async () => {
    const wrong = await POST(reqWith(formWith([photo('notes.txt', 'text/plain')])))
    expect(wrong.status).toBe(400)
    expect((await wrong.json()).error).toContain('JPEG')

    const big = photo()
    Object.defineProperty(big, 'size', { value: 25 * 1024 * 1024 + 1 })
    const tooBig = await POST(reqWith(formWith([big])))
    expect(tooBig.status).toBe(413)
    expect(saveDeliveryCapturePhoto).not.toHaveBeenCalled()
  })

  it('rejects a supplier from another venue without storing photos', async () => {
    prisma.supplier.findFirst.mockResolvedValue(null)
    const res = await POST(reqWith(formWith([photo()], { supplierId: 's9' })))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('SUPPLIER NOT FOUND')
    expect(saveDeliveryCapturePhoto).not.toHaveBeenCalled()
  })

  it('stores multiple photos privately and creates ONLY a PENDING capture', async () => {
    const res = await POST(
      reqWith(
        formWith([photo('page-1.jpg'), photo('page-2.png', 'image/png')], {
          supplierId: 's1',
          note: '  three boxes  ',
        }),
      ),
    )

    expect(res.status).toBe(201)
    expect(prisma.supplier.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 's1', venueId: 'v1', deletedAt: null } }),
    )
    expect(saveDeliveryCapturePhoto).toHaveBeenCalledTimes(2)
    const [firstCall] = saveDeliveryCapturePhoto.mock.calls
    expect(firstCall[0].venueId).toBe('v1')
    expect(firstCall[0].capturedAt).toBeInstanceOf(Date)
    // The folder follows the venue's local day, not UTC.
    expect(firstCall[0].timeZone).toBe('Pacific/Auckland')
    // Both photos share one capture timestamp / folder.
    expect(saveDeliveryCapturePhoto.mock.calls[1][0].capturedAt).toBe(firstCall[0].capturedAt)
    expect(saveDeliveryCapturePhoto.mock.calls[1][0].timeZone).toBe('Pacific/Auckland')

    expect(prisma.deliveryCapture.create).toHaveBeenCalledTimes(1)
    const data = prisma.deliveryCapture.create.mock.calls[0][0].data
    expect(data).toMatchObject({
      venueId: 'v1',
      staffId: 'st1',
      supplierId: 's1',
      supplierName: 'BIDFOOD',
      note: 'three boxes',
      status: 'PENDING',
    })
    expect(data.photoUrls).toEqual([
      'delivery-captures/v1/2026-12-15/page-1.jpg',
      'delivery-captures/v1/2026-12-15/page-2.png',
    ])

    // A capture is not an H&S delivery: no Delivery, verdict or alert.
    expect(prisma.delivery.create).not.toHaveBeenCalled()
    expect(prisma.hsAlert.createMany).not.toHaveBeenCalled()

    const body = await res.json()
    // The echo carries a count, never the private storage paths.
    expect(body).toMatchObject({ id: 'c1', status: 'PENDING', photoCount: 2 })
    expect(body.photoUrls).toBeUndefined()
  })

  it('caps a capture at six photos before storing anything', async () => {
    const tooMany = Array.from({ length: 7 }, (_, i) => photo(`page-${i + 1}.jpg`))
    const res = await POST(reqWith(formWith(tooMany)))

    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('UP TO 6 PHOTOS AT A TIME')
    expect(saveDeliveryCapturePhoto).not.toHaveBeenCalled()
    expect(prisma.deliveryCapture.create).not.toHaveBeenCalled()
  })

  it('keeps a free-text supplier name ALL CAPS and optional fields null', async () => {
    await POST(reqWith(formWith([photo()], { supplierName: ' bidfood nz ' })))
    const data = prisma.deliveryCapture.create.mock.calls[0][0].data
    expect(data.supplierId).toBeNull()
    expect(data.supplierName).toBe('BIDFOOD NZ')
    expect(data.note).toBeNull()
  })
})
