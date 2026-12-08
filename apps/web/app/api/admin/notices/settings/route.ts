import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, type Prisma } from '@hospo-ops/db'
import { guardAccess } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { parseNoticeResponseVisibility } from '@/lib/notice-visibility'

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

  const venue = await prisma.venue.findUnique({
    where: { id: scoped.venueId },
    select: { id: true, name: true, noticeResponseVisibility: true },
  })
  if (!venue) return NextResponse.json({ error: 'VENUE NOT FOUND' }, { status: 404 })

  return NextResponse.json({
    venueId: venue.id,
    venueName: venue.name,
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

  const scoped = resolveScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : undefined,
  )
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  // Accept either the visibility object itself or `{ visibility: {...} }`.
  const visibility = parseNoticeResponseVisibility(body.visibility ?? body)

  await prisma.venue.update({
    where: { id: scoped.venueId },
    data: { noticeResponseVisibility: visibility as unknown as Prisma.InputJsonValue },
  })

  return NextResponse.json({ venueId: scoped.venueId, visibility })
}
