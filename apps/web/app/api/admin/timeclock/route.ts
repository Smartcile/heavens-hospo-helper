import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveClockPosition } from '@/lib/clock-position.server'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { shiftDay } from '@/lib/date-nav'
import { zonedTimeToUtc } from '@/lib/weather'
import { isOperationalWorkProfile } from '@/lib/staff-profile'
import { loadClockRosterWarnings } from '@/lib/clock-roster.server'

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/

function isDateKey(value: string): boolean {
  if (!DATE_KEY_RE.test(value)) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

const staffSelect = {
  select: {
    firstName: true,
    lastName: true,
    workProfile: true,
    department: { select: { name: true } },
    positions: { select: { position: { select: { id: true, name: true, colour: true } } } },
  },
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.clocks.view')
  if (denied) return denied

  const url = req.nextUrl
  const activeOnly = url.searchParams.get('active') === '1'
  const showDeleted = url.searchParams.get('deleted') === '1'
  const statusFilter = url.searchParams.get('status') // PENDING | APPROVED | REJECTED
  // A manager reads only their validated active venue; ADMIN only a venue they
  // can access (#326).
  const scoped = requireScopedVenueId(session, req, url.searchParams.get('venueId'))
  if ('error' in scoped) {
    return NextResponse.json(
      { error: scoped.error === 'VENUE_REQUIRED' ? 'VENUE IS REQUIRED' : 'Forbidden' },
      { status: scoped.error === 'VENUE_REQUIRED' ? 400 : 403 },
    )
  }
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.clocks.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId
  const from = url.searchParams.get('from')
  const to = url.searchParams.get('to')
  const limit = Number(url.searchParams.get('limit') ?? 500)

  const where: Record<string, unknown> = { venueId }
  if (showDeleted) {
    where.deletedAt = { not: null }
  } else {
    where.deletedAt = null
  }
  if (activeOnly) {
    where.isActive = true
  }
  if (statusFilter) {
    where.approvalStatus = statusFilter
  }
  if (from || to) {
    // Day bounds are interpreted in the VENUE timezone, not UTC/server-local:
    // a UTC `new Date('YYYY-MM-DD')` hides NZ morning sessions (an imported
    // SwiftPOS 08:00 NZDT clock is 19:00Z the previous UTC day).
    const venue = await prisma.venue.findUnique({
      where: { id: venueId },
      select: { timezone: true },
    })
    const timezone = venue?.timezone || process.env.DEFAULT_TIMEZONE || 'Pacific/Auckland'
    if (from) {
      const fromBound = isDateKey(from)
        ? zonedTimeToUtc(from, '00:00', timezone)
        : new Date(from)
      where.clockIn = { ...(where.clockIn as Record<string, unknown> ?? {}), gte: fromBound }
    }
    if (to) {
      let toBound: Date
      if (isDateKey(to)) {
        toBound = new Date(zonedTimeToUtc(shiftDay(to, 1), '00:00', timezone).getTime() - 1)
      } else {
        toBound = new Date(to)
        toBound.setHours(23, 59, 59, 999)
      }
      where.clockIn = { ...(where.clockIn as Record<string, unknown> ?? {}), lte: toBound }
    }
  }

  const sessions = await prisma.timeClock.findMany({
    where,
    include: {
      staff: staffSelect,
      // The clock's own paid role (#580) — the ROLE column must not infer it
      // from the staff member's first position once per-clock roles exist.
      position: { select: { id: true, name: true } },
    },
    orderBy: { clockIn: 'desc' },
    take: Math.min(limit, 2000),
  })

  // Role selection on manual create (+ ADD CLOCK) stays roster-resolved (#580:
  // no role picker) — `resolveClockPosition` above remains the only source.

  // Advisory roster warning (#542) — only for the Clocks list (not the
  // active-only calendar lookup or the deleted-history view). Enrichment is
  // best-effort: a failure never breaks the clocks response.
  if (!activeOnly && !showDeleted && sessions.length > 0) {
    try {
      const warnings = await loadClockRosterWarnings({
        venueId,
        sessions: sessions.map((row) => ({
          id: row.id,
          staffId: row.staffId,
          clockIn: row.clockIn,
          clockOut: row.clockOut,
        })),
      })
      return NextResponse.json(
        sessions.map((row) => ({
          ...row,
          rosterWarning: warnings.get(row.id) ?? null,
        })),
      )
    } catch {
      return NextResponse.json(sessions)
    }
  }

  return NextResponse.json(sessions)
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req as NextRequest, 'team.clocks.manual')
  if (denied) return denied

  const body = await req.json()
  const { staffId, clockIn, clockOut, note, breaksMinutes } = body

  if (!staffId || !clockIn) {
    return NextResponse.json({ error: 'STAFF AND CLOCK-IN TIME ARE REQUIRED' }, { status: 400 })
  }

  // A manager writes only their validated active venue (#326). The staff member
  // must belong to that same venue.
  const scoped = requireScopedVenueId(session, req as NextRequest)
  if ('error' in scoped) {
    return NextResponse.json(
      { error: scoped.error === 'VENUE_REQUIRED' ? 'VENUE IS REQUIRED' : 'Forbidden' },
      { status: scoped.error === 'VENUE_REQUIRED' ? 400 : 403 },
    )
  }
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.clocks.manual'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const staff = await prisma.staff.findUnique({ where: { id: staffId }, select: { venueId: true, workProfile: true } })
  if (!staff || staff.venueId !== venueId) {
    return NextResponse.json({ error: 'Staff not found' }, { status: 404 })
  }
  if (!isOperationalWorkProfile(staff.workProfile)) {
    return NextResponse.json({ error: 'ADMIN ACCESS ONLY PROFILES ARE NOT ROSTERED' }, { status: 400 })
  }

  const clockInDate = new Date(clockIn)
  const tc = await prisma.timeClock.create({
    data: {
      staffId,
      venueId,
      positionId: await resolveClockPosition(staffId, venueId, clockInDate),
      clockIn: clockInDate,
      clockOut: clockOut ? new Date(clockOut) : null,
      isActive: !clockOut,
      geoValid: true,
      note: note?.trim() || 'MANUAL ENTRY',
      source: 'ADMIN',
      approvalStatus: 'APPROVED', // manager-entered entries are pre-approved
      approvedById: session.user.id,
      approvedAt: new Date(),
      breaksMinutes: Math.max(0, Math.round(Number(breaksMinutes) || 0)),
    },
    include: { staff: staffSelect },
  })

  return NextResponse.json(tc, { status: 201 })
}
