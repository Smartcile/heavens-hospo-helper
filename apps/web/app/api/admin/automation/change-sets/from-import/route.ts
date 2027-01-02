import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { prisma, Prisma } from '@hospo-ops/db'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { compareLineToPurchaseOrder } from '@/lib/invoice-match'
import { invoiceTotals, lineTotals, resolvePurchasingVenue, round2, toFiniteNumber } from '@/lib/purchasing-api'
import { auditEventData } from '@/lib/automation/audit'
import { invoiceCreateLockKey } from '@/lib/automation/lock'

interface RawLine {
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

interface ImportPreviewBody {
  venueId?: string
  supplierId?: string
  purchaseOrderId?: string | null
  fileUrl?: string | null
  title?: string | null
  note?: string | null
  pricesIncludeTax?: boolean
  header?: {
    invoiceNumber?: string
    number?: string
    invoiceDate?: string | null
    dueDate?: string | null
    currency?: string | null
    notes?: string | null
  }
  lines?: RawLine[]
}

type OptionalDateResult = { ok: true; date: Date | null } | { ok: false }

function parseOptionalDate(value: string | null | undefined): OptionalDateResult {
  if (value === undefined || value === null || value === '') return { ok: true, date: null }
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return { ok: false }
  return { ok: true, date }
}

/**
 * SAVE AS CHANGE SET (manual-import bridge, #231 Phase A).
 *
 * Stores a reviewed invoice-import preview as a persisted change set with one
 * `SUPPLIER_INVOICE` CREATE change. It deliberately performs NO domain writes:
 * no `SupplierInvoice`, no item codes/aliases, no inventory or delivery
 * changes. The manual import/commit route is untouched and remains the only
 * path that creates an invoice before the later automation phases exist.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.automation.create')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as ImportPreviewBody | null

  const venueId = resolvePurchasingVenue(session.user, body?.venueId)
  if (!venueId) return NextResponse.json({ error: 'venueId is required' }, { status: 400 })
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.automation.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!body?.supplierId) return NextResponse.json({ error: 'supplierId is required' }, { status: 400 })

  const supplier = await prisma.supplier.findFirst({
    where: { id: body.supplierId, venueId, deletedAt: null },
    select: { id: true, name: true },
  })
  if (!supplier) return NextResponse.json({ error: 'Supplier not found for this venue' }, { status: 404 })

  const number = String(body.header?.invoiceNumber ?? body.header?.number ?? '').trim()
  if (!number) return NextResponse.json({ error: 'Invoice number is required' }, { status: 400 })

  const rawLines = Array.isArray(body.lines) ? body.lines : []
  const inventoryIds = [
    ...new Set(
      rawLines
        .map((line) => line.inventoryItemId || line.match?.inventoryItemId)
        .filter((id): id is string => !!id),
    ),
  ]
  if (inventoryIds.length > 0) {
    const items = await prisma.inventoryItem.findMany({
      where: { id: { in: inventoryIds }, venueId, deletedAt: null },
      select: { id: true },
    })
    const found = new Set(items.map((item) => item.id))
    const missing = inventoryIds.filter((id) => !found.has(id))
    if (missing.length > 0) {
      return NextResponse.json({ error: 'An inventory item does not belong to this venue' }, { status: 400 })
    }
  }

  let purchaseOrderId: string | null = null
  let poLines: { id: string; inventoryItemId: string | null; description: string; qty: number; unitPrice: number }[] = []
  if (body.purchaseOrderId) {
    const po = await prisma.purchaseOrder.findFirst({
      where: { id: body.purchaseOrderId, venueId, supplierId: supplier.id, deletedAt: null },
      include: { lines: { where: { deletedAt: null } } },
    })
    if (!po) return NextResponse.json({ error: 'Purchase order not found for this supplier' }, { status: 400 })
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

  // The stored afterJson uses the same normalised line shape the manual commit
  // path writes, so Phase E can reuse one invoice-creation behaviour.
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

  if (lineData.some((line) => !line.description)) {
    return NextResponse.json({ error: 'Every line needs a description' }, { status: 400 })
  }

  const pricesIncludeTax = body.pricesIncludeTax === true
  const totals = invoiceTotals(lineData, { pricesIncludeTax })
  const parsedInvoiceDate = parseOptionalDate(body.header?.invoiceDate)
  if (!parsedInvoiceDate.ok) {
    return NextResponse.json({ error: 'INVALID INVOICE DATE' }, { status: 400 })
  }
  const parsedDueDate = parseOptionalDate(body.header?.dueDate)
  if (!parsedDueDate.ok) {
    return NextResponse.json({ error: 'INVALID DUE DATE' }, { status: 400 })
  }
  const invoiceDate = parsedInvoiceDate.date
  const dueDate = parsedDueDate.date
  const currency = body.header?.currency || 'NZD'
  const title =
    String(body.title ?? '').trim() || `MANUAL IMPORT — ${supplier.name} ${number}`

  // Duplicate signal only — Phase A never blocks or writes an invoice. The
  // change is marked as an exception so it can never be approved silently.
  const existingInvoice = await prisma.supplierInvoice.findFirst({
    where: { venueId, supplierId: supplier.id, number },
    select: { id: true },
  })
  const possibleDuplicate = Boolean(existingInvoice)

  const afterJson = {
    supplierId: supplier.id,
    number,
    invoiceDate: invoiceDate ? invoiceDate.toISOString() : null,
    dueDate: dueDate ? dueDate.toISOString() : null,
    currency,
    fileUrl: body.fileUrl ?? null,
    purchaseOrderId,
    notes: body.header?.notes ?? null,
    pricesIncludeTax,
    subtotal: round2(totals.subtotal),
    gst: round2(totals.gst),
    total: round2(totals.total),
    lines: lineData,
  }
  const summary = {
    supplierId: supplier.id,
    supplierName: supplier.name,
    number,
    invoiceDate: invoiceDate ? invoiceDate.toISOString() : null,
    dueDate: dueDate ? dueDate.toISOString() : null,
    currency,
    purchaseOrderId,
    fileUrl: body.fileUrl ?? null,
    lineCount: lineData.length,
    subtotal: round2(totals.subtotal),
    gst: round2(totals.gst),
    total: round2(totals.total),
    possibleDuplicate,
  }
  const changeSummary = `INVOICE ${number} · ${supplier.name} · $${round2(totals.total).toFixed(2)}`

  const changeSet = await prisma.$transaction(async (tx) => {
    const created = await tx.automationChangeSet.create({
      data: {
        venueId,
        status: 'PENDING_APPROVAL',
        source: 'MANUAL_IMPORT',
        title,
        note: String(body.note ?? '').trim() || null,
        summary: summary as unknown as Prisma.InputJsonValue,
        submittedAt: new Date(),
        changes: {
          create: [
            {
              venueId,
              targetKind: 'SUPPLIER_INVOICE',
              action: 'CREATE',
              externalKey: invoiceCreateLockKey(supplier.id, number),
              summary: changeSummary,
              afterJson: afterJson as unknown as Prisma.InputJsonValue,
              status: 'PENDING',
              exceptionCode: possibleDuplicate ? 'POSSIBLE_DUPLICATE' : null,
              exceptionMessage: possibleDuplicate ? 'INVOICE NUMBER ALREADY EXISTS' : null,
              sortOrder: 0,
            },
          ],
        },
      },
      include: { changes: { where: { deletedAt: null } } },
    })

    await tx.automationAuditEvent.create({
      data: auditEventData({
        venueId,
        action: 'CHANGE_SET_CREATED',
        actorId: session.user.id,
        changeSetId: created.id,
        changeId: created.changes[0]?.id ?? null,
        after: {
          title,
          number,
          total: round2(totals.total),
          lineCount: lineData.length,
          source: 'MANUAL_IMPORT',
          possibleDuplicate,
        },
        note: 'SAVED FROM MANUAL INVOICE IMPORT',
      }) as unknown as Prisma.AutomationAuditEventUncheckedCreateInput,
    })

    return created
  })

  return NextResponse.json({ changeSet }, { status: 201 })
}
