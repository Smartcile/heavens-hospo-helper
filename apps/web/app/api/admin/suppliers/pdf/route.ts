import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { isVenueLocked, sessionCanAccessVenue } from '@/lib/venue-scope'
import {
  generateSupplierListPdf,
  supplierListPdfToBuffer,
  supplierListFileName,
} from '@/lib/supplier-list-pdf'
import { sortSupplierGroups } from '@/lib/supplier-groups'

/**
 * GET /api/admin/suppliers/pdf?venueId=
 *
 * Printable A4 landscape supplier directory. Guard `ops.inventory.view` and
 * venue scope mirror GET /api/admin/suppliers. Includes every non-deleted
 * supplier (inactive marked INACTIVE), ordered by name; notes are omitted.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  const venueId = isVenueLocked(session)
    ? session.user.venueId
    : req.nextUrl.searchParams.get('venueId') || session.user.venueId

  if (!sessionCanAccessVenue(session, venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.inventory.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const [venue, suppliers] = await Promise.all([
    prisma.venue.findUnique({ where: { id: venueId }, select: { name: true } }),
    prisma.supplier.findMany({
      where: { venueId, deletedAt: null },
      orderBy: { name: 'asc' },
      include: {
        supplierGroups: {
          where: { supplierGroup: { deletedAt: null } },
          select: {
            supplierGroup: { select: { name: true, sortOrder: true } },
          },
        },
      },
    }),
  ])

  const generatedAt = new Date().toISOString()
  const doc = generateSupplierListPdf({
    venueName: venue?.name ?? 'VENUE',
    generatedAt,
    suppliers: suppliers.map((supplier) => ({
      name: supplier.name,
      isActive: supplier.isActive,
      contact: supplier.contact,
      email: supplier.email,
      phone: supplier.phone,
      deliveryDays: supplier.deliveryDays ?? [],
      orderingDays: supplier.orderingDays ?? [],
      minimumDeliverySpend: supplier.minimumDeliverySpend,
      minimumOrderQty: supplier.minimumOrderQty,
      freightCharge: supplier.freightCharge,
      freightFreeThreshold: supplier.freightFreeThreshold,
      repName: supplier.repName,
      repRole: supplier.repRole,
      repEmail: supplier.repEmail,
      repPhone: supplier.repPhone,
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
        (supplier.supplierGroups ?? []).map((membership) => membership.supplierGroup),
      ).map((group) => ({ name: group.name })),
    })),
  })
  const buffer = Buffer.from(supplierListPdfToBuffer(doc))

  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${supplierListFileName(generatedAt.slice(0, 10))}"`,
      'Cache-Control': 'private, no-store',
    },
  })
}
