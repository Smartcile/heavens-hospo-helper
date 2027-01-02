import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const {
  prisma,
  getServerSession,
  guardAccess,
  staffHasPermission,
  extractPdfText,
  writeFile,
  mkdir,
} = vi.hoisted(() => ({
  prisma: {
    supplier: { findFirst: vi.fn() },
    supplierInvoiceTemplate: { findFirst: vi.fn() },
    supplierItemCode: { findMany: vi.fn() },
    supplierItemAlias: { findMany: vi.fn() },
    inventoryItem: { findMany: vi.fn() },
    purchaseOrder: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
  extractPdfText: vi.fn(),
  writeFile: vi.fn(),
  mkdir: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))
vi.mock('@/lib/pdf-text.server', () => ({ extractPdfText }))
vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>()
  return { ...actual, writeFile, mkdir }
})

import { POST } from './route'

const postReq = (body: unknown) => ({ json: async () => body } as unknown as NextRequest)
const pdfBuffer = Buffer.from('%PDF-1.4\nfake invoice')
const pdfBase64 = pdfBuffer.toString('base64')

const bidfoodText = readFileSync(
  new URL('../../../../../lib/__fixtures__/bidfood-111886303.txt', import.meta.url),
  'utf8',
)

const bidfoodTemplate = {
  id: 't1',
  name: 'BIDFOOD V1',
  version: 1,
  status: 'ACTIVE',
  config: {
    header: {
      invoiceNumber: ['TAX INVOICE'],
      invoiceDate: ['DATE'],
      subtotal: ['SUB TOTAL'],
      gst: ['GST'],
      total: ['TOTAL'],
    },
    lineRegion: { start: 'CODE DESCRIPTION', end: 'SUB TOTAL' },
    columns: { description: 0, qty: 1, unitPrice: 2, lineTotal: 3 },
    linePattern:
      '^(?<sku>\\d+)\\s+(?<description>.+?)\\s+(?<qty>\\d+(?:\\.\\d+)?)\\.?\\s+(?<unit>[A-Z]{2,4})\\s+\\.?\\s*(?<unitPrice>\\d+\\.\\d{2})\\s+(?<lineTotal>\\d+\\.\\d{2})(?:\\s+.*)?$',
    dateFormat: 'DMY',
  },
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  prisma.supplier.findFirst.mockResolvedValue({ id: 's1', name: 'BIDFOOD' })
  prisma.supplierInvoiceTemplate.findFirst.mockResolvedValue(bidfoodTemplate)
  prisma.supplierItemCode.findMany.mockResolvedValue([
    { supplierSku: '29208', inventoryItemId: 'i1' },
  ])
  prisma.supplierItemAlias.findMany.mockResolvedValue([])
  prisma.inventoryItem.findMany.mockResolvedValue([
    {
      id: 'i1',
      name: 'ZZZ TEST ITEM',
      unit: 'LITRE',
      densityGramsPerMl: null,
      weightPerUnitGrams: null,
      countingUnit: null,
      orderingUnit: null,
    },
  ])
  prisma.purchaseOrder.findMany.mockResolvedValue([])
  mkdir.mockResolvedValue(undefined)
  writeFile.mockResolvedValue(undefined)
})

describe('POST /api/admin/supplier-invoices/import', () => {
  it('returns 422 JSON with detail when PDF extraction fails and writes no file', async () => {
    extractPdfText.mockRejectedValue(new Error('PDF TEXT EXTRACTION FAILED: worker missing'))

    const res = await POST(
      postReq({ venueId: 'v1', supplierId: 's1', fileBase64: pdfBase64, fileName: 'invoice.pdf' }),
    )
    const body = await res.json()

    expect(res.status).toBe(422)
    expect(body).toEqual({
      error: 'COULD NOT READ THE PDF',
      detail: 'PDF TEXT EXTRACTION FAILED: worker missing',
    })
    expect(writeFile).not.toHaveBeenCalled()
  })

  it('returns 422 JSON with detail for a non-PDF upload and writes no file', async () => {
    const res = await POST(
      postReq({
        venueId: 'v1',
        supplierId: 's1',
        fileBase64: Buffer.from('hello').toString('base64'),
        fileName: 'not.pdf',
      }),
    )
    const body = await res.json()

    expect(res.status).toBe(422)
    expect(body).toEqual({ error: 'COULD NOT READ THE PDF', detail: 'NOT A PDF FILE' })
    expect(extractPdfText).not.toHaveBeenCalled()
    expect(writeFile).not.toHaveBeenCalled()
  })

  it('extracts before writing the uploaded PDF and returns a preview', async () => {
    extractPdfText.mockResolvedValue({ text: bidfoodText, pages: 1 })

    const res = await POST(
      postReq({ venueId: 'v1', supplierId: 's1', fileBase64: pdfBase64, fileName: 'invoice.pdf' }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.fileUrl).toMatch(/^\/api\/upload\/invoice-.*\.pdf$/)
    expect(extractPdfText.mock.invocationCallOrder[0]).toBeLessThan(
      writeFile.mock.invocationCallOrder[0],
    )
    expect(body.issues).toEqual([])
    expect(body.header).toEqual({
      invoiceNumber: '111886303',
      invoiceDate: '2026-12-04',
      subtotal: 1712.54,
      gst: 256.88,
      total: 1969.42,
    })
  })

  it('returns the eight Bidfood lines with pack conversion metadata', async () => {
    const res = await POST(
      postReq({ venueId: 'v1', supplierId: 's1', templateId: 't1', text: bidfoodText }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.lines).toHaveLength(8)

    const first = body.lines[0]
    expect(first).toMatchObject({
      supplierSku: '29208',
      description: 'BEER HEINEKEN BOT HEINEKEN 24X330ML',
      qty: 4,
      unit: 'CTN',
      unitPrice: 45.06,
      lineTotal: 180.24,
      match: { inventoryItemId: 'i1', status: 'MATCHED', reason: 'SKU' },
    })
    expect(first.conversion).toMatchObject({
      container: 'MULTI',
      assumed: false,
      units: 96,
      volumeMl: 31680,
      itemQty: { qty: 31.68, unit: 'LITRE' },
      label: '4 CTN × 24X330ML = 96 BOT · 31.68 L',
    })

    const unmatched = body.lines[6]
    expect(unmatched).toMatchObject({
      supplierSku: '104640',
      qty: 1,
      unit: 'BOT',
    })
    expect(unmatched.conversion).toMatchObject({
      container: 'SINGLE',
      units: 1,
      volumeMl: 1000,
      itemQty: null,
      label: '1 BOT × 6X1L = 1 L',
    })
  })

  it('returns 422 when the uploaded PDF has no extractable text', async () => {
    extractPdfText.mockResolvedValue({ text: '', pages: 1 })

    const res = await POST(
      postReq({ venueId: 'v1', supplierId: 's1', fileBase64: pdfBase64, fileName: 'scan.pdf' }),
    )
    const body = await res.json()

    expect(res.status).toBe(422)
    expect(body).toEqual({ error: 'COULD NOT READ THE PDF', detail: 'NO TEXT WAS FOUND IN THE PDF' })
    expect(writeFile).not.toHaveBeenCalled()
  })

  it('does not write the upload when no active template is found (409)', async () => {
    extractPdfText.mockResolvedValue({ text: bidfoodText, pages: 1 })
    prisma.supplierInvoiceTemplate.findFirst.mockResolvedValue(null)

    const res = await POST(
      postReq({ venueId: 'v1', supplierId: 's1', fileBase64: pdfBase64, fileName: 'invoice.pdf' }),
    )
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body).toEqual({ error: 'NO ACTIVE TEMPLATE', supplierId: 's1' })
    expect(extractPdfText).toHaveBeenCalledTimes(1)
    expect(mkdir).not.toHaveBeenCalled()
    expect(writeFile).not.toHaveBeenCalled()
  })
})
