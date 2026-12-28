import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { normaliseGroupInput } from '@/lib/customer-groups'
import {
  customerGroupInclude,
  customerGroupView,
  validateParkingTypeLink,
} from '@/lib/customer-groups.server'
import { syncCustomerGroupToParking } from '@/lib/customer-group-parking.server'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'customers.customers.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'customers.customers.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const groups = await prisma.customerGroup.findMany({
    where: { venueId: scoped.venueId, deletedAt: null },
    include: customerGroupInclude,
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  })
  return NextResponse.json({ venueId: scoped.venueId, groups: groups.map(customerGroupView) })
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'customers.customers.edit')
  if (denied) return denied

  const body = await req.json().catch(() => ({}))
  const scoped = resolveScopedVenueId(session, req, typeof body.venueId === 'string' ? body.venueId : undefined)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'customers.customers.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const parsed = normaliseGroupInput(body)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 422 })
  const value = parsed.value

  const link = await validateParkingTypeLink(scoped.venueId, value.parkingTypeId)
  if (!link.ok) return NextResponse.json({ error: link.error }, { status: link.status })

  const existing = await prisma.customerGroup.findFirst({
    where: { venueId: scoped.venueId, slug: value.slug },
  })
  if (existing && !existing.deletedAt) {
    return NextResponse.json({ error: 'A DATABASE WITH THAT SLUG ALREADY EXISTS' }, { status: 409 })
  }

  const data = {
    venueId: scoped.venueId,
    name: value.name,
    slug: value.slug,
    kind: value.kind,
    description: value.description,
    colour: value.colour,
    isActive: value.isActive,
    sortOrder: value.sortOrder,
    parkingTypeId: value.parkingTypeId,
    swiftPosTypeActive: value.mapping.typeActive,
    swiftPosStatusActive: value.mapping.statusActive,
    swiftPosTypeRemoved: value.mapping.typeRemoved,
    swiftPosStatusRemoved: value.mapping.statusRemoved,
    swiftPosGroupCode: value.mapping.groupCode,
    exportEncoding: value.mapping.exportEncoding,
    deletedAt: null,
  }

  const group = existing
    ? await prisma.customerGroup.update({
        where: { id: existing.id },
        data: {
          ...data,
          areas: {
            deleteMany: {},
            create: value.areas.map((area) => ({ area })),
          },
        },
        include: customerGroupInclude,
      })
    : await prisma.customerGroup.create({
        data: {
          ...data,
          areas: { create: value.areas.map((area) => ({ area })) },
        },
        include: customerGroupInclude,
      })

  let parkingSync = null
  try {
    parkingSync = await syncCustomerGroupToParking(scoped.venueId, group.id)
  } catch (error) {
    console.error('customer database parking sync failed (non-blocking):', error)
  }

  return NextResponse.json(
    { group: customerGroupView(group), parkingSync },
    { status: existing ? 200 : 201 },
  )
}
