import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import {
  deliveryLineVerdict,
  vehicleVerdict,
  deliveryAlertSeverity,
  type Verdict,
} from '@/lib/food-safety'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { withEvidencePhotoCount } from '@/lib/delivery-captures'
import { formatDateKey } from '@/lib/scheduling'
import { getTodayDate } from '@/lib/utils'
import { requireScopedVenueId, resolveScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'

interface DeliveryLineInput {
  inventoryItemId: string
  itemName?: string
  storageType?: 'AMBIENT' | 'CHILLED' | 'FROZEN'
  qty?: number | null
  unit?: string | null
  temp?: number | null
  disposition?: 'ACCEPTED' | 'REJECTED'
  note?: string | null
}

// List deliveries for a date (+ optional search) with items, supplier and
// receiver; the payload also carries the venue's product catalog (id/name/
// storageType/unit only) so both the admin and worker clients can build the
// line-entry search without a heavy inventory fetch.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'compliance.deliveries.view')
  if (denied) return denied

  const { searchParams } = new URL(req.url)
  const date = searchParams.get('date')
  const requestedVenue = searchParams.get('venueId')
  const scopedVenue = resolveScopedVenueId(session, req, requestedVenue)
  if ('error' in scopedVenue) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scopedVenue.venueId, 'compliance.deliveries.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = requestedVenue || scopedVenue.venueId
  if (!venueId) return NextResponse.json({ error: 'venueId is required' }, { status: 400 })

  const where: Record<string, unknown> = { venueId, deletedAt: null }
  if (date) {
    const day = new Date(date)
    const next = new Date(day.getTime() + 24 * 60 * 60 * 1000)
    where.deliveredAt = { gte: day, lt: next }
  }

  const [deliveries, catalog, suppliers, captures, venue] = await Promise.all([
    prisma.delivery.findMany({
      where,
      include: {
        supplier: { select: { id: true, name: true } },
        receivedBy: { select: { id: true, firstName: true, lastName: true } },
        items: { orderBy: { createdAt: 'asc' } },
      },
      orderBy: { deliveredAt: 'desc' },
    }),
    prisma.inventoryItem.findMany({
      where: { venueId, deletedAt: null, isActive: true },
      select: { id: true, name: true, storageType: true, unit: true },
      orderBy: { name: 'asc' },
    }),
    prisma.supplier.findMany({
      where: { venueId, deletedAt: null, isActive: true },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    // Photo-only goods-in logs (#316) — kept out of the delivery list and the
    // delivery counts until a manager completes the real receipt.
    prisma.deliveryCapture.findMany({
      where: { venueId, status: 'PENDING', deletedAt: null },
      include: {
        supplier: { select: { id: true, name: true } },
        staff: { select: { id: true, firstName: true, lastName: true } },
      },
      orderBy: { capturedAt: 'asc' },
      take: 100,
    }),
    prisma.venue.findUnique({
      where: { id: venueId },
      select: { timezone: true },
    }),
  ])

  // Storage paths stay server-side; the client addresses photos through the
  // authenticated capture photo route by id + index.
  const captureQueue = captures.map((c) => ({
    id: c.id,
    capturedAt: c.capturedAt,
    supplierId: c.supplierId,
    supplierName: c.supplierName,
    supplier: c.supplier,
    staff: c.staff,
    note: c.note,
    status: c.status,
    photoCount: c.photoUrls.length,
  }))

  return NextResponse.json({
    // Evidence paths stay server-side; the client gets a count + private route.
    deliveries: deliveries.map(withEvidencePhotoCount),
    catalog,
    suppliers,
    captures: captureQueue,
    // Venue-local today key so client forms (e.g. the manual delivery note)
    // do not fall back to the device's own calendar day.
    todayKey: formatDateKey(getTodayDate(venue?.timezone ?? 'Pacific/Auckland')),
  })
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'compliance.deliveries.create')
  if (denied) return denied

  const body = await req.json()
  const scopedVenue = requireScopedVenueId(session, req, typeof body.venueId === 'string' ? body.venueId : null)
  if ('error' in scopedVenue) return venueScopeErrorResponse(scopedVenue.error)
  if (!(await staffHasPermission(session.user.id, scopedVenue.venueId, 'compliance.deliveries.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scopedVenue.venueId
  if (!venueId) return NextResponse.json({ error: 'venueId is required' }, { status: 400 })

  // Completing a pending photo capture (#316): the receipt inherits the
  // capture's photos, supplier and goods-in time, and the capture flips
  // COMPLETED in the same request. Only a PENDING capture can be completed.
  const fromCaptureId = typeof body.fromCaptureId === 'string' && body.fromCaptureId ? body.fromCaptureId : null
  const capture = fromCaptureId
    ? await prisma.deliveryCapture.findFirst({
        where: { id: fromCaptureId, venueId, deletedAt: null },
        select: {
          id: true,
          status: true,
          supplierId: true,
          supplierName: true,
          capturedAt: true,
          photoUrls: true,
          note: true,
        },
      })
    : null
  if (fromCaptureId && !capture) return NextResponse.json({ error: 'CAPTURE NOT FOUND' }, { status: 404 })
  if (capture && capture.status !== 'PENDING') {
    return NextResponse.json({ error: 'CAPTURE ALREADY REVIEWED' }, { status: 409 })
  }

  const items: DeliveryLineInput[] = Array.isArray(body.items) ? body.items : []
  // Explicit `null` from the form means "clear the prefilled capture value";
  // only an omitted field falls back to the capture.
  const supplierId = body.supplierId !== undefined ? body.supplierId : capture?.supplierId ?? null
  const supplierNameInput = body.supplierName !== undefined ? body.supplierName : capture?.supplierName ?? null
  const notesInput = body.notes !== undefined ? body.notes : capture?.note ?? null
  const supplier = supplierId
    ? await prisma.supplier.findFirst({ where: { id: supplierId, venueId }, select: { id: true, name: true } })
    : null

  // Verdicts are computed server-side — the authoritative pass/fail.
  const lineVerdicts = new Map<string, Verdict>()
  const itemStorage = new Map<string, string>()
  for (const line of items) {
    const storageType = line.storageType ?? 'AMBIENT'
    itemStorage.set(line.inventoryItemId, storageType)
    lineVerdicts.set(line.inventoryItemId, deliveryLineVerdict(line.temp, storageType))
  }
  const vehicleTemp = body.vehicleTemp != null && Number.isFinite(body.vehicleTemp) ? Number(body.vehicleTemp) : null
  const vehicleVerdictValue = vehicleVerdict(vehicleTemp, items.map((i) => itemStorage.get(i.inventoryItemId) ?? 'AMBIENT'))

  const delivery = await prisma.delivery.create({
    data: {
      venueId,
      supplierId,
      supplierName: supplier?.name ?? String(supplierNameInput ?? 'UNKNOWN SUPPLIER').toUpperCase().trim(),
      deliveredAt: body.deliveredAt ? new Date(body.deliveredAt) : capture?.capturedAt ?? new Date(),
      receivedById: session.user.id,
      vehicleTemp,
      vehicleVerdict: vehicleVerdictValue,
      invoiceRef: body.invoiceRef ?? null,
      notes: notesInput,
      photoUrls: capture?.photoUrls ?? [],
    },
  })

  await prisma.deliveryItem.createMany({
    data: items.map((line) => {
      const storageType = line.storageType ?? 'AMBIENT'
      return {
        deliveryId: delivery.id,
        inventoryItemId: line.inventoryItemId,
        itemName: String(line.itemName ?? 'ITEM').toUpperCase().trim(),
        storageType,
        qty: line.qty ?? null,
        unit: line.unit ?? null,
        temp: line.temp ?? null,
        verdict: lineVerdicts.get(line.inventoryItemId) ?? 'NA',
        disposition: line.disposition ?? 'ACCEPTED',
        note: line.note ?? null,
      }
    }),
  })

  if (capture) {
    // Conditional claim: a second reviewer racing the first gets a 409 and its
    // receipt is rolled back, so one capture can never feed two deliveries.
    const claimed = await prisma.deliveryCapture.updateMany({
      where: { id: capture.id, status: 'PENDING', deletedAt: null },
      data: {
        status: 'COMPLETED',
        deliveryId: delivery.id,
        reviewedById: session.user.id,
        reviewedAt: new Date(),
      },
    })
    if (claimed.count === 0) {
      const stamp = new Date()
      await prisma.deliveryItem.updateMany({ where: { deliveryId: delivery.id }, data: { deletedAt: stamp } })
      await prisma.delivery.update({ where: { id: delivery.id }, data: { deletedAt: stamp } })
      return NextResponse.json({ error: 'CAPTURE ALREADY REVIEWED' }, { status: 409 })
    }
  }

  // Failed lines raise DELIVERY_TEMP alerts (CRITICAL when goods are likely
  // lost). Best-effort — never block the save.
  const createdItems = await prisma.deliveryItem.findMany({
    where: { deliveryId: delivery.id },
    select: { id: true, inventoryItemId: true, verdict: true },
  })
  const failedItems = createdItems.filter((i) => i.verdict === 'FAIL')
  if (failedItems.length > 0) {
    try {
      await prisma.hsAlert.createMany({
        data: failedItems.map((item) => {
          const line = items.find((l) => l.inventoryItemId === item.inventoryItemId) ?? items[0]
          const storageType = line?.storageType ?? 'AMBIENT'
          return {
            venueId,
            deliveryItemId: item.id,
            severity: deliveryAlertSeverity(line?.temp, storageType),
            kind: 'DELIVERY_TEMP' as const,
            message: `${line?.itemName ?? 'ITEM'} received at ${line?.temp ?? '?'}°C — ${storageType === 'FROZEN' ? 'frozen goods must be ≤ -18°C' : storageType === 'CHILLED' ? 'chilled goods must be ≤ 5°C' : 'check required'}`,
            value: line?.temp ?? null,
          }
        }),
      })
    } catch { /* ignore */ }
  }

  return NextResponse.json(withEvidencePhotoCount(delivery), { status: 201 })
}
