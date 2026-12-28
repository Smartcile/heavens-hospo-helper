import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { shiftDay } from '@/lib/date-nav'
import { zonedTimeToUtc } from '@/lib/weather'

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/

function isDateKey(value: string | null): value is string {
  if (!value || !DATE_KEY_RE.test(value)) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

// All clock-edit audit rows in a date range (the VIEW EDITS modal). Matches by
// edit time OR by the clock session's venue-local date, so a transfer done
// today on an earlier-dated clock is visible on that clock's day.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.clocks.view')
  if (denied) return denied

  // ?venueId= is a request, not a grant: a manager only reads their active
  // venue and an admin only reads a venue they can access (#326).
  const scoped = requireScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.clocks.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId
  const from = req.nextUrl.searchParams.get('from')
  const to = req.nextUrl.searchParams.get('to')
  const limit = Number(req.nextUrl.searchParams.get('limit') ?? 500)

  const where: Record<string, unknown> = {
    timeClock: { venueId, deletedAt: null },
  }
  const editedAt: Record<string, unknown> = {}
  if (from) {
    const start = new Date(from)
    editedAt.gte = start
  }
  if (to) {
    const end = new Date(to)
    end.setHours(23, 59, 59, 999)
    editedAt.lte = end
  }
  const hasEditedRange = Object.keys(editedAt).length > 0

  let clockInRange: Record<string, unknown> | null = null
  const fromKey = isDateKey(from) ? from : null
  const toKey = isDateKey(to) ? to : null
  if (fromKey || toKey) {
    const venue = await prisma.venue.findUnique({
      where: { id: venueId },
      select: { timezone: true },
    })
    const timezone =
      venue?.timezone?.trim() || process.env.DEFAULT_TIMEZONE?.trim() || 'Pacific/Auckland'
    const range: Record<string, unknown> = {}
    if (fromKey) range.gte = zonedTimeToUtc(fromKey, '00:00', timezone)
    if (toKey) {
      const endExclusive = zonedTimeToUtc(shiftDay(toKey, 1), '00:00', timezone)
      range.lte = new Date(endExclusive.getTime() - 1)
    }
    clockInRange = range
  }

  if (hasEditedRange && clockInRange) {
    where.OR = [{ editedAt }, { timeClock: { clockIn: clockInRange } }]
  } else if (hasEditedRange) {
    where.editedAt = editedAt
  } else if (clockInRange) {
    where.timeClock = { venueId, deletedAt: null, clockIn: clockInRange }
  }

  const edits = await prisma.timeClockEdit.findMany({
    where,
    include: {
      timeClock: {
        select: {
          clockIn: true,
          staff: { select: { firstName: true, lastName: true } },
        },
      },
    },
    orderBy: { editedAt: 'desc' },
    take: Math.min(limit, 2000),
  })

  // Additive labels so VIEW EDITS shows venue/role names instead of raw ids
  // for transfer audit rows (#542). Only queried when such rows are present.
  const venueIds = new Set<string>()
  const positionIds = new Set<string>()
  for (const edit of edits) {
    if (edit.field !== 'venueId' && edit.field !== 'positionId') continue
    const target = edit.field === 'venueId' ? venueIds : positionIds
    if (edit.oldValue) target.add(edit.oldValue)
    if (edit.newValue) target.add(edit.newValue)
  }
  const [venues, positions] = await Promise.all([
    venueIds.size > 0
      ? prisma.venue.findMany({
          where: { id: { in: [...venueIds] } },
          select: { id: true, name: true },
        })
      : Promise.resolve([] as { id: string; name: string }[]),
    positionIds.size > 0
      ? prisma.position.findMany({
          where: { id: { in: [...positionIds] } },
          select: { id: true, name: true },
        })
      : Promise.resolve([] as { id: string; name: string }[]),
  ])
  const venueNames = new Map(venues.map((venue) => [venue.id, venue.name]))
  const positionNames = new Map(positions.map((position) => [position.id, position.name]))
  const labelled = edits.map((edit) => {
    if (edit.field !== 'venueId' && edit.field !== 'positionId') return edit
    const names = edit.field === 'venueId' ? venueNames : positionNames
    return {
      ...edit,
      oldLabel: edit.oldValue ? names.get(edit.oldValue) ?? null : null,
      newLabel: edit.newValue ? names.get(edit.newValue) ?? null : null,
    }
  })

  return NextResponse.json(labelled)
}
