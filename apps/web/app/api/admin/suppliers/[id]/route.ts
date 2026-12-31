import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { sessionCanAccessVenue } from '@/lib/venue-scope'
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
import { parseGroupIds } from '@/lib/supplier-groups'
import { withoutSupplierPortalSecret } from '@/lib/supplier-portal'

function cleanText(value: unknown): string | null {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  return text ? text : null
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.edit')
  if (denied) return denied

  const supplier = await prisma.supplier.findFirst({
    where: { id: params.id, deletedAt: null },
    select: {
      id: true,
      venueId: true,
      deliveryWindowFrom: true,
      deliveryWindowTo: true,
      orderCutoffDay: true,
      orderCutoffTime: true,
    },
  })
  if (!supplier) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, supplier.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, supplier.venueId, 'ops.inventory.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await req.json()
  const { name, contact, email, phone, notes, dropOffGuideId } = body
  const data: Record<string, unknown> = {}
  if (name !== undefined) data.name = String(name).toUpperCase().trim()
  if (contact !== undefined) data.contact = contact || null
  if (email !== undefined) data.email = email || null
  if (phone !== undefined) data.phone = phone || null
  if (notes !== undefined) data.notes = notes || null

  if (body.deliveryDays !== undefined) {
    const parsed = parseWeekdays(
      body.deliveryDays === null ? [] : body.deliveryDays,
      'DELIVERY DAYS',
    )
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    data.deliveryDays = parsed.value
  }
  if (body.orderingDays !== undefined) {
    const parsed = parseWeekdays(
      body.orderingDays === null ? [] : body.orderingDays,
      'ORDERING DAYS',
    )
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    data.orderingDays = parsed.value
  }
  if (body.minimumDeliverySpend !== undefined) {
    const parsed = parseOptionalMoney(body.minimumDeliverySpend, 'MINIMUM DELIVERY SPEND')
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    data.minimumDeliverySpend = parsed.value
  }
  if (body.minimumOrderQty !== undefined) {
    const parsed = parseOptionalQty(body.minimumOrderQty, 'MINIMUM ORDER QTY')
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    data.minimumOrderQty = parsed.value
  }
  if (body.freightCharge !== undefined) {
    const parsed = parseOptionalMoney(body.freightCharge, 'FREIGHT CHARGE')
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    data.freightCharge = parsed.value
  }
  if (body.freightFreeThreshold !== undefined) {
    const parsed = parseOptionalMoney(body.freightFreeThreshold, 'FREIGHT-FREE THRESHOLD')
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    data.freightFreeThreshold = parsed.value
  }
  if (body.repName !== undefined) data.repName = cleanText(body.repName)
  if (body.repRole !== undefined) data.repRole = cleanText(body.repRole)
  if (body.repEmail !== undefined) data.repEmail = cleanText(body.repEmail)
  if (body.repPhone !== undefined) data.repPhone = cleanText(body.repPhone)

  if (body.leadTimeDays !== undefined) {
    const parsed = parseOptionalLeadTimeDays(body.leadTimeDays)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    data.leadTimeDays = parsed.value
  }
  if (body.deliveryWindowFrom !== undefined || body.deliveryWindowTo !== undefined) {
    let mergedFrom: string | null = supplier.deliveryWindowFrom ?? null
    let mergedTo: string | null = supplier.deliveryWindowTo ?? null
    if (body.deliveryWindowFrom !== undefined) {
      const parsed = parseOptionalTimeHHmm(body.deliveryWindowFrom, 'DELIVERY WINDOW FROM')
      if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
      mergedFrom = parsed.value
      data.deliveryWindowFrom = parsed.value
    }
    if (body.deliveryWindowTo !== undefined) {
      const parsed = parseOptionalTimeHHmm(body.deliveryWindowTo, 'DELIVERY WINDOW TO')
      if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
      mergedTo = parsed.value
      data.deliveryWindowTo = parsed.value
    }
    // A one-sided patch must not leave a half-set window against the stored row.
    const window = validateDeliveryWindow(mergedFrom, mergedTo)
    if (!window.ok) return NextResponse.json({ error: window.error }, { status: 400 })
  }
  if (body.deliveryMethod !== undefined) {
    const parsed = parseDeliveryMethod(body.deliveryMethod)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    data.deliveryMethod = parsed.value
  }
  if (body.orderCutoffDay !== undefined || body.orderCutoffTime !== undefined) {
    let mergedDay: number | null = supplier.orderCutoffDay ?? null
    let mergedTime: string | null = supplier.orderCutoffTime ?? null
    if (body.orderCutoffDay !== undefined) {
      const parsed = parseOptionalCutoffDay(body.orderCutoffDay)
      if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
      mergedDay = parsed.value
      data.orderCutoffDay = parsed.value
    }
    if (body.orderCutoffTime !== undefined) {
      const parsed = parseOptionalTimeHHmm(body.orderCutoffTime, 'ORDER CUT-OFF TIME')
      if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
      mergedTime = parsed.value
      data.orderCutoffTime = parsed.value
    }
    const cutoff = validateOrderCutoff(mergedDay, mergedTime)
    if (!cutoff.ok) return NextResponse.json({ error: cutoff.error }, { status: 400 })
  }
  if (body.orderingMethods !== undefined) {
    const parsed = parseOrderingMethods(
      body.orderingMethods === null ? [] : body.orderingMethods,
    )
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    data.orderingMethods = parsed.value
  }
  if (body.orderingUrl !== undefined) {
    const parsed = parseOptionalHttpUrl(body.orderingUrl)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    data.orderingUrl = parsed.value
  }
  if (body.orderingNotes !== undefined) data.orderingNotes = cleanText(body.orderingNotes)

  // A supplier may only point at a live SUPPLIER_INFO guide in its own venue.
  // DRAFT is allowed on purpose — the supplier screen warns "PUBLISH TO SHOW
  // WORKERS" and the worker delivery screen hides it until published.
  if (dropOffGuideId !== undefined) {
    if (dropOffGuideId) {
      const guide = await prisma.guide.findFirst({
        where: {
          id: String(dropOffGuideId),
          venueId: supplier.venueId,
          deletedAt: null,
          guideType: 'SUPPLIER_INFO',
        },
        select: { id: true },
      })
      if (!guide) {
        return NextResponse.json(
          { error: 'DROP-OFF GUIDE MUST BE A LIVE SUPPLIER INFO GUIDE IN THIS VENUE' },
          { status: 400 },
        )
      }
      data.dropOffGuideId = guide.id
    } else {
      data.dropOffGuideId = null
    }
  }

  let groupIds: string[] | undefined
  if (body.groupIds !== undefined) {
    const parsed = parseGroupIds(body.groupIds)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    groupIds = parsed.value
    if (groupIds.length > 0) {
      const liveGroups = await prisma.supplierGroup.findMany({
        where: { id: { in: groupIds }, venueId: supplier.venueId, deletedAt: null },
        select: { id: true },
      })
      if (liveGroups.length !== groupIds.length) {
        return NextResponse.json(
          { error: 'MASTER GROUPS MUST BE LIVE GROUPS IN THIS VENUE' },
          { status: 400 },
        )
      }
    }
  }

  const include = {
    dropOffGuide: { select: { id: true, title: true, status: true, guideType: true } },
  } as const

  // Omitted groupIds leave memberships untouched (drop-off-only saves never
  // wipe groups); [] clears; an array replaces in one transaction.
  const updated =
    groupIds === undefined
      ? await prisma.supplier.update({
          where: { id: params.id },
          data,
          include,
        })
      : await prisma.$transaction(async (tx) => {
          await tx.supplierGroupMember.deleteMany({ where: { supplierId: params.id } })
          if (groupIds.length > 0) {
            await tx.supplierGroupMember.createMany({
              data: groupIds.map((supplierGroupId) => ({
                supplierId: params.id,
                supplierGroupId,
              })),
            })
          }
          return tx.supplier.update({
            where: { id: params.id },
            data,
            include,
          })
        })
  return NextResponse.json(withoutSupplierPortalSecret(updated))
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'ops.inventory.delete')
  if (denied) return denied

  const supplier = await prisma.supplier.findFirst({
    where: { id: params.id, deletedAt: null },
    select: { id: true, venueId: true },
  })
  if (!supplier) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, supplier.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, supplier.venueId, 'ops.inventory.delete'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const now = new Date()
  await prisma.supplier.update({ where: { id: params.id }, data: { deletedAt: now } })
  // Stale ordering-portal logins must not reappear if the supplier is revived
  // later; soft-delete its live accounts with it.
  await prisma.supplierOrderingAccount.updateMany({
    where: { supplierId: params.id, deletedAt: null },
    data: { deletedAt: now },
  })
  return NextResponse.json({ success: true })
}
