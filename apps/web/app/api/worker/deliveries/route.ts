import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { workerProfileAllows } from '@/lib/worker-access.server'
import { deliveryLineVerdict, vehicleVerdict, deliveryAlertSeverity } from '@/lib/food-safety'
import { withEvidencePhotoCount } from '@/lib/delivery-captures'
import { sortSupplierGroups } from '@/lib/supplier-groups'

// Worker receipt flow: the phone shows recent deliveries + the product catalog
// + the supplier list in one round trip, then POSTs the receipt. Venue and
// receiver come from the JWT — staff can only record for their own venue.
export async function GET(_req: NextRequest) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.deliveries.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const canViewSupplierContacts = await workerProfileAllows(session, 'worker.deliveries.contacts')

  const supplierSelect = {
    id: true,
    name: true,
    deliveryDays: true,
    orderingDays: true,
    minimumDeliverySpend: true,
    minimumOrderQty: true,
    freightCharge: true,
    freightFreeThreshold: true,
    leadTimeDays: true,
    deliveryWindowFrom: true,
    deliveryWindowTo: true,
    deliveryMethod: true,
    orderCutoffDay: true,
    orderCutoffTime: true,
    orderingMethods: true,
    orderingUrl: true,
    orderingNotes: true,
    dropOffGuide: { select: { id: true, title: true, status: true, guideType: true, deletedAt: true } },
    supplierGroups: {
      where: { supplierGroup: { deletedAt: null, isActive: true } },
      select: {
        supplierGroup: { select: { id: true, name: true, sortOrder: true } },
      },
    },
    ...(canViewSupplierContacts
      ? {
          contact: true,
          email: true,
          phone: true,
          repName: true,
          repRole: true,
          repEmail: true,
          repPhone: true,
        }
      : {}),
  } as const

  const [deliveries, catalog, suppliers, captures] = await Promise.all([
    prisma.delivery.findMany({
      where: { venueId: session.venueId, deletedAt: null },
      include: {
        supplier: { select: { id: true, name: true } },
        receivedBy: { select: { id: true, firstName: true, lastName: true } },
        items: { orderBy: { createdAt: 'asc' } },
      },
      orderBy: { deliveredAt: 'desc' },
      take: 30,
    }),
    prisma.inventoryItem.findMany({
      where: { venueId: session.venueId, deletedAt: null, isActive: true },
      select: { id: true, name: true, storageType: true, unit: true },
      orderBy: { name: 'asc' },
    }),
    prisma.supplier.findMany({
      where: { venueId: session.venueId, deletedAt: null, isActive: true },
      select: supplierSelect,
      orderBy: { name: 'asc' },
    }),
    // Photo-only goods-in logs still waiting for a manager (#316). The venue
    // shared-delivery model applies: floor staff see the venue's pending
    // captures, but never the storage paths (photos are addressed by route).
    prisma.deliveryCapture.findMany({
      where: { venueId: session.venueId, status: 'PENDING', deletedAt: null },
      include: {
        supplier: { select: { id: true, name: true } },
        staff: { select: { id: true, firstName: true, lastName: true } },
      },
      orderBy: { capturedAt: 'desc' },
      take: 20,
    }),
  ])

  // Only a PUBLISHED, live SUPPLIER_INFO guide is exposed to the phone. A draft
  // assignment stays manager-side until it is published, and a re-typed/other
  // guide is never treated as drop-off instructions. Contact/rep fields are
  // only selected/mapped for profiles holding `worker.deliveries.contacts`;
  // notes are never selected.
  const supplierOptions = suppliers.map((raw) => {
    const supplier = raw as typeof raw & {
      supplierGroups?: Array<{ supplierGroup: { id: string; name: string; sortOrder: number } }>
      contact?: string | null
      email?: string | null
      phone?: string | null
      repName?: string | null
      repRole?: string | null
      repEmail?: string | null
      repPhone?: string | null
    }
    const { dropOffGuide, supplierGroups, ...rest } = supplier
    const base: Record<string, unknown> = {
      id: supplier.id,
      name: supplier.name,
      deliveryDays: supplier.deliveryDays,
      orderingDays: supplier.orderingDays,
      minimumDeliverySpend: supplier.minimumDeliverySpend,
      minimumOrderQty: supplier.minimumOrderQty,
      freightCharge: supplier.freightCharge,
      freightFreeThreshold: supplier.freightFreeThreshold,
      leadTimeDays: supplier.leadTimeDays,
      deliveryWindowFrom: supplier.deliveryWindowFrom,
      deliveryWindowTo: supplier.deliveryWindowTo,
      deliveryMethod: supplier.deliveryMethod,
      orderCutoffDay: supplier.orderCutoffDay,
      orderCutoffTime: supplier.orderCutoffTime,
      orderingMethods: supplier.orderingMethods ?? [],
      orderingUrl: supplier.orderingUrl,
      orderingNotes: supplier.orderingNotes,
      groups: sortSupplierGroups(
        (supplierGroups ?? []).map((membership) => membership.supplierGroup),
      ).map((group) => ({ id: group.id, name: group.name, sortOrder: group.sortOrder })),
      dropOffGuide:
        dropOffGuide &&
        dropOffGuide.status === 'PUBLISHED' &&
        dropOffGuide.guideType === 'SUPPLIER_INFO' &&
        !dropOffGuide.deletedAt
          ? { id: dropOffGuide.id, title: dropOffGuide.title, status: dropOffGuide.status }
          : null,
    }
    if (canViewSupplierContacts) {
      base.contact = rest.contact ?? null
      base.email = rest.email ?? null
      base.phone = rest.phone ?? null
      base.repName = rest.repName ?? null
      base.repRole = rest.repRole ?? null
      base.repEmail = rest.repEmail ?? null
      base.repPhone = rest.repPhone ?? null
    }
    return base
  })

  return NextResponse.json({
    // Evidence paths stay server-side; the phone gets a count + private route.
    deliveries: deliveries.map(withEvidencePhotoCount),
    catalog,
    suppliers: supplierOptions,
    canViewSupplierContacts,
    captures: captures.map((c) => ({
      id: c.id,
      capturedAt: c.capturedAt,
      supplierName: c.supplierName,
      supplier: c.supplier,
      staff: c.staff,
      note: c.note,
      status: c.status,
      photoCount: c.photoUrls.length,
    })),
    firstName: session.firstName,
  })
}

export async function POST(req: NextRequest) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.deliveries.record')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json()
  const items: {
    inventoryItemId: string
    itemName?: string
    storageType?: 'AMBIENT' | 'CHILLED' | 'FROZEN'
    qty?: number | null
    unit?: string | null
    temp?: number | null
    disposition?: 'ACCEPTED' | 'REJECTED'
    note?: string | null
  }[] = Array.isArray(body.items) ? body.items : []

  if (items.length === 0) {
    return NextResponse.json({ error: 'Add at least one line item' }, { status: 400 })
  }

  const supplierId = body.supplierId ?? null
  const supplier = supplierId
    ? await prisma.supplier.findFirst({ where: { id: supplierId, venueId: session.venueId }, select: { id: true, name: true } })
    : null

  const vehicleTemp = body.vehicleTemp != null && Number.isFinite(body.vehicleTemp) ? Number(body.vehicleTemp) : null
  const vehicleVerdictValue = vehicleVerdict(vehicleTemp, items.map((i) => i.storageType ?? 'AMBIENT'))

  const delivery = await prisma.delivery.create({
    data: {
      venueId: session.venueId,
      supplierId,
      supplierName: supplier?.name ?? String(body.supplierName ?? 'UNKNOWN SUPPLIER').toUpperCase().trim(),
      deliveredAt: new Date(),
      receivedById: session.staffId,
      vehicleTemp,
      vehicleVerdict: vehicleVerdictValue,
      invoiceRef: body.invoiceRef ?? null,
      notes: body.notes ?? null,
    },
  })

  await prisma.deliveryItem.createMany({
    data: items.map((line) => ({
      deliveryId: delivery.id,
      inventoryItemId: line.inventoryItemId,
      itemName: String(line.itemName ?? 'ITEM').toUpperCase().trim(),
      storageType: line.storageType ?? 'AMBIENT',
      qty: line.qty ?? null,
      unit: line.unit ?? null,
      temp: line.temp ?? null,
      verdict: deliveryLineVerdict(line.temp, line.storageType ?? 'AMBIENT'),
      disposition: line.disposition ?? 'ACCEPTED',
      note: line.note ?? null,
    })),
  })

  // Failed lines raise DELIVERY_TEMP alerts — the manager sees them in the
  // Compliance ALERTS tab. Best-effort.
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
            venueId: session.venueId,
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
