// Shared supplier-invoice commit path for #231.
//
// Extracted behaviour-preserving from the manual import/commit route so the
// manual upload and the approved automation apply write an invoice the same way.
// It writes `SupplierInvoice` + `SupplierInvoiceLine` and learns supplier item
// codes/aliases; it never touches inventory quantities or stock prices.
import { prisma } from '@hospo-ops/db'
import type { Prisma } from '@hospo-ops/db'
import { compareLineToPurchaseOrder, normaliseInvoiceText } from '@/lib/invoice-match'
import { invoiceTotals, lineTotals, round2, toFiniteNumber } from '@/lib/purchasing-api'

export interface InvoiceCommitLine {
  inventoryItemId?: string | null
  supplierSku?: string | null
  description?: unknown
  qty?: unknown
  uomId?: string | null
  unitPrice?: unknown
  purchaseOrderLineId?: string | null
  match?: { inventoryItemId?: string | null }
  poLine?: { id?: string | null } | null
}

export interface InvoiceCommitHeader {
  invoiceNumber?: string
  number?: string
  invoiceDate?: string | null
  dueDate?: string | null
  currency?: string | null
  notes?: string | null
}

export interface SupplierInvoiceCommitInput {
  venueId: string
  supplierId?: string | null
  purchaseOrderId?: string | null
  fileUrl?: string | null
  header?: InvoiceCommitHeader | null
  lines?: InvoiceCommitLine[]
  confirmAliases?: boolean
  confirmItemCodes?: boolean
}

export interface SupplierInvoiceCommitSummary {
  created: number
  matched: number
  unmatched: number
  variance: number
  aliases: number
  itemCodes: number
}

export type SupplierInvoiceCommitResult =
  | { ok: true; invoice: unknown; summary: SupplierInvoiceCommitSummary }
  | { ok: false; status: 400 | 404 | 409; error: string; invoiceId?: string }

type CommitClient = Prisma.TransactionClient

/**
 * Creates one supplier invoice from a reviewed line set.
 *
 * Pass `options.tx` to join an existing transaction (automation apply); without
 * it the write runs in its own `prisma.$transaction`, exactly like the manual
 * import route did before the extraction.
 */
export async function commitSupplierInvoice(
  input: SupplierInvoiceCommitInput,
  options: { tx?: CommitClient } = {},
): Promise<SupplierInvoiceCommitResult> {
  if (!input.supplierId) {
    return { ok: false, status: 400, error: 'supplierId is required' }
  }

  const client: CommitClient = options.tx ?? prisma
  const supplier = await client.supplier.findFirst({
    where: { id: input.supplierId, venueId: input.venueId, deletedAt: null },
    select: { id: true },
  })
  if (!supplier) {
    return { ok: false, status: 404, error: 'Supplier not found for this venue' }
  }

  const number = String(input.header?.invoiceNumber ?? input.header?.number ?? '').trim()
  if (!number) {
    return { ok: false, status: 400, error: 'Invoice number is required' }
  }

  const existingInvoice = await client.supplierInvoice.findFirst({
    where: { venueId: input.venueId, supplierId: supplier.id, number },
    select: { id: true },
  })
  if (existingInvoice) {
    return {
      ok: false,
      status: 409,
      error: 'INVOICE NUMBER ALREADY EXISTS',
      invoiceId: existingInvoice.id,
    }
  }

  const rawLines = Array.isArray(input.lines) ? input.lines : []

  const inventoryIds = [
    ...new Set(
      rawLines
        .map((line) => line.inventoryItemId || line.match?.inventoryItemId)
        .filter((id): id is string => !!id),
    ),
  ]
  if (inventoryIds.length > 0) {
    const items = await client.inventoryItem.findMany({
      where: { id: { in: inventoryIds }, venueId: input.venueId, deletedAt: null },
      select: { id: true },
    })
    const found = new Set(items.map((item) => item.id))
    const missing = inventoryIds.filter((id) => !found.has(id))
    if (missing.length > 0) {
      return { ok: false, status: 400, error: 'An inventory item does not belong to this venue' }
    }
  }

  let purchaseOrderId: string | null = null
  let poLines: { id: string; inventoryItemId: string | null; description: string; qty: number; unitPrice: number }[] = []
  if (input.purchaseOrderId) {
    const po = await client.purchaseOrder.findFirst({
      where: {
        id: input.purchaseOrderId,
        venueId: input.venueId,
        supplierId: supplier.id,
        deletedAt: null,
      },
      include: { lines: { where: { deletedAt: null } } },
    })
    if (!po) {
      return { ok: false, status: 400, error: 'Purchase order not found for this supplier' }
    }
    purchaseOrderId = po.id
    poLines = po.lines.map((line) => ({
      id: line.id,
      inventoryItemId: line.inventoryItemId,
      description: line.description,
      qty: line.qty,
      unitPrice: line.unitPrice,
    }))
  }
  const poLineById = new Map(poLines.map((line) => [line.id, line]))

  const lineData = rawLines.map((line) => {
    const inventoryItemId = line.inventoryItemId || line.match?.inventoryItemId || null
    const qty = toFiniteNumber(line.qty) ?? 0
    const unitPrice = toFiniteNumber(line.unitPrice) ?? 0
    const description = String(line.description ?? '').trim()

    let purchaseOrderLineId = line.purchaseOrderLineId || line.poLine?.id || null
    if (!purchaseOrderLineId && inventoryItemId && poLines.length > 0) {
      const byItem = poLines.find((candidate) => candidate.inventoryItemId === inventoryItemId)
      if (byItem) purchaseOrderLineId = byItem.id
    }
    let matchStatus: 'UNMATCHED' | 'MATCHED' | 'VARIANCE' = inventoryItemId ? 'MATCHED' : 'UNMATCHED'
    if (purchaseOrderLineId && poLineById.has(purchaseOrderLineId)) {
      const poLine = poLineById.get(purchaseOrderLineId) as (typeof poLines)[number]
      const comparison = compareLineToPurchaseOrder(
        { qty, unitPrice },
        { qty: poLine.qty, unitPrice: poLine.unitPrice },
      )
      if (comparison.status === 'VARIANCE') matchStatus = 'VARIANCE'
    } else {
      purchaseOrderLineId = null
    }

    return {
      inventoryItemId,
      supplierSku: line.supplierSku || null,
      description,
      qty,
      uomId: line.uomId || null,
      unitPrice,
      lineTotal: lineTotals({ qty, unitPrice }),
      matchStatus,
      purchaseOrderLineId,
    }
  })

  const totals = invoiceTotals(lineData)

  let status: 'DRAFT' | 'PENDING_MATCH' | 'MATCHED' | 'VARIANCE' = 'MATCHED'
  if (lineData.length === 0) status = 'DRAFT'
  else if (lineData.some((line) => line.matchStatus === 'VARIANCE')) status = 'VARIANCE'
  else if (!lineData.every((line) => line.matchStatus === 'MATCHED')) status = 'PENDING_MATCH'

  const confirmAliases = input.confirmAliases !== false
  const confirmItemCodes = input.confirmItemCodes !== false
  const summary: SupplierInvoiceCommitSummary = {
    created: 1,
    matched: 0,
    unmatched: 0,
    variance: 0,
    aliases: 0,
    itemCodes: 0,
  }

  const write = async (tx: CommitClient) => {
    const created = await tx.supplierInvoice.create({
      data: {
        venueId: input.venueId,
        supplierId: supplier.id,
        number,
        invoiceDate: input.header?.invoiceDate ? new Date(input.header.invoiceDate) : null,
        dueDate: input.header?.dueDate ? new Date(input.header.dueDate) : null,
        status,
        currency: input.header?.currency || 'NZD',
        fileUrl: input.fileUrl ?? null,
        purchaseOrderId,
        notes: input.header?.notes ?? null,
        subtotal: round2(totals.subtotal),
        gst: round2(totals.gst),
        total: round2(totals.total),
        lines: { create: lineData },
      },
    })

    for (const line of lineData) {
      if (line.matchStatus === 'MATCHED') summary.matched++
      else if (line.matchStatus === 'VARIANCE') summary.variance++
      else summary.unmatched++

      if (!line.inventoryItemId) continue

      if (confirmItemCodes && line.supplierSku) {
        await tx.supplierItemCode.upsert({
          where: {
            supplierId_inventoryItemId: { supplierId: supplier.id, inventoryItemId: line.inventoryItemId },
          },
          update: { supplierSku: line.supplierSku, deletedAt: null },
          create: {
            supplierId: supplier.id,
            inventoryItemId: line.inventoryItemId,
            supplierSku: line.supplierSku,
          },
        })
        summary.itemCodes++
      }

      if (confirmAliases) {
        const key = normaliseInvoiceText(line.description)
        if (key) {
          await tx.supplierItemAlias.upsert({
            where: { supplierId_normalisedTextKey: { supplierId: supplier.id, normalisedTextKey: key } },
            update: { inventoryItemId: line.inventoryItemId, source: 'IMPORT', deletedAt: null },
            create: {
              supplierId: supplier.id,
              normalisedTextKey: key,
              inventoryItemId: line.inventoryItemId,
              source: 'IMPORT',
            },
          })
          summary.aliases++
        }
      }
    }

    const full = await tx.supplierInvoice.findUnique({
      where: { id: created.id },
      include: {
        supplier: { select: { id: true, name: true } },
        lines: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' } },
      },
    })
    return full ?? created
  }

  const invoice = options.tx ? await write(options.tx) : await prisma.$transaction(write)

  return { ok: true, invoice, summary }
}
