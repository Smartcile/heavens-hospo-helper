import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, staffHasPermission, extractPdfText } = vi.hoisted(() => ({
  prisma: {
    supplier: { findFirst: vi.fn() },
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
const pdfBase64 = Buffer.from('%PDF-1.4\nfake invoice').toString('base64')

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  prisma.supplier.findFirst.mockResolvedValue({ id: 's1', name: 'BIDFOOD' })
})

describe('POST /api/admin/supplier-templates/learn-prompt', () => {
  it('returns 422 JSON with detail when PDF extraction fails', async () => {
    extractPdfText.mockRejectedValue(new Error('PDF TEXT EXTRACTION FAILED: missing worker'))

    const res = await POST(
      postReq({ venueId: 'v1', supplierId: 's1', fileBase64: pdfBase64 }),
    )
    const body = await res.json()

    expect(res.status).toBe(422)
    expect(body).toEqual({
      error: 'COULD NOT READ THE PDF',
      detail: 'PDF TEXT EXTRACTION FAILED: missing worker',
    })
    expect(extractPdfText).toHaveBeenCalledTimes(1)
  })

  it('returns 422 JSON with detail for a non-PDF upload without extracting', async () => {
    const res = await POST(
      postReq({
        venueId: 'v1',
        supplierId: 's1',
        fileBase64: Buffer.from('not a pdf').toString('base64'),
      }),
    )
    const body = await res.json()

    expect(res.status).toBe(422)
    expect(body).toEqual({ error: 'COULD NOT READ THE PDF', detail: 'NOT A PDF FILE' })
    expect(extractPdfText).not.toHaveBeenCalled()
  })

  it('returns 422 when the PDF has no extractable text', async () => {
    extractPdfText.mockResolvedValue({ text: '   ', pages: 1 })

    const res = await POST(postReq({ venueId: 'v1', supplierId: 's1', fileBase64: pdfBase64 }))
    const body = await res.json()

    expect(res.status).toBe(422)
    expect(body).toEqual({ error: 'COULD NOT READ THE PDF', detail: 'NO TEXT WAS FOUND IN THE PDF' })
  })

  it('builds the prompt from an extracted PDF', async () => {
    extractPdfText.mockResolvedValue({ text: 'TAX INVOICE: 111886303', pages: 1 })

    const res = await POST(postReq({ venueId: 'v1', supplierId: 's1', fileBase64: pdfBase64 }))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.prompt).toContain('BIDFOOD')
    expect(body.prompt).toContain('TAX INVOICE: 111886303')
    expect(extractPdfText).toHaveBeenCalledTimes(1)
  })

  it('still builds the prompt from pasted sample text', async () => {
    const res = await POST(
      postReq({ venueId: 'v1', supplierId: 's1', sampleText: 'INVOICE NO: 7' }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.prompt).toContain('INVOICE NO: 7')
    expect(extractPdfText).not.toHaveBeenCalled()
  })
})
