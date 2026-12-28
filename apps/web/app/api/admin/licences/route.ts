import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { parseLicenceFilters } from '@/lib/licences'
import {
  createLicence,
  licencePickerOptions,
  licenceTodayForVenue,
  listLicences,
} from '@/lib/licences.server'

/**
 * GET /api/admin/licences?venueId=&staffId=&licenceTypeId=&status=
 *
 * The staff licence register for one acting venue (MANAGER venue-locked).
 * Rows are person-owned: they are visible at every venue the person works at
 * (home + live StaffVenue links that still share STAFF), and `writable` marks
 * the rows this venue recorded. `today` is the venue-local day so the client's
 * EXPIRED / EXPIRING flags agree with the server's.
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

  const [today, canEdit, pickers, venue] = await Promise.all([
    licenceTodayForVenue(scoped.venueId),
    canAccess(session, req, 'team.licences.edit'),
    licencePickerOptions(scoped.venueId),
    prisma.venue.findUnique({
      where: { id: scoped.venueId },
      select: {
        timezone: true,
        name: true,
        address: true,
        dlcNotificationEmail: true,
        policeNotificationEmail: true,
      },
    }),
  ])
  const { items, summary } = await listLicences({
    venueId: scoped.venueId,
    today,
    filters: parseLicenceFilters(req.nextUrl.searchParams),
  })

  return NextResponse.json({
    items,
    summary,
    typeOptions: pickers.typeOptions,
    staffOptions: pickers.staffOptions,
    canEdit,
    today,
    timezone: venue?.timezone ?? 'Pacific/Auckland',
    // Additive (#417): recipients for the DLC / police email template and the
    // venue details it prints. Never used to send automatically.
    notificationEmails: {
      dlc: venue?.dlcNotificationEmail ?? null,
      police: venue?.policeNotificationEmail ?? null,
    },
    venue: {
      name: venue?.name ?? null,
      address: venue?.address ?? null,
    },
  })
}

/** POST /api/admin/licences — record one certificate at the acting venue. */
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

  const result = await createLicence({
    venueId: scoped.venueId,
    // Stamped from the session — never trusted from the body.
    actorId: session.user.id,
    input: body,
    today: await licenceTodayForVenue(scoped.venueId),
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ licence: result.licence }, { status: 201 })
}
