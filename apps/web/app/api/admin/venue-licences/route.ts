import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { licenceTodayForVenue } from '@/lib/licences.server'
import { parseVenueLicenceFilters } from '@/lib/venue-licences'
import { createVenueLicence, listVenueLicences } from '@/lib/venue-licences.server'

/**
 * GET /api/admin/venue-licences?venueId=&venueLicenceType=&status=
 *
 * The venue-wide liquor licence register for one acting venue (MANAGER
 * venue-locked). Rows belong to the recording VENUE only — never person-shared.
 * `today` is the venue-local day so the client's status flags agree with the
 * server's. `venue.sellsAlcohol` drives the off-state notice in the panel.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.licences.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.licences.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const [today, canEdit, venue] = await Promise.all([
    licenceTodayForVenue(scoped.venueId),
    canAccess(session, req, 'team.licences.edit'),
    prisma.venue.findUnique({
      where: { id: scoped.venueId },
      select: { timezone: true, name: true, address: true, sellsAlcohol: true },
    }),
  ])
  const { items, summary } = await listVenueLicences({
    venueId: scoped.venueId,
    today,
    filters: parseVenueLicenceFilters(req.nextUrl.searchParams),
  })

  return NextResponse.json({
    items,
    summary,
    canEdit,
    today,
    timezone: venue?.timezone ?? 'Pacific/Auckland',
    venue: {
      name: venue?.name ?? null,
      address: venue?.address ?? null,
      sellsAlcohol: venue?.sellsAlcohol === true,
    },
  })
}

/** POST /api/admin/venue-licences — record one venue licence at the acting venue. */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.licences.edit')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })

  const scoped = resolveScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.licences.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const result = await createVenueLicence({
    venueId: scoped.venueId,
    // Stamped from the session — never trusted from the body.
    actorId: session.user.id,
    input: body,
    today: await licenceTodayForVenue(scoped.venueId),
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ licence: result.licence }, { status: 201 })
}
