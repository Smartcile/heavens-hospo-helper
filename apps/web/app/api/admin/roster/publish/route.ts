import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'

// Publish (or unpublish) every shift in a date range — the roster's
// PUBLISHED/DRAFT dropdown. Published shifts become visible to workers.
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.roster.publish')
  if (denied) return denied

  const body = await req.json()
  const { start, end, published } = body as { venueId?: string; start: string; end: string; published: boolean }

  if (!start || !end) {
    return NextResponse.json({ error: 'VENUE, START AND END ARE REQUIRED' }, { status: 400 })
  }

  // A manager can only publish their validated active venue; ADMIN must name a
  // venue they can access (#326).
  const scoped = requireScopedVenueId(session, req, typeof body.venueId === 'string' ? body.venueId : null)
  if ('error' in scoped) {
    return NextResponse.json(
      { error: scoped.error === 'VENUE_REQUIRED' ? 'VENUE IS REQUIRED' : 'Forbidden' },
      { status: scoped.error === 'VENUE_REQUIRED' ? 400 : 403 },
    )
  }
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.roster.publish'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const startDate = new Date(`${start}T00:00:00Z`)
  const endDate = new Date(`${end}T23:59:59Z`)

  const result = await prisma.shift.updateMany({
    where: { venueId, deletedAt: null, date: { gte: startDate, lte: endDate } },
    data: { status: published ? 'PUBLISHED' : 'DRAFT' },
  })

  return NextResponse.json({ updated: result.count })
}
