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
    automationChangeSet: { findFirst: vi.fn(), update: vi.fn() },
    automationChange: { update: vi.fn() },
    automationAuditEvent: { create: vi.fn() },
    automationRecordClaim: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    supplierInvoice: { findFirst: vi.fn() },
    $transaction: vi.fn(),
  }
  return { prisma, tx }
})

vi.mock('@hospo-ops/db', () => ({ prisma }))

import { applyApprovedChangeSet } from './apply.server'

const AFTER = {
  supplierId: 'sup1',
  number: 'INV-42',
  invoiceDate: '2026-11-30T00:00:00.000Z',
  dueDate: null,
  currency: 'NZD',
  fileUrl: null,
  purchaseOrderId: null,
  notes: null,
  subtotal: 20,
  gst: 3,
  total: 23,
  lines: [
    {
      inventoryItemId: null,
      supplierSku: null,
      description: 'FLOUR 25KG',
      qty: 2,
      uomId: null,
      unitPrice: 10,
      lineTotal: 20,
      matchStatus: 'UNMATCHED',
      purchaseOrderLineId: null,
    },
  ],
}

const MULTI_AFTER = {
  ...AFTER,
  subtotal: 27,
  gst: 4.05,
  total: 31.05,
  lines: [
    ...AFTER.lines,
    {
      ...AFTER.lines[0],
      description: 'SUGAR 1KG',
      qty: 1,
      unitPrice: 3,
      lineTotal: 3,
    },
    {
      ...AFTER.lines[0],
      description: 'SALT 1KG',
      qty: 4,
      unitPrice: 1,
      lineTotal: 4,
    },
  ],
}

const CHANGE = {
  id: 'ch1',
  changeSetId: 'cs1',
  parentChangeId: null,
  targetKind: 'SUPPLIER_INVOICE',
  targetRecordId: null,
  externalKey: 'invoice:SUP1:INV-42',
  action: 'CREATE',
  status: 'APPROVED',
  afterJson: AFTER,
}

const VERIFIED = {
  id: 'inv1',
  venueId: 'v1',
  supplierId: 'sup1',
  number: 'INV-42',
  invoiceDate: new Date('2026-11-30T00:00:00.000Z'),
  dueDate: null,
  currency: 'NZD',
  fileUrl: null,
  purchaseOrderId: null,
  notes: null,
  subtotal: 20,
  gst: 3,
  total: 23,
  lines: [
    {
      inventoryItemId: null,
      supplierSku: null,
      description: 'FLOUR 25KG',
      qty: 2,
      uomId: null,
      unitPrice: 10,
      lineTotal: 20,
      matchStatus: 'UNMATCHED',
      purchaseOrderLineId: null,
      deletedAt: null,
    },
  ],
}

function readLine(overrides: Record<string, unknown> = {}) {
  return { ...VERIFIED.lines[0], ...overrides, deletedAt: null }
}

const MULTI_VERIFIED_REVERSED = {
  ...VERIFIED,
  subtotal: 27,
  gst: 4.05,
  total: 31.05,
  // Same transaction timestamp on every row, returned in a different order.
  lines: [
    readLine({ description: 'SALT 1KG', qty: 4, unitPrice: 1, lineTotal: 4 }),
    readLine(),
    readLine({ description: 'SUGAR 1KG', qty: 1, unitPrice: 3, lineTotal: 3 }),
  ],
}

const OTHER_CHANGE = {
  ...CHANGE,
  id: 'ch2',
  externalKey: 'invoice:SUP1:INV-43',
  afterJson: { ...AFTER, number: 'INV-43' },
}
const OTHER_VERIFIED = { ...VERIFIED, id: 'inv2', number: 'INV-43' }

function changeSet(overrides: Record<string, unknown> = {}) {
  return { id: 'cs1', venueId: 'v1', status: 'APPROVED', changes: [CHANGE], ...overrides }
}

function changeUpdates() {
  return prisma.automationChange.update.mock.calls.map(
    (call) => call[0] as { where: { id: string }; data: Record<string, unknown> },
  )
}

function auditActions() {
  return prisma.automationAuditEvent.create.mock.calls.map(
    (call) => (call[0] as { data: { action: string } }).data.action,
  )
}

beforeEach(() => {
  vi.resetAllMocks()
  prisma.automationChangeSet.findFirst.mockResolvedValue(changeSet())
  prisma.automationChangeSet.update.mockResolvedValue({})
  prisma.automationChange.update.mockResolvedValue({})
  prisma.automationAuditEvent.create.mockResolvedValue({})
  prisma.automationRecordClaim.findMany.mockResolvedValue([])
  prisma.automationRecordClaim.findUnique.mockResolvedValue(null)
  prisma.automationRecordClaim.create.mockResolvedValue({})
  prisma.automationRecordClaim.update.mockResolvedValue({})
  prisma.automationRecordClaim.updateMany.mockResolvedValue({ count: 1 })
  prisma.supplierInvoice.findFirst.mockResolvedValue(null)
  prisma.$transaction.mockImplementation(async (fn: (client: typeof tx) => unknown) => fn(tx))
  tx.supplier.findFirst.mockResolvedValue({ id: 'sup1' })
  tx.supplierInvoice.findFirst.mockResolvedValue(null)
  tx.inventoryItem.findMany.mockResolvedValue([])
  tx.supplierInvoice.create.mockResolvedValue({ id: 'inv1' })
  tx.supplierInvoice.findUnique.mockResolvedValue(VERIFIED)
  tx.supplierItemCode.upsert.mockResolvedValue({})
  tx.supplierItemAlias.upsert.mockResolvedValue({})
})

describe('applyApprovedChangeSet', () => {
  it('writes the approved invoice in one transaction, re-reads and verifies it', async () => {
    prisma.supplierInvoice.findFirst
      .mockResolvedValueOnce(null) // pre-check
      .mockResolvedValueOnce(VERIFIED) // re-read for verification

    const outcome = await applyApprovedChangeSet({ venueId: 'v1', changeSetId: 'cs1', actorId: 'u1' })

    expect(outcome).toMatchObject({ ok: true, code: 'APPLIED', status: 'APPLIED' })
    expect(outcome.results).toEqual([
      expect.objectContaining({
        changeId: 'ch1',
        status: 'APPLIED',
        verified: true,
        invoiceId: 'inv1',
      }),
    ])
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(tx.supplierInvoice.create).toHaveBeenCalledTimes(1)
    expect(changeUpdates()[0]).toMatchObject({
      where: { id: 'ch1' },
      data: { status: 'APPLIED' },
    })
    expect(changeUpdates()[0].data.appliedAt).toBeInstanceOf(Date)
    expect(auditActions()).toEqual(
      expect.arrayContaining(['RECORD_CLAIMED', 'CHANGE_APPLIED', 'CHANGE_SET_APPLIED']),
    )
    expect(prisma.automationRecordClaim.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v1', lockKey: 'invoice:SUP1:INV-42' } }),
    )
    expect(prisma.automationChangeSet.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'APPLIED' }) }),
    )
  })

  it('threads pricesIncludeTax from the approved after-state into the commit and verification', async () => {
    const inclusiveAfter = {
      ...AFTER,
      pricesIncludeTax: true,
      subtotal: 17.39,
      gst: 2.61,
      total: 20,
    }
    const inclusiveVerified = {
      ...VERIFIED,
      pricesIncludeTax: true,
      subtotal: 17.39,
      gst: 2.61,
      total: 20,
    }
    prisma.automationChangeSet.findFirst.mockResolvedValue(
      changeSet({ changes: [{ ...CHANGE, afterJson: inclusiveAfter }] }),
    )
    prisma.supplierInvoice.findFirst
      .mockResolvedValueOnce(null) // pre-check
      .mockResolvedValueOnce(inclusiveVerified) // re-read for verification

    const outcome = await applyApprovedChangeSet({ venueId: 'v1', changeSetId: 'cs1', actorId: 'u1' })

    expect(outcome).toMatchObject({ ok: true, code: 'APPLIED', status: 'APPLIED' })
    expect(outcome.results[0]).toMatchObject({ status: 'APPLIED', verified: true })
    expect(tx.supplierInvoice.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          pricesIncludeTax: true,
          subtotal: 17.39,
          gst: 2.61,
          total: 20,
        }),
      }),
    )
  })

  it('defaults an older change set without pricesIncludeTax to exclusive totals', async () => {
    prisma.supplierInvoice.findFirst
      .mockResolvedValueOnce(null) // pre-check
      .mockResolvedValueOnce(VERIFIED) // re-read for verification

    const outcome = await applyApprovedChangeSet({ venueId: 'v1', changeSetId: 'cs1', actorId: 'u1' })

    expect(outcome).toMatchObject({ ok: true, code: 'APPLIED', status: 'APPLIED' })
    expect(tx.supplierInvoice.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          pricesIncludeTax: false,
          subtotal: 20,
          gst: 3,
          total: 23,
        }),
      }),
    )
  })

  it('verifies a multi-line invoice when the re-read lines come back in another order', async () => {
    prisma.automationChangeSet.findFirst.mockResolvedValue(
      changeSet({ changes: [{ ...CHANGE, afterJson: MULTI_AFTER }] }),
    )
    prisma.supplierInvoice.findFirst
      .mockResolvedValueOnce(null) // pre-check
      .mockResolvedValueOnce(MULTI_VERIFIED_REVERSED) // re-read, database order

    const outcome = await applyApprovedChangeSet({ venueId: 'v1', changeSetId: 'cs1', actorId: 'u1' })

    expect(outcome).toMatchObject({ ok: true, code: 'APPLIED', status: 'APPLIED' })
    expect(outcome.results[0]).toMatchObject({
      changeId: 'ch1',
      status: 'APPLIED',
      verified: true,
      invoiceId: 'inv1',
    })
    expect(changeUpdates()[0]).toMatchObject({ data: { status: 'APPLIED' } })
    expect(auditActions()).toContain('CHANGE_SET_APPLIED')
  })

  it('continues other invoice groups after one group fails', async () => {
    prisma.automationChangeSet.findFirst.mockResolvedValue(
      changeSet({ changes: [CHANGE, OTHER_CHANGE] }),
    )
    prisma.supplierInvoice.findFirst
      .mockResolvedValueOnce({ ...VERIFIED, total: 99 }) // ch1 already exists and mismatches
      .mockResolvedValueOnce(null) // ch2 pre-check
      .mockResolvedValueOnce(OTHER_VERIFIED) // ch2 re-read

    const outcome = await applyApprovedChangeSet({ venueId: 'v1', changeSetId: 'cs1', actorId: 'u1' })

    expect(outcome).toMatchObject({ ok: true, status: 'FAILED' })
    expect(outcome.results).toEqual([
      expect.objectContaining({
        changeId: 'ch1',
        status: 'FAILED',
        error: 'INVOICE NUMBER ALREADY EXISTS',
      }),
      expect.objectContaining({
        changeId: 'ch2',
        status: 'APPLIED',
        verified: true,
        invoiceId: 'inv2',
      }),
    ])
    expect(tx.supplierInvoice.create).toHaveBeenCalledTimes(1)
    expect(changeUpdates()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ where: { id: 'ch1' }, data: { status: 'FAILED' } }),
        expect.objectContaining({ where: { id: 'ch2' }, data: expect.objectContaining({ status: 'APPLIED' }) }),
      ]),
    )
    expect(auditActions()).toEqual(
      expect.arrayContaining(['CHANGE_VERIFY_FAILED', 'CHANGE_APPLIED', 'CHANGE_SET_APPLY_FAILED']),
    )
    expect(prisma.automationChangeSet.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) }),
    )
  })

  it('is a no-op on a second apply of a settled set', async () => {
    prisma.automationChangeSet.findFirst.mockResolvedValue(changeSet({ status: 'APPLIED', changes: [] }))

    const outcome = await applyApprovedChangeSet({ venueId: 'v1', changeSetId: 'cs1', actorId: 'u1' })

    expect(outcome).toMatchObject({ ok: true, code: 'ALREADY_APPLIED', status: 'APPLIED', results: [] })
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.automationChange.update).not.toHaveBeenCalled()
    expect(prisma.supplierInvoice.findFirst).not.toHaveBeenCalled()
  })

  it('adopts an invoice already written by an earlier attempt when it matches', async () => {
    prisma.supplierInvoice.findFirst.mockResolvedValue(VERIFIED)

    const outcome = await applyApprovedChangeSet({ venueId: 'v1', changeSetId: 'cs1', actorId: 'u1' })

    expect(outcome.results).toEqual([
      expect.objectContaining({ status: 'APPLIED', verified: true, idempotent: true, invoiceId: 'inv1' }),
    ])
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(changeUpdates()[0]).toMatchObject({ data: { status: 'APPLIED' } })
  })

  it('fails an existing invoice that does not match the approved state', async () => {
    prisma.supplierInvoice.findFirst.mockResolvedValue({ ...VERIFIED, total: 99 })

    const outcome = await applyApprovedChangeSet({ venueId: 'v1', changeSetId: 'cs1', actorId: 'u1' })

    expect(outcome).toMatchObject({ ok: true, status: 'FAILED' })
    expect(outcome.results[0]).toMatchObject({
      status: 'FAILED',
      verified: false,
      error: 'INVOICE NUMBER ALREADY EXISTS',
    })
    expect(outcome.results[0].mismatches).toContain('TOTAL')
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(changeUpdates()[0]).toMatchObject({ data: { status: 'FAILED' } })
  })

  it('never adopts a soft-deleted invoice with the same number', async () => {
    prisma.supplierInvoice.findFirst.mockResolvedValue({ ...VERIFIED, deletedAt: new Date() })

    const outcome = await applyApprovedChangeSet({ venueId: 'v1', changeSetId: 'cs1', actorId: 'u1' })

    expect(outcome).toMatchObject({ ok: true, status: 'FAILED' })
    expect(outcome.results[0]).toMatchObject({
      status: 'FAILED',
      verified: false,
      error: 'INVOICE NUMBER ALREADY EXISTS',
    })
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(changeUpdates()[0]).toMatchObject({ data: { status: 'FAILED' } })
  })

  it('does not retry a verification mismatch and leaves the change FAILED', async () => {
    prisma.supplierInvoice.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...VERIFIED, total: 99 })

    const outcome = await applyApprovedChangeSet({ venueId: 'v1', changeSetId: 'cs1', actorId: 'u1' })

    expect(outcome).toMatchObject({ ok: true, status: 'FAILED' })
    expect(outcome.results[0]).toMatchObject({
      status: 'FAILED',
      verified: false,
      error: 'VERIFICATION FAILED',
    })
    expect(outcome.results[0].mismatches).toContain('TOTAL')
    expect(tx.supplierInvoice.create).toHaveBeenCalledTimes(1)
    expect(changeUpdates()[0]).toMatchObject({ data: { status: 'FAILED' } })
    expect(auditActions()).toContain('CHANGE_VERIFY_FAILED')
  })

  it('adopts the winner when the unique invoice number loses a race', async () => {
    tx.supplierInvoice.create.mockRejectedValue({ code: 'P2002' })
    prisma.supplierInvoice.findFirst
      .mockResolvedValueOnce(null) // pre-check
      .mockResolvedValueOnce(VERIFIED) // race re-read

    const outcome = await applyApprovedChangeSet({ venueId: 'v1', changeSetId: 'cs1', actorId: 'u1' })

    expect(outcome).toMatchObject({ ok: true, code: 'APPLIED', status: 'APPLIED' })
    expect(outcome.results[0]).toMatchObject({
      status: 'APPLIED',
      verified: true,
      idempotent: true,
      invoiceId: 'inv1',
    })
    expect(tx.supplierInvoice.create).toHaveBeenCalledTimes(1)
  })

  it('rolls back a thrown write and reports the failure once', async () => {
    tx.supplierInvoice.create.mockRejectedValue(new Error('DB DOWN'))

    const outcome = await applyApprovedChangeSet({ venueId: 'v1', changeSetId: 'cs1', actorId: 'u1' })

    expect(outcome).toMatchObject({ ok: true, status: 'FAILED' })
    expect(outcome.results[0]).toMatchObject({ status: 'FAILED', error: 'WRITE_FAILED' })
    expect(tx.supplierInvoice.create).toHaveBeenCalledTimes(1)
    expect(prisma.supplierInvoice.findFirst).toHaveBeenCalledTimes(1) // pre-check only
    expect(changeUpdates()[0]).toMatchObject({ data: { status: 'FAILED' } })
    expect(auditActions()).toContain('CHANGE_FAILED')
  })

  it('blocks before writing when another holder has the record claimed', async () => {
    prisma.automationRecordClaim.findMany.mockResolvedValue([
      {
        lockKey: 'invoice:SUP1:INV-42',
        acquiredById: 'u2',
        acquiredAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
        releasedAt: null,
        deletedAt: null,
      },
    ])

    const outcome = await applyApprovedChangeSet({ venueId: 'v1', changeSetId: 'cs1', actorId: 'u1' })

    expect(outcome).toMatchObject({
      ok: false,
      code: 'RECORD_CLAIMED',
      conflicts: ['invoice:SUP1:INV-42'],
    })
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.automationChange.update).not.toHaveBeenCalled()
    expect(prisma.automationChangeSet.update).not.toHaveBeenCalled()
  })

  it('never applies a set that is not approved', async () => {
    prisma.automationChangeSet.findFirst.mockResolvedValue(changeSet({ status: 'PENDING_APPROVAL' }))

    const outcome = await applyApprovedChangeSet({ venueId: 'v1', changeSetId: 'cs1', actorId: 'u1' })

    expect(outcome).toMatchObject({ ok: false, code: 'NOT_APPROVED' })
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('reports a set with no approved changes', async () => {
    prisma.automationChangeSet.findFirst.mockResolvedValue(
      changeSet({ changes: [{ ...CHANGE, status: 'PENDING' }] }),
    )

    const outcome = await applyApprovedChangeSet({ venueId: 'v1', changeSetId: 'cs1', actorId: 'u1' })

    expect(outcome).toMatchObject({ ok: false, code: 'NOTHING_APPROVED' })
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('fails an approved change kind this slice cannot write', async () => {
    prisma.automationChangeSet.findFirst.mockResolvedValue(
      changeSet({ changes: [{ ...CHANGE, targetKind: 'INVENTORY_PRICE', action: 'ADJUST' }] }),
    )

    const outcome = await applyApprovedChangeSet({ venueId: 'v1', changeSetId: 'cs1', actorId: 'u1' })

    expect(outcome).toMatchObject({ ok: true, status: 'FAILED' })
    expect(outcome.results[0]).toMatchObject({ status: 'FAILED', error: 'UNSUPPORTED_CHANGE' })
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(changeUpdates()[0]).toMatchObject({ data: { status: 'FAILED' } })
  })

  it('404s a change set outside the venue', async () => {
    prisma.automationChangeSet.findFirst.mockResolvedValue(null)

    const outcome = await applyApprovedChangeSet({ venueId: 'v1', changeSetId: 'cs1', actorId: 'u1' })

    expect(outcome).toMatchObject({ ok: false, code: 'NOT_FOUND' })
    expect(prisma.automationChangeSet.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'cs1', venueId: 'v1', deletedAt: null } }),
    )
  })
})
