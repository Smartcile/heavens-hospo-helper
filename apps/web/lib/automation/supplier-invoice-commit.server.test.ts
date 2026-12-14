import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma, tx } = vi.hoisted(() => {
  const tx = {
    supplier: { findFirst: vi.fn() },
    supplierInvoice: { findFirst: vi.fn(), create: vi.fn(), findUnique: vi.fn() },
    inventoryItem: { findMany: vi.fn(), create: vi.fn() },
    purchaseOrder: { findFirst: vi.fn() },
    supplierItemCode: { upsert: vi.fn() },
    supplierItemAlias: { upsert: vi.fn() },
  }
  const prisma = {
    supplier: { findFirst: vi.fn() },
    supplierInvoice: { findFirst: vi.fn(), create: vi.fn(), findUnique: vi.fn() },
    inventoryItem: { findMany: vi.fn(), create: vi.fn() },
    purchaseOrder: { findFirst: vi.fn() },
    supplierItemCode: { upsert: vi.fn() },
    supplierItemAlias: { upsert: vi.fn() },
    $transaction: vi.fn(),
  }
  return { prisma, tx }
})

vi.mock('@hospo-ops/db', () => ({ prisma }))

import type { Prisma } from '@hospo-ops/db'
import { commitSupplierInvoice } from './supplier-invoice-commit.server'

const HEADER = { invoiceNumber: 'INV-1', invoiceDate: '2026-11-01' }

beforeEach(() => {
  vi.resetAllMocks()
  prisma.$transaction.mockImplementation(async (fn: (client: typeof tx) => unknown) => fn(tx))
  prisma.supplier.findFirst.mockResolvedValue({ id: 's1' })
  prisma.supplierInvoice.findFirst.mockResolvedValue(null)
  prisma.inventoryItem.findMany.mockResolvedValue([{ id: 'i1' }])
  prisma.supplierInvoice.create.mockResolvedValue({ id: 'inv1' })
  prisma.supplierInvoice.findUnique.mockResolvedValue({ id: 'inv1', number: 'INV-1', lines: [] })
  prisma.supplierItemCode.upsert.mockResolvedValue({})
  prisma.supplierItemAlias.upsert.mockResolvedValue({})
  tx.supplier.findFirst.mockResolvedValue({ id: 's1' })
  tx.supplierInvoice.findFirst.mockResolvedValue(null)
  tx.inventoryItem.findMany.mockResolvedValue([{ id: 'i1' }])
  tx.supplierInvoice.create.mockResolvedValue({ id: 'inv1' })
  tx.supplierInvoice.findUnique.mockResolvedValue({ id: 'inv1', number: 'INV-1', lines: [] })
  tx.supplierItemCode.upsert.mockResolvedValue({})
  tx.supplierItemAlias.upsert.mockResolvedValue({})
})

describe('commitSupplierInvoice', () => {
  it('creates one invoice, derives match statuses and never writes inventory', async () => {
    const result = await commitSupplierInvoice({
      venueId: 'v1',
      supplierId: 's1',
      header: HEADER,
      lines: [
        { inventoryItemId: 'i1', supplierSku: 'SKU1', description: 'APPLES', qty: 1, unitPrice: 2 },
        { description: 'MYSTERY THING', qty: 2, unitPrice: 3 },
      ],
    })

    expect(result.ok).toBe(true)
    expect(result.ok ? result.summary : null).toMatchObject({
      created: 1,
      matched: 1,
      unmatched: 1,
      variance: 0,
      aliases: 1,
      itemCodes: 1,
    })

    const create = tx.supplierInvoice.create.mock.calls[0][0] as {
      data: { status: string; total: number; lines: { create: Record<string, unknown>[] } }
    }
    expect(create.data.status).toBe('PENDING_MATCH')
    expect(create.data.lines.create[1]).toMatchObject({
      inventoryItemId: null,
      matchStatus: 'UNMATCHED',
    })
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled()
    expect(tx.inventoryItem.create).not.toHaveBeenCalled()
  })

  it('returns 409 for a duplicate number before any write', async () => {
    prisma.supplierInvoice.findFirst.mockResolvedValue({ id: 'existing' })

    const result = await commitSupplierInvoice({ venueId: 'v1', supplierId: 's1', header: HEADER, lines: [] })

    expect(result).toEqual({
      ok: false,
      status: 409,
      error: 'INVOICE NUMBER ALREADY EXISTS',
      invoiceId: 'existing',
    })
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.supplierInvoice.create).not.toHaveBeenCalled()
  })

  it('joins a caller transaction when one is passed', async () => {
    tx.supplier.findFirst.mockResolvedValue({ id: 's1' })
    tx.supplierInvoice.findFirst.mockResolvedValue(null)
    tx.inventoryItem.findMany.mockResolvedValue([])
    tx.supplierInvoice.create.mockResolvedValue({ id: 'inv1' })
    tx.supplierInvoice.findUnique.mockResolvedValue({ id: 'inv1', number: 'INV-1', lines: [] })

    const result = await commitSupplierInvoice(
      { venueId: 'v1', supplierId: 's1', header: HEADER, lines: [] },
      { tx: tx as unknown as Prisma.TransactionClient },
    )

    expect(result.ok).toBe(true)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(tx.supplierInvoice.create).toHaveBeenCalledTimes(1)
    expect(tx.supplierInvoice.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'inv1' } }),
    )
  })
})
