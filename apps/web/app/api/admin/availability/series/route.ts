import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { getAccessibleVenueIds, resolveScopedVenueId } from '@/lib/venue-scope'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { formatDateKey } from '@/lib/scheduling'
import { isOperationalWorkProfile } from '@/lib/staff-profile'

type SessionLike = {
  user: { venueId: string; availableVenueIds: string[] }
}

function resolveVenueId(session: SessionLike, req: NextRequest, requested?: string | null): string | null {
  const scoped = resolveScopedVenueId(session, req, requested)
  return 'error' in scoped ? null : scoped.venueId
}

/** An ADMIN may only act on a venue they can access; a MANAGER is locked by
 *  `getManagerVenueId` above. */
function forbiddenVenue(session: SessionLike, venueId: string): boolean {
  return !getAccessibleVenueIds(session).includes(venueId)
}

/**
 * Every occurrence of a series with its current lock state, for the DELETE
 * SERIES per-date review (#264 PR 2).
 *
 * This is the read half formerly served by `GET /unlock-series`. There is no
 * series-wide unlock any more — locking is day-level only. The route stays so
 * DELETE SERIES can still name exactly which days it will remove/unlock.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.availability.view')
  if (denied) return denied

  const url = req.nextUrl
  const staffId = url.searchParams.get('staffId')
  const seriesId = url.searchParams.get('seriesId')
  const requestedVenueId = url.searchParams.get('venueId')
  const venueId = resolveVenueId(session, req, requestedVenueId)
  if (!venueId) {
    if (requestedVenueId && forbiddenVenue(session, requestedVenueId)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    return NextResponse.json({ error: 'venueId is required' }, { status: 400 })
  }
  if (!(await staffHasPermission(session.user.id, venueId, 'team.availability.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (forbiddenVenue(session, venueId)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!staffId) return NextResponse.json({ error: 'staffId is required' }, { status: 400 })
  if (!seriesId) return NextResponse.json({ error: 'seriesId is required' }, { status: 400 })

  const staff = await prisma.staff.findFirst({
    where: { id: staffId, venueId, deletedAt: null },
    select: { id: true, workProfile: true },
  })
  if (!staff) return NextResponse.json({ error: 'STAFF NOT FOUND' }, { status: 404 })
  if (!isOperationalWorkProfile(staff.workProfile)) {
    return NextResponse.json({ error: 'ADMIN ACCESS ONLY PROFILES ARE NOT ROSTERED' }, { status: 400 })
  }

  const rows = await prisma.staffAvailability.findMany({
    where: { staffId, venueId, seriesId, deletedAt: null },
    select: { date: true, lockedAt: true, lockedReason: true },
    orderBy: { date: 'asc' },
  })
  if (rows.length === 0) return NextResponse.json({ error: 'SERIES NOT FOUND' }, { status: 404 })

  const dates = rows.map((r) => ({
    date: formatDateKey(r.date),
    locked: !!r.lockedAt,
    lockedAt: r.lockedAt ? r.lockedAt.toISOString() : null,
    lockedReason: r.lockedReason ?? null,
  }))

  return NextResponse.json({
    staffId,
    seriesId,
    total: dates.length,
    lockedCount: dates.filter((d) => d.locked).length,
    dates,
  })
}
