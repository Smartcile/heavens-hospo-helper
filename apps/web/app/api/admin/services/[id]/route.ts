import { NextRequest, NextResponse } from 'next/server'
import { getAccessibleVenueIds } from '@/lib/venue-scope'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { jsonOrNull } from '@/lib/furniture-server'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { adminServiceMenus, normaliseMenuIds } from '@/lib/service-menus'
import {
  loadLiveVenueMenuIds,
  replaceServiceMenuLinks,
  serviceMenusAdminInclude,
} from '@/lib/service-menus.server'

interface Params { params: { id: string } }

/** Shared guard: the service must exist, be live, and be in the caller's venue. */
async function loadScoped(id: string, accessibleVenueIds: readonly string[]) {
  const service = await prisma.service.findUnique({
    where: { id },
    select: { id: true, venueId: true, deletedAt: true },
  })
  if (!service || service.deletedAt) return { error: 'Not found', status: 404 as const }
  if (!accessibleVenueIds.includes(service.venueId)) {
    return { error: 'Forbidden', status: 403 as const }
  }
  return { service }
}

export async function GET(_req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'ops.services.view')
  if (denied) return denied

  const scoped = await loadScoped(params.id, getAccessibleVenueIds(session))
  if ('error' in scoped) return NextResponse.json({ error: scoped.error }, { status: scoped.status })
  if (!(await staffHasPermission(session.user.id, scoped.service.venueId, 'ops.services.view'))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const service = await prisma.service.findUnique({
    where: { id: params.id },
    include: {
      slots: { orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }] },
      exceptions: { orderBy: { date: 'asc' } },
      menus: serviceMenusAdminInclude,
      _count: { select: { orders: true } },
    },
  })

  if (!service) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  return NextResponse.json({
    ...service,
    menus: adminServiceMenus(service.menus ?? []),
  })
}

interface SlotInput { dayOfWeek: number; startTime: string; endTime: string; maxCovers: number }
interface ExceptionInput { date: string; closed: boolean; startTime: string | null; endTime: string | null; maxCovers: number | null }

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/

function isValidSlots(slots: SlotInput[]): string | null {
  if (slots.some((s) => !HHMM.test(s.startTime) || !HHMM.test(s.endTime))) {
    return 'Slot times must be HH:mm'
  }
  if (slots.some((s) => s.startTime >= s.endTime)) {
    return 'Slot start must be before its end'
  }
  if (slots.some((s) => s.dayOfWeek < 0 || s.dayOfWeek > 6 || s.maxCovers < 1)) {
    return 'Slot day or max covers is invalid'
  }
  const seen = new Set(slots.map((s) => `${s.dayOfWeek}|${s.startTime}`))
  if (seen.size !== slots.length) return 'Duplicate slot times on the same day'
  return null
}

/** Bookable-times list: every entry must be a valid HH:mm string. */
function isValidBookableTimes(times: unknown): times is string[] | null | undefined {
  if (times === null || times === undefined) return true
  if (!Array.isArray(times)) return false
  return times.every((t) => typeof t === 'string' && HHMM.test(t))
}

export async function PUT(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.services.edit')
  if (denied) return denied

  const scoped = await loadScoped(params.id, getAccessibleVenueIds(session))
  if ('error' in scoped) return NextResponse.json({ error: scoped.error }, { status: scoped.status })
  if (!(await staffHasPermission(session.user.id, scoped.service.venueId, 'ops.services.edit'))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const body = await req.json()

  const name = body.name !== undefined ? String(body.name).trim() : undefined
  if (name === '') return NextResponse.json({ error: 'Service name is required' }, { status: 400 })

  const slots: SlotInput[] = Array.isArray(body.slots) ? body.slots : []
  const slotError = isValidSlots(slots)
  if (slotError) return NextResponse.json({ error: slotError }, { status: 400 })

  const exceptions: ExceptionInput[] = Array.isArray(body.exceptions) ? body.exceptions : []
  const exDates = exceptions.map((e) => e.date)
  if (new Set(exDates).size !== exDates.length) {
    return NextResponse.json({ error: 'Duplicate exception dates' }, { status: 400 })
  }

  const interval = body.bookingIntervalMinutes !== undefined ? Number(body.bookingIntervalMinutes) : undefined
  if (interval !== undefined && (!Number.isInteger(interval) || interval < 5 || interval > 120)) {
    return NextResponse.json({ error: 'Booking interval must be 5-120 minutes' }, { status: 400 })
  }
  const bookableTimes = body.bookableTimes !== undefined ? body.bookableTimes : undefined
  if (!isValidBookableTimes(bookableTimes)) {
    return NextResponse.json({ error: 'Bookable times must be HH:mm strings' }, { status: 400 })
  }

  // The table plan must be a layout of the service's own venue — seating
  // against a foreign venue's tables would silently book someone else's.
  if (body.tablePlanSetupId) {
    const setup = await prisma.floorPlanSetup.findFirst({
      where: { id: body.tablePlanSetupId, deletedAt: null },
      select: { floorPlan: { select: { venueId: true } } },
    })
    if (!setup || setup.floorPlan.venueId !== scoped.service.venueId) {
      return NextResponse.json({ error: "Table plan must belong to the service's venue" }, { status: 400 })
    }
  }

  // Optional attached menus (#471): omitted = untouched, [] = clear, array =
  // replace set. Every id must be a live menu in the service's own venue.
  let menuIds: string[] | null = null
  if (body.menuIds !== undefined) {
    const parsed = normaliseMenuIds(body.menuIds)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    menuIds = parsed.menuIds
    if (menuIds.length > 0) {
      const live = await loadLiveVenueMenuIds(scoped.service.venueId, menuIds)
      if (menuIds.some((id) => !live.has(id))) {
        return NextResponse.json(
          { error: 'MENUS MUST BELONG TO THE SERVICE VENUE' },
          { status: 400 },
        )
      }
    }
  }

  // Slots and exceptions are replaced wholesale — nothing hangs off them.
  const service = await prisma.$transaction(async (tx) => {
    const updated = await tx.service.update({
      where: { id: params.id },
      data: {
        name: name ?? undefined,
        description: body.description !== undefined ? body.description || null : undefined,
        wooCategoryId: body.wooCategoryId !== undefined ? body.wooCategoryId || null : undefined,
        wooCategoryName: body.wooCategoryName !== undefined ? body.wooCategoryName || null : undefined,
        requiresBooking: body.requiresBooking !== undefined ? !!body.requiresBooking : undefined,
        isActive: body.isActive !== undefined ? !!body.isActive : undefined,
        sortOrder: body.sortOrder !== undefined ? Number(body.sortOrder) || 0 : undefined,
        tablePlanSetupId: body.tablePlanSetupId !== undefined ? body.tablePlanSetupId || null : undefined,
        bookingIntervalMinutes: interval !== undefined ? interval : undefined,
        bookableTimes: bookableTimes !== undefined
          ? jsonOrNull(Array.isArray(bookableTimes) && bookableTimes.length > 0 ? bookableTimes : null)
          : undefined,
      },
    })

    await tx.serviceSlot.deleteMany({ where: { serviceId: params.id } })
    if (slots.length > 0) {
      await tx.serviceSlot.createMany({
        data: slots.map((s) => ({ serviceId: params.id, ...s })),
      })
    }

    await tx.serviceException.deleteMany({ where: { serviceId: params.id } })
    if (exceptions.length > 0) {
      await tx.serviceException.createMany({
        data: exceptions.map((e) => ({
          serviceId: params.id,
          date: new Date(e.date + 'T00:00:00.000Z'),
          closed: e.closed,
          startTime: e.closed ? null : e.startTime,
          endTime: e.closed ? null : e.endTime,
          maxCovers: e.closed ? null : e.maxCovers,
        })),
      })
    }

    if (menuIds !== null) {
      await replaceServiceMenuLinks(tx, params.id, menuIds)
    }

    return updated
  })

  return NextResponse.json(service)
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'ops.services.delete')
  if (denied) return denied

  const scoped = await loadScoped(params.id, getAccessibleVenueIds(session))
  if ('error' in scoped) return NextResponse.json({ error: scoped.error }, { status: scoped.status })
  if (!(await staffHasPermission(session.user.id, scoped.service.venueId, 'ops.services.delete'))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  await prisma.$transaction([
    prisma.serviceSlot.deleteMany({ where: { serviceId: params.id } }),
    prisma.serviceException.deleteMany({ where: { serviceId: params.id } }),
    prisma.serviceMenu.updateMany({
      where: { serviceId: params.id, deletedAt: null },
      data: { deletedAt: new Date() },
    }),
    prisma.service.update({
      where: { id: params.id },
      data: { deletedAt: new Date(), isActive: false },
    }),
  ])

  return NextResponse.json({ success: true })
}
