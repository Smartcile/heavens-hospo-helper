import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { isVenueLocked, requireScopedVenueId, sessionCanAccessVenue } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import {
  parseDeliveryMethod,
  parseOptionalCutoffDay,
  parseOptionalHttpUrl,
  parseOptionalLeadTimeDays,
  parseOptionalMoney,
  parseOptionalQty,
  parseOptionalTimeHHmm,
  parseOrderingMethods,
  parseWeekdays,
  validateDeliveryWindow,
  validateOrderCutoff,
} from '@/lib/supplier-terms'
import { parseGroupIds, sortSupplierGroups, type SupplierGroupRef } from '@/lib/supplier-groups'
import { guideShareLinkForRow } from '@/lib/guide-share.server'
import { withoutSupplierPortalSecret } from '@/lib/supplier-portal'

function cleanText(value: unknown): string | null {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  return text ? text : null
}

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
  const suppliers = await prisma.supplier.findMany({
    where: { venueId, deletedAt: null },
    include: {
      dropOffGuide: {
        select: {
          id: true,
          title: true,
          status: true,
          guideType: true,
          deletedAt: true,
          shareEnabled: true,
          shareToken: true,
        },
      },
      supplierGroups: {
        where: { supplierGroup: { deletedAt: null } },
        select: {
          supplierGroup: {
            select: {
              id: true,
              name: true,
              departmentId: true,
              sortOrder: true,
              isActive: true,
              department: { select: { name: true } },
            },
          },
        },
      },
    },
    orderBy: { name: 'asc' },
  })
  // Only a live SUPPLIER_INFO guide is drop-off info. A soft-deleted or
  // re-typed guide must never make Settings advertise instructions the worker
  // delivery screen would hide.
  return NextResponse.json(
    suppliers.map(({ dropOffGuide, supplierGroups, ...supplier }) => {
      const groups: SupplierGroupRef[] = sortSupplierGroups(
        (supplierGroups ?? []).map((membership) => ({
          id: membership.supplierGroup.id,
          name: membership.supplierGroup.name,
          departmentId: membership.supplierGroup.departmentId,
          departmentName: membership.supplierGroup.department?.name ?? '',
          sortOrder: membership.supplierGroup.sortOrder,
          isActive: membership.supplierGroup.isActive,
        })),
      )
      return {
        ...withoutSupplierPortalSecret(supplier),
        groups,
        dropOffGuide:
          dropOffGuide && !dropOffGuide.deletedAt && dropOffGuide.guideType === 'SUPPLIER_INFO'
            ? {
                id: dropOffGuide.id,
                title: dropOffGuide.title,
                status: dropOffGuide.status,
                guideType: dropOffGuide.guideType,
                shareEnabled: !!dropOffGuide.shareEnabled,
                shareUrl: guideShareLinkForRow(dropOffGuide, req),
              }
            : null,
      }
    }),
  )
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.create')
  if (denied) return denied

  const body = await req.json()
  const { name, contact, email, phone, notes, venueId: bodyVenueId } = body
  if (!name?.trim()) return NextResponse.json({ error: 'name is required' }, { status: 400 })

  const deliveryDays = parseWeekdays(body.deliveryDays ?? [], 'DELIVERY DAYS')
  if (!deliveryDays.ok) return NextResponse.json({ error: deliveryDays.error }, { status: 400 })
  const orderingDays = parseWeekdays(body.orderingDays ?? [], 'ORDERING DAYS')
  if (!orderingDays.ok) return NextResponse.json({ error: orderingDays.error }, { status: 400 })
  const minimumDeliverySpend = parseOptionalMoney(body.minimumDeliverySpend, 'MINIMUM DELIVERY SPEND')
  if (!minimumDeliverySpend.ok) {
    return NextResponse.json({ error: minimumDeliverySpend.error }, { status: 400 })
  }
  const minimumOrderQty = parseOptionalQty(body.minimumOrderQty, 'MINIMUM ORDER QTY')
  if (!minimumOrderQty.ok) {
    return NextResponse.json({ error: minimumOrderQty.error }, { status: 400 })
  }
  const freightCharge = parseOptionalMoney(body.freightCharge, 'FREIGHT CHARGE')
  if (!freightCharge.ok) return NextResponse.json({ error: freightCharge.error }, { status: 400 })
  const freightFreeThreshold = parseOptionalMoney(
    body.freightFreeThreshold,
    'FREIGHT-FREE THRESHOLD',
  )
  if (!freightFreeThreshold.ok) {
    return NextResponse.json({ error: freightFreeThreshold.error }, { status: 400 })
  }

  const leadTimeDays = parseOptionalLeadTimeDays(body.leadTimeDays)
  if (!leadTimeDays.ok) return NextResponse.json({ error: leadTimeDays.error }, { status: 400 })
  const deliveryWindowFrom = parseOptionalTimeHHmm(body.deliveryWindowFrom, 'DELIVERY WINDOW FROM')
  if (!deliveryWindowFrom.ok) {
    return NextResponse.json({ error: deliveryWindowFrom.error }, { status: 400 })
  }
  const deliveryWindowTo = parseOptionalTimeHHmm(body.deliveryWindowTo, 'DELIVERY WINDOW TO')
  if (!deliveryWindowTo.ok) {
    return NextResponse.json({ error: deliveryWindowTo.error }, { status: 400 })
  }
  const deliveryWindow = validateDeliveryWindow(deliveryWindowFrom.value, deliveryWindowTo.value)
  if (!deliveryWindow.ok) return NextResponse.json({ error: deliveryWindow.error }, { status: 400 })
  const deliveryMethod = parseDeliveryMethod(body.deliveryMethod)
  if (!deliveryMethod.ok) return NextResponse.json({ error: deliveryMethod.error }, { status: 400 })
  const orderCutoffDay = parseOptionalCutoffDay(body.orderCutoffDay)
  if (!orderCutoffDay.ok) return NextResponse.json({ error: orderCutoffDay.error }, { status: 400 })
  const orderCutoffTime = parseOptionalTimeHHmm(body.orderCutoffTime, 'ORDER CUT-OFF TIME')
  if (!orderCutoffTime.ok) {
    return NextResponse.json({ error: orderCutoffTime.error }, { status: 400 })
  }
  const orderCutoff = validateOrderCutoff(orderCutoffDay.value, orderCutoffTime.value)
  if (!orderCutoff.ok) return NextResponse.json({ error: orderCutoff.error }, { status: 400 })
  const orderingMethods = parseOrderingMethods(body.orderingMethods ?? [])
  if (!orderingMethods.ok) {
    return NextResponse.json({ error: orderingMethods.error }, { status: 400 })
  }
  const orderingUrl = parseOptionalHttpUrl(body.orderingUrl)
  if (!orderingUrl.ok) return NextResponse.json({ error: orderingUrl.error }, { status: 400 })

  let groupIds: string[] | undefined
  if (body.groupIds !== undefined) {
    const parsed = parseGroupIds(body.groupIds)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    groupIds = parsed.value
  }

  const scoped = requireScopedVenueId(session, req, typeof bodyVenueId === 'string' ? bodyVenueId : null)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  if (groupIds && groupIds.length > 0) {
    const liveGroups = await prisma.supplierGroup.findMany({
      where: { id: { in: groupIds }, venueId, deletedAt: null },
      select: { id: true },
    })
    if (liveGroups.length !== groupIds.length) {
      return NextResponse.json(
        { error: 'MASTER GROUPS MUST BE LIVE GROUPS IN THIS VENUE' },
        { status: 400 },
      )
    }
  }

  const supplier = await prisma.supplier.create({
    data: {
      venueId,
      name: name.toUpperCase().trim(),
      contact: contact || null,
      email: email || null,
      phone: phone || null,
      notes: notes || null,
      deliveryDays: deliveryDays.value,
      orderingDays: orderingDays.value,
      minimumDeliverySpend: minimumDeliverySpend.value,
      minimumOrderQty: minimumOrderQty.value,
      freightCharge: freightCharge.value,
      freightFreeThreshold: freightFreeThreshold.value,
      repName: cleanText(body.repName),
      repRole: cleanText(body.repRole),
      repEmail: cleanText(body.repEmail),
      repPhone: cleanText(body.repPhone),
      leadTimeDays: leadTimeDays.value,
      deliveryWindowFrom: deliveryWindow.value.from,
      deliveryWindowTo: deliveryWindow.value.to,
      deliveryMethod: deliveryMethod.value,
      orderCutoffDay: orderCutoff.value.day,
      orderCutoffTime: orderCutoff.value.time,
      orderingMethods: orderingMethods.value,
      orderingUrl: orderingUrl.value,
      orderingNotes: cleanText(body.orderingNotes),
      ...(groupIds && groupIds.length > 0
        ? {
            supplierGroups: {
              create: groupIds.map((supplierGroupId) => ({ supplierGroupId })),
            },
          }
        : {}),
    },
  })
  return NextResponse.json(withoutSupplierPortalSecret(supplier), { status: 201 })
}
