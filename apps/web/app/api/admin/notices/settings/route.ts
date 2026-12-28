import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, type Prisma } from '@hospo-ops/db'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId, resolveScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { isNoticeResponseVisibilityInput, parseNoticeResponseVisibility } from '@/lib/notice-visibility'

// Venue-level per-role visibility for notice acknowledgements and staff-event
// RSVPs in the WORKER app. The admin Notices hub stays governed by
// `notices.notices.view`, so a manager cannot hide responses from themselves
// in administration. Null means the defaults.

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'notices.notices.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'notices.notices.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const [venue, canEdit] = await Promise.all([
    prisma.venue.findUnique({
      where: { id: scoped.venueId },
      select: { id: true, name: true, noticeResponseVisibility: true },
    }),
    canAccess(session, req, 'notices.notices.post'),
  ])
  if (!venue) return NextResponse.json({ error: 'VENUE NOT FOUND' }, { status: 404 })

  return NextResponse.json({
    venueId: venue.id,
    venueName: venue.name,
    canEdit,
    visibility: parseNoticeResponseVisibility(venue.noticeResponseVisibility),
  })
}

export async function PUT(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'notices.notices.post')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })

  // Accept either the visibility object itself or `{ visibility: {...} }`, but
  // never treat a sparse/unknown body as "reset everything to defaults".
  const source = body.visibility ?? body
  if (!isNoticeResponseVisibilityInput(source)) {
    return NextResponse.json({ error: 'VISIBILITY IS REQUIRED' }, { status: 400 })
  }

  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : undefined,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'notices.notices.post'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const venue = await prisma.venue.findUnique({
    where: { id: scoped.venueId },
    select: { id: true },
  })
  if (!venue) return NextResponse.json({ error: 'VENUE NOT FOUND' }, { status: 404 })

  const visibility = parseNoticeResponseVisibility(source)
  const json: Prisma.InputJsonObject = {
    noticeAcks: { ...visibility.noticeAcks },
    staffEventRsvps: { ...visibility.staffEventRsvps },
  }

  await prisma.venue.update({
    where: { id: scoped.venueId },
    data: { noticeResponseVisibility: json },
  })

  return NextResponse.json({ venueId: scoped.venueId, visibility })
}
