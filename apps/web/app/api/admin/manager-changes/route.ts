import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import {
  createManagerChange,
  listManagerChanges,
  managerChangePickerOptions,
  managerChangeTodayForVenue,
  venueHolidayKeys,
} from '@/lib/manager-changes.server'

/**
 * GET /api/admin/manager-changes?venueId=
 *
 * Duty manager change notices for one acting venue (MANAGER venue-locked).
 * Rows are venue-scoped and list-safe: `dateOfBirth` and `residentialAddress`
 * are never present in this payload (the edit-gated detail route returns them
 * for editing only). `today` is the venue-local day so the 2-working-day
 * deadline agrees with the server.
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
    managerChangeTodayForVenue(scoped.venueId),
    canAccess(session, req, 'team.licences.edit'),
    managerChangePickerOptions(scoped.venueId),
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
  const holidays = await venueHolidayKeys(scoped.venueId)
  const items = await listManagerChanges({ venueId: scoped.venueId, today, holidays })

  return NextResponse.json({
    items,
    canEdit,
    today,
    timezone: venue?.timezone ?? 'Pacific/Auckland',
    staffOptions: pickers.staffOptions,
    licenceOptions: pickers.licenceOptions,
    // Raw venue settings; the client falls back to the council/police form
    // footer defaults when blank. Nothing is sent automatically.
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

/** POST /api/admin/manager-changes — record one change at the acting venue. */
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

  const today = await managerChangeTodayForVenue(scoped.venueId)
  const holidays = await venueHolidayKeys(scoped.venueId)
  const result = await createManagerChange({
    venueId: scoped.venueId,
    // Stamped from the session — never trusted from the body.
    actorId: session.user.id,
    input: body,
    today,
    holidays,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ change: result.change }, { status: 201 })
}
