import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import type { Prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import {
  deriveReceivedDate,
  invoiceTotals,
  lineTotals,
  resolvePurchasingVenue,
  round2,
} from '@/lib/purchasing-api'
import {
  INVOICE_STATUSES,
  allowedStatusTransitions,
  deriveInvoiceStatus,
  deriveLineMatchStatus,
  isInvoiceLocked,
  isManualInvoiceStatus,
  parseInvoiceDate,
  validateInvoiceLines,
  type InvoiceLineMatchStatus,
  type SupplierInvoiceStatus,
  type ValidatedInvoiceLineInput,
} from '@/lib/invoice-status'

interface Params {
  params: { id: string }
}

const MAX_NOTES_LENGTH = 2000
const MAX_CURRENCY_LENGTH = 16

const UOM_SELECT = { id: true, name: true, baseUnit: true, conversionRatio: true, kind: true } as const

async function loadInvoice(id: string, venueId: string) {
  return prisma.supplierInvoice.findFirst({
    where: { id, venueId, deletedAt: null },
    include: {
      supplier: { select: { id: true, name: true } },
      lines: {
        where: { deletedAt: null },
        orderBy: { createdAt: 'asc' },
        include: {
          uom: { select: UOM_SELECT },
          inventoryItem: {
            select: {
              id: true,
              name: true,
              unit: true,
              densityGramsPerMl: true,
              weightPerUnitGrams: true,
              countingUnit: { select: UOM_SELECT },
              orderingUnit: { select: UOM_SELECT },
            },
          },
          purchaseOrderLine: {
            select: {
              id: true,
              qty: true,
              receivedQty: true,
              unitPrice: true,
              description: true,
              uomId: true,
            },
          },
        },
      },
      purchaseOrder: {
        select: {
          id: true,
          number: true,
          status: true,
          orderedAt: true,
          deliveries: {
            where: { deletedAt: null },
            select: { id: true, deliveredAt: true },
          },
        },
      },
      deliveries: {
        where: { deletedAt: null },
        select: {
          id: true,
          deliveredAt: true,
          items: {
            where: { deletedAt: null },
            select: {
              id: true,
              itemName: true,
              qty: true,
              unit: true,
              purchaseOrderLineId: true,
            },
          },
        },
      },
    },
  })
}

function isUniqueConstraintError(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === 'P2002'
}

function dateMs(value: unknown): number | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return value.getTime()
  const date = new Date(String(value))
  return Number.isNaN(date.getTime()) ? null : date.getTime()
}

export async function GET(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.purchasing.view')
  if (denied) return denied

  const venueId = resolvePurchasingVenue(session.user, req.nextUrl.searchParams.get('venueId'))
  if (!venueId) return NextResponse.json({ error: 'venueId is required' }, { status: 400 })
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.purchasing.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const invoice = await loadInvoice(params.id, venueId)
  if (!invoice) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const [canEdit, canDelete] = await Promise.all([
    staffHasPermission(session.user.id, venueId, 'ops.purchasing.edit'),
    staffHasPermission(session.user.id, venueId, 'ops.purchasing.delete'),
  ])
  // Delivery.invoiceId is never written today: the received date comes from
  // the linked purchase order's deliveries (invoice deliveries kept as a fallback).
  const receivedDate = deriveReceivedDate([
    ...(invoice.purchaseOrder?.deliveries ?? []),
    ...invoice.deliveries,
  ])
  return NextResponse.json({ ...invoice, canEdit, canDelete, receivedDate })
}

interface PutBody {
  venueId?: string
  number?: unknown
  invoiceDate?: unknown
  dueDate?: unknown
  status?: unknown
  currency?: unknown
  purchaseOrderId?: unknown
  notes?: unknown
  pricesIncludeTax?: unknown
  lines?: unknown
  confirmApprovedEdit?: unknown
}

export async function PUT(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.purchasing.edit')
  if (denied) return denied

  const body = await req.json().catch(() => null) as PutBody | null

  const venueId = resolvePurchasingVenue(session.user, body?.venueId)
  if (!venueId) return NextResponse.json({ error: 'venueId is required' }, { status: 400 })
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.purchasing.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const invoice = await prisma.supplierInvoice.findFirst({
    where: { id: params.id, venueId, deletedAt: null },
    include: {
      lines: {
        where: { deletedAt: null },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          inventoryItemId: true,
          supplierSku: true,
          description: true,
          qty: true,
          uomId: true,
          unitPrice: true,
          lineTotal: true,
          matchStatus: true,
          purchaseOrderLineId: true,
          deliveryItemId: true,
        },
      },
    },
  })
  if (!invoice) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const currentStatus = invoice.status as SupplierInvoiceStatus
  if (isInvoiceLocked(currentStatus)) {
    return NextResponse.json(
      {
        error: `INVOICE LOCKED — ${currentStatus} INVOICES CANNOT BE EDITED`,
        code: 'INVOICE_LOCKED',
      },
      { status: 409 },
    )
  }

  const editKeys = [
    'number',
    'invoiceDate',
    'dueDate',
    'currency',
    'notes',
    'purchaseOrderId',
    'pricesIncludeTax',
    'lines',
  ] as const
  const hasEditPayload = editKeys.some((key) => body?.[key] !== undefined)
  if (currentStatus === 'APPROVED' && body?.confirmApprovedEdit !== true && hasEditPayload) {
    return NextResponse.json(
      {
        error: 'APPROVED INVOICES NEED CONFIRMATION TO EDIT',
        code: 'APPROVED_CONFIRM_REQUIRED',
      },
      { status: 409 },
    )
  }

  const header: Record<string, unknown> = {}

  if (body?.number !== undefined) {
    const number = String(body.number ?? '').trim()
    if (!number) return NextResponse.json({ error: 'number cannot be blank' }, { status: 400 })
    if (number !== invoice.number) {
      const clash = await prisma.supplierInvoice.findFirst({
        where: {
          venueId,
          supplierId: invoice.supplierId,
          number,
          id: { not: invoice.id },
        },
        select: { id: true, deletedAt: true },
      })
      if (clash) {
        if (clash.deletedAt) {
          return NextResponse.json(
            {
              error: 'INVOICE NUMBER ALREADY EXISTS — HELD BY A DELETED INVOICE',
              code: 'DUPLICATE_INVOICE_NUMBER',
            },
            { status: 409 },
          )
        }
        return NextResponse.json(
          {
            error: 'INVOICE NUMBER ALREADY EXISTS',
            code: 'DUPLICATE_INVOICE_NUMBER',
            invoiceId: clash.id,
          },
          { status: 409 },
        )
      }
    }
    header.number = number
  }

  if (body?.invoiceDate !== undefined) {
    const parsed = parseInvoiceDate(body.invoiceDate)
    if (!parsed.ok) return NextResponse.json({ error: 'Invalid invoice date' }, { status: 400 })
    header.invoiceDate = parsed.value
  }
  if (body?.dueDate !== undefined) {
    const parsed = parseInvoiceDate(body.dueDate)
    if (!parsed.ok) return NextResponse.json({ error: 'Invalid due date' }, { status: 400 })
    header.dueDate = parsed.value
  }
  if (body?.currency !== undefined) {
    const currency = String(body.currency ?? '').trim().slice(0, MAX_CURRENCY_LENGTH)
    header.currency = currency || 'NZD'
  }
  if (body?.notes !== undefined) {
    header.notes =
      body.notes === null || body.notes === undefined
        ? null
        : String(body.notes).slice(0, MAX_NOTES_LENGTH)
  }

  const currentPricesIncludeTax = Boolean(invoice.pricesIncludeTax)
  let nextPricesIncludeTax = currentPricesIncludeTax
  let taxModeChanged = false
  if (body?.pricesIncludeTax !== undefined) {
    if (typeof body.pricesIncludeTax !== 'boolean') {
      return NextResponse.json({ error: 'pricesIncludeTax must be true or false' }, { status: 400 })
    }
    nextPricesIncludeTax = body.pricesIncludeTax
    taxModeChanged = nextPricesIncludeTax !== currentPricesIncludeTax
    header.pricesIncludeTax = nextPricesIncludeTax
  }

  let effectivePurchaseOrderId: string | null = invoice.purchaseOrderId ?? null
  let poChanged = false
  if (body?.purchaseOrderId !== undefined) {
    const requestedPoId =
      typeof body.purchaseOrderId === 'string' && body.purchaseOrderId.trim()
        ? body.purchaseOrderId.trim()
        : null
    if (requestedPoId) {
      const po = await prisma.purchaseOrder.findFirst({
        where: { id: requestedPoId, venueId, deletedAt: null },
        select: { id: true },
      })
      if (!po) {
        return NextResponse.json({ error: 'Purchase order not found for this venue' }, { status: 400 })
      }
      effectivePurchaseOrderId = po.id
    } else {
      effectivePurchaseOrderId = null
    }
    poChanged = effectivePurchaseOrderId !== (invoice.purchaseOrderId ?? null)
    header.purchaseOrderId = effectivePurchaseOrderId
  }

  let requestedStatus: SupplierInvoiceStatus | null = null
  if (body?.status !== undefined) {
    const raw = String(body.status ?? '').trim()
    if (!INVOICE_STATUSES.includes(raw as SupplierInvoiceStatus)) {
      return NextResponse.json({ error: 'Unknown invoice status' }, { status: 400 })
    }
    const status = raw as SupplierInvoiceStatus
    if (isManualInvoiceStatus(status) && status !== currentStatus) {
      if (!allowedStatusTransitions(currentStatus).includes(status)) {
        return NextResponse.json(
          {
            error: `CANNOT CHANGE STATUS FROM ${currentStatus} TO ${status}`,
            code: 'INVALID_STATUS_TRANSITION',
          },
          { status: 409 },
        )
      }
      requestedStatus = status
    }
  }

  type PreparedLine = {
    id?: string
    inventoryItemId: string | null
    supplierSku: string | null
    description: string
    qty: number
    uomId: string | null
    unitPrice: number
    lineTotal: number
    matchStatus: InvoiceLineMatchStatus
    purchaseOrderLineId: string | null
    deliveryItemId: string | null
  }

  let preparedLines: PreparedLine[] | null = null
  let incomingIds: Set<string> | null = null
  let linesChanged = false

  const explicitLines = body?.lines !== undefined
  let suppliedLines: ValidatedInvoiceLineInput[] | null = null
  if (explicitLines) {
    const validated = validateInvoiceLines(
      body?.lines,
      invoice.lines.map((line) => line.id),
    )
    if (!validated.ok) return NextResponse.json({ error: validated.error }, { status: 400 })
    suppliedLines = validated.lines

    const itemIds = [
      ...new Set(
        suppliedLines.map((line) => line.inventoryItemId).filter((id): id is string => Boolean(id)),
      ),
    ]
    if (itemIds.length > 0) {
      const items = await prisma.inventoryItem.findMany({
        where: { id: { in: itemIds }, venueId, deletedAt: null },
        select: { id: true },
      })
      const found = new Set(items.map((item) => item.id))
      if (itemIds.some((id) => !found.has(id))) {
        return NextResponse.json(
          { error: 'An inventory item does not belong to this venue' },
          { status: 400 },
        )
      }
    }

    const deliveryItemIds = [
      ...new Set(
        suppliedLines.map((line) => line.deliveryItemId).filter((id): id is string => Boolean(id)),
      ),
    ]
    if (deliveryItemIds.length > 0) {
      const deliveryItems = await prisma.deliveryItem.findMany({
        where: {
          id: { in: deliveryItemIds },
          deletedAt: null,
          delivery: { venueId, deletedAt: null },
        },
        select: { id: true },
      })
      const found = new Set(deliveryItems.map((item) => item.id))
      if (deliveryItemIds.some((id) => !found.has(id))) {
        return NextResponse.json(
          { error: 'A delivery item does not belong to this venue' },
          { status: 400 },
        )
      }
    }

    const uomIds = [
      ...new Set(
        suppliedLines.map((line) => line.uomId).filter((id): id is string => Boolean(id)),
      ),
    ]
    if (uomIds.length > 0) {
      const uoms = await prisma.unitOfMeasure.findMany({
        where: {
          id: { in: uomIds },
          deletedAt: null,
          OR: [{ venueId: null }, { venueId }],
        },
        select: { id: true },
      })
      const found = new Set(uoms.map((uom) => uom.id))
      if (uomIds.some((id) => !found.has(id))) {
        return NextResponse.json(
          { error: 'A unit of measure does not belong to this venue' },
          { status: 400 },
        )
      }
    }
  }

  // A PO change / unlink without a supplied line list still clears existing
  // line links that no longer belong to the effective PO and re-derives them.
  const reconcileExistingLines = explicitLines || (poChanged && invoice.lines.length > 0)
  if (reconcileExistingLines) {
    const rawLines: ValidatedInvoiceLineInput[] =
      suppliedLines ??
      invoice.lines.map((line) => ({
        id: line.id,
        inventoryItemId: line.inventoryItemId,
        supplierSku: line.supplierSku,
        description: line.description,
        qty: line.qty,
        uomId: line.uomId,
        unitPrice: line.unitPrice,
        purchaseOrderLineId: line.purchaseOrderLineId,
        deliveryItemId: line.deliveryItemId,
      }))

    let poLines: { id: string; qty: number; unitPrice: number }[] = []
    if (effectivePurchaseOrderId) {
      poLines = await prisma.purchaseOrderLine.findMany({
        where: { purchaseOrderId: effectivePurchaseOrderId, deletedAt: null },
        select: { id: true, qty: true, unitPrice: true },
      })
    }
    const poLineById = new Map(poLines.map((line) => [line.id, line]))

    if (explicitLines && !poChanged) {
      const foreignPoLine = rawLines.some(
        (line) => line.purchaseOrderLineId && !poLineById.has(line.purchaseOrderLineId),
      )
      if (foreignPoLine) {
        return NextResponse.json(
          { error: 'A purchase order line does not belong to the linked purchase order' },
          { status: 400 },
        )
      }
    }

    preparedLines = rawLines.map((line) => {
      let purchaseOrderLineId = line.purchaseOrderLineId
      if (purchaseOrderLineId && !poLineById.has(purchaseOrderLineId)) {
        // The PO was changed or unlinked in this request: drop stale links.
        purchaseOrderLineId = null
      }
      const poLine = purchaseOrderLineId ? poLineById.get(purchaseOrderLineId) ?? null : null
      const matchStatus = deriveLineMatchStatus(
        { inventoryItemId: line.inventoryItemId, qty: line.qty, unitPrice: line.unitPrice },
        poLine ? { qty: poLine.qty, unitPrice: poLine.unitPrice } : null,
      )
      return {
        id: line.id,
        inventoryItemId: line.inventoryItemId,
        supplierSku: line.supplierSku,
        description: line.description,
        qty: line.qty,
        uomId: line.uomId,
        unitPrice: line.unitPrice,
        lineTotal: lineTotals({ qty: line.qty, unitPrice: line.unitPrice }),
        matchStatus,
        purchaseOrderLineId,
        deliveryItemId: line.deliveryItemId,
      }
    })

    const incoming = new Set(
      preparedLines.map((line) => line.id).filter((id): id is string => Boolean(id)),
    )
    incomingIds = incoming
    const existingById = new Map(invoice.lines.map((line) => [line.id, line]))
    for (const line of preparedLines) {
      if (!line.id) {
        linesChanged = true
        break
      }
      const previous = existingById.get(line.id)
      if (
        !previous ||
        previous.inventoryItemId !== line.inventoryItemId ||
        previous.supplierSku !== line.supplierSku ||
        previous.description !== line.description ||
        previous.qty !== line.qty ||
        previous.uomId !== line.uomId ||
        previous.unitPrice !== line.unitPrice ||
        previous.lineTotal !== line.lineTotal ||
        previous.matchStatus !== line.matchStatus ||
        previous.purchaseOrderLineId !== line.purchaseOrderLineId ||
        previous.deliveryItemId !== line.deliveryItemId
      ) {
        linesChanged = true
        break
      }
    }
    if (!linesChanged && invoice.lines.some((line) => !incoming.has(line.id))) {
      linesChanged = true
    }

    const totals = invoiceTotals(preparedLines, { pricesIncludeTax: nextPricesIncludeTax })
    header.subtotal = round2(totals.subtotal)
    header.gst = round2(totals.gst)
    header.total = round2(totals.total)
  }

  // A flag-only change still has to recompute the stored totals from the
  // existing live lines so an inclusive invoice can never keep ex-GST totals.
  if (!reconcileExistingLines && taxModeChanged) {
    const totals = invoiceTotals(
      invoice.lines.map((line) => ({ qty: line.qty, unitPrice: line.unitPrice })),
      { pricesIncludeTax: nextPricesIncludeTax },
    )
    header.subtotal = round2(totals.subtotal)
    header.gst = round2(totals.gst)
    header.total = round2(totals.total)
  }

  const headerChanged =
    (header.number !== undefined && header.number !== invoice.number) ||
    (header.invoiceDate !== undefined &&
      dateMs(header.invoiceDate) !== dateMs(invoice.invoiceDate)) ||
    (header.dueDate !== undefined && dateMs(header.dueDate) !== dateMs(invoice.dueDate)) ||
    (header.currency !== undefined && header.currency !== invoice.currency) ||
    (header.notes !== undefined && (header.notes ?? null) !== (invoice.notes ?? null)) ||
    (header.purchaseOrderId !== undefined &&
      (header.purchaseOrderId ?? null) !== (invoice.purchaseOrderId ?? null)) ||
    (header.pricesIncludeTax !== undefined &&
      Boolean(header.pricesIncludeTax) !== currentPricesIncludeTax)

  let nextStatus = currentStatus
  if (requestedStatus) {
    nextStatus = requestedStatus
  } else if (linesChanged || (currentStatus === 'APPROVED' && (headerChanged || hasEditPayload))) {
    const derived = preparedLines
      ? deriveInvoiceStatus(preparedLines)
      : deriveInvoiceStatus(invoice.lines)
    nextStatus = derived
  }
  if (nextStatus !== currentStatus) header.status = nextStatus

  const write = async (tx: Prisma.TransactionClient) => {
    if (preparedLines) {
      const keptIds = incomingIds ?? new Set<string>()
      const removedIds = invoice.lines
        .filter((line) => !keptIds.has(line.id))
        .map((line) => line.id)
      if (removedIds.length > 0) {
        await tx.supplierInvoiceLine.updateMany({
          where: { id: { in: removedIds } },
          data: { deletedAt: new Date() },
        })
      }
      for (const line of preparedLines) {
        const data = {
          inventoryItemId: line.inventoryItemId,
          supplierSku: line.supplierSku,
          description: line.description,
          qty: line.qty,
          uomId: line.uomId,
          unitPrice: line.unitPrice,
          lineTotal: line.lineTotal,
          matchStatus: line.matchStatus,
          purchaseOrderLineId: line.purchaseOrderLineId,
          deliveryItemId: line.deliveryItemId,
        }
        if (line.id) {
          await tx.supplierInvoiceLine.update({ where: { id: line.id }, data })
        } else {
          await tx.supplierInvoiceLine.create({ data: { ...data, invoiceId: invoice.id } })
        }
      }
    }
    if (Object.keys(header).length > 0) {
      await tx.supplierInvoice.update({ where: { id: invoice.id }, data: header })
    }
  }

  if (preparedLines || Object.keys(header).length > 0) {
    try {
      if (preparedLines) {
        await prisma.$transaction(write)
      } else {
        await write(prisma)
      }
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        return NextResponse.json(
          { error: 'INVOICE NUMBER ALREADY EXISTS', code: 'DUPLICATE_INVOICE_NUMBER' },
          { status: 409 },
        )
      }
      throw err
    }
  }

  const updated = await loadInvoice(invoice.id, venueId)
  if (!updated) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const [canEdit, canDelete] = await Promise.all([
    staffHasPermission(session.user.id, venueId, 'ops.purchasing.edit'),
    staffHasPermission(session.user.id, venueId, 'ops.purchasing.delete'),
  ])
  const receivedDate = deriveReceivedDate([
    ...(updated.purchaseOrder?.deliveries ?? []),
    ...updated.deliveries,
  ])
  return NextResponse.json({ ...updated, canEdit, canDelete, receivedDate })
}

export async function DELETE(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.purchasing.delete')
  if (denied) return denied

  const venueId = resolvePurchasingVenue(session.user, req.nextUrl.searchParams.get('venueId'))
  if (!venueId) return NextResponse.json({ error: 'venueId is required' }, { status: 400 })
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.purchasing.delete'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const invoice = await prisma.supplierInvoice.findFirst({
    where: { id: params.id, venueId, deletedAt: null },
    select: { id: true, status: true },
  })
  if (!invoice) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  if (invoice.status === 'PAID') {
    return NextResponse.json(
      { error: 'INVOICE LOCKED — PAID INVOICES CANNOT BE DELETED', code: 'INVOICE_LOCKED' },
      { status: 409 },
    )
  }
  const confirmApproved = ['true', '1'].includes(
    (req.nextUrl.searchParams.get('confirmApproved') ?? '').trim().toLowerCase(),
  )
  if (invoice.status === 'APPROVED' && !confirmApproved) {
    return NextResponse.json(
      {
        error: 'APPROVED INVOICES NEED CONFIRMATION TO DELETE',
        code: 'APPROVED_CONFIRM_REQUIRED',
      },
      { status: 409 },
    )
  }

  const now = new Date()
  await prisma.$transaction([
    prisma.supplierInvoiceLine.updateMany({ where: { invoiceId: invoice.id }, data: { deletedAt: now } }),
    prisma.supplierInvoice.update({ where: { id: invoice.id }, data: { deletedAt: now } }),
  ])

  return NextResponse.json({ success: true })
}
