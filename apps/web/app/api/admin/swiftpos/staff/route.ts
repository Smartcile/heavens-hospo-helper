import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId, isVenueLocked } from '@/lib/venue-scope'
import { buildClerkRows } from '@/lib/swiftpos-staff'
import {
  bulkLinkSuggested,
  createStaffFromClerk,
  ignoreClerk,
  linkClerkToStaff,
  loadIgnoredClerks,
  loadStaffSyncHistory,
  loadVenueClerkGroupMap,
  loadVenueClerks,
  loadVenueStaff,
  runVenueStaffSync,
  saveClerkGroupMap,
  unignoreClerk,
  unlinkStaff,
} from '@/lib/swiftpos-staff.server'

function actorOf(session: { user: { id: string; name?: string | null } }) {
  return {
    actorId: session.user.id,
    actorName: session.user.name ?? null,
  }
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staff.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.staff.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const [lookup, history, staff, ignored, clerkGroupMap] = await Promise.all([
    loadVenueClerks(venueId),
    loadStaffSyncHistory(venueId),
    loadVenueStaff(venueId),
    loadIgnoredClerks(venueId),
    loadVenueClerkGroupMap(venueId),
  ])

  if (!lookup.ok) {
    // Keep the vendor/identity error status, but still return the persisted
    // history + staff so the run panel and recent changes render.
    return NextResponse.json(
      {
        ...(lookup.body ?? {}),
        error: lookup.error,
        ...(lookup.identity ? { identity: lookup.identity } : {}),
        venueId,
        venueName: lookup.venue?.name ?? null,
        staff,
        ignored,
        clerkGroupMap,
        ...history,
      },
      { status: lookup.status },
    )
  }

  return NextResponse.json({
    venueId,
    venueName: lookup.venue.name,
    baseUrl: lookup.baseUrl,
    rows: buildClerkRows(lookup.clerks, staff, {
      ignoredClerkIds: ignored.map((row) => row.clerkId),
    }),
    staff,
    locations: lookup.locations,
    ignored,
    clerkGroupMap,
    ...history,
  })
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = (await req.json().catch(() => null)) as {
    venueId?: string
    action?: string
    clerkId?: string
    clerkName?: string
    clerkIds?: unknown
    staffId?: string
    pin?: string
    firstName?: string
    lastName?: string
    reason?: string
    clerkGroupMap?: unknown
  } | null

  const action = body?.action
  const actionGuard =
    action === 'CREATE'
      ? 'team.staff.create'
      : action === 'REFRESH'
        ? 'team.staff.view'
        : action === 'LINK' ||
            action === 'UNLINK' ||
            action === 'BULK_LINK' ||
            action === 'IGNORE_CLERK' ||
            action === 'UNIGNORE_CLERK' ||
            action === 'SAVE_CLERK_GROUP_MAP'
          ? 'team.staff.edit'
          : null
  if (!actionGuard) {
    return NextResponse.json({ error: 'UNKNOWN ACTION' }, { status: 400 })
  }

  const denied = await guardAccess(session, req, actionGuard)
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, body?.venueId)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const venueId = scoped.venueId
  const { actorId, actorName } = actorOf(session)
  // Receiving-venue edits to shared staff are read-only unless ADMIN (#423).
  const allowSharedStaff = !isVenueLocked(session)

  if (action === 'REFRESH') {
    const result = await runVenueStaffSync(venueId, {
      source: 'MANUAL',
      actorId,
      actorName,
      force: true,
    })
    const [staff, history, ignored, clerkGroupMap] = await Promise.all([
      loadVenueStaff(venueId),
      loadStaffSyncHistory(venueId),
      loadIgnoredClerks(venueId),
      loadVenueClerkGroupMap(venueId),
    ])

    if (result.status === 'FAILED') {
      return NextResponse.json(
        {
          ...(result.body ?? {}),
          error: result.error,
          ...(result.identity ? { identity: result.identity } : {}),
          venueId,
          venueName: result.venueName,
          run: result.run ?? null,
          staff,
          ignored,
          clerkGroupMap,
          ...history,
        },
        { status: result.httpStatus },
      )
    }
    if (result.status === 'SKIPPED') {
      return NextResponse.json({
        ok: true,
        skipped: result.reason,
        venueId,
        venueName: result.venueName,
        staff,
        ignored,
        clerkGroupMap,
        ...history,
      })
    }

    return NextResponse.json({
      ok: true,
      venueId,
      venueName: result.venueName,
      baseUrl: result.baseUrl,
      rows: buildClerkRows(result.clerks, staff, {
        ignoredClerkIds: ignored.map((row) => row.clerkId),
      }),
      staff,
      locations: result.locations,
      ignored,
      clerkGroupMap,
      run: result.run,
      ...history,
      lastRun: result.run,
    })
  }

  if (action === 'BULK_LINK') {
    if (!Array.isArray(body?.clerkIds)) {
      return NextResponse.json({ error: 'CLERK IDS REQUIRED' }, { status: 400 })
    }
    const clerkIds = body.clerkIds.filter((id): id is string => typeof id === 'string')
    const result = await bulkLinkSuggested({
      venueId,
      clerkIds,
      actorId,
      actorName,
      allowSharedStaff,
    })
    if (!result.ok) {
      return NextResponse.json(
        {
          ...(result.body ?? {}),
          error: result.error,
          ...(result.identity ? { identity: result.identity } : {}),
        },
        { status: result.status },
      )
    }
    return NextResponse.json(result)
  }

  if (action === 'IGNORE_CLERK') {
    const result = await ignoreClerk({
      venueId,
      clerkId: String(body?.clerkId ?? ''),
      clerkName: body?.clerkName ?? null,
      reason: body?.reason ?? null,
      actorId,
      actorName,
    })
    if (!result.ok) {
      return NextResponse.json(
        {
          ...(result.body ?? {}),
          error: result.error,
          ...(result.identity ? { identity: result.identity } : {}),
        },
        { status: result.status },
      )
    }
    return NextResponse.json({ ok: true, ignored: result.ignored })
  }

  if (action === 'UNIGNORE_CLERK') {
    const result = await unignoreClerk({
      venueId,
      clerkId: String(body?.clerkId ?? ''),
      actorId,
      actorName,
    })
    if (!result.ok) {
      return NextResponse.json(
        {
          ...(result.body ?? {}),
          error: result.error,
          ...(result.identity ? { identity: result.identity } : {}),
        },
        { status: result.status },
      )
    }
    return NextResponse.json({ ok: true, clerkId: result.clerkId })
  }

  if (action === 'SAVE_CLERK_GROUP_MAP') {
    const result = await saveClerkGroupMap({
      venueId,
      clerkGroupMap: body?.clerkGroupMap,
    })
    if (!result.ok) {
      return NextResponse.json(
        {
          ...(result.body ?? {}),
          error: result.error,
          ...(result.identity ? { identity: result.identity } : {}),
        },
        { status: result.status },
      )
    }
    return NextResponse.json({ ok: true, clerkGroupMap: result.clerkGroupMap })
  }

  if (action === 'UNLINK') {
    const result = await unlinkStaff({
      venueId,
      staffId: String(body?.staffId ?? ''),
      actorId,
      actorName,
      allowSharedStaff,
    })
    if (!result.ok) {
      return NextResponse.json(
        {
          ...(result.body ?? {}),
          error: result.error,
          ...(result.identity ? { identity: result.identity } : {}),
        },
        { status: result.status },
      )
    }
    return NextResponse.json({ ok: true, staff: result.staff })
  }

  if (action === 'LINK') {
    const result = await linkClerkToStaff({
      venueId,
      clerkId: String(body?.clerkId ?? ''),
      clerkName: body?.clerkName ?? null,
      staffId: String(body?.staffId ?? ''),
      pin: body?.pin,
      actorId,
      actorName,
      allowSharedStaff,
    })
    if (!result.ok) {
      return NextResponse.json(
        {
          ...(result.body ?? {}),
          error: result.error,
          ...(result.identity ? { identity: result.identity } : {}),
        },
        { status: result.status },
      )
    }
    return NextResponse.json({
      ok: true,
      staff: result.staff,
      pinSet: result.pinSet,
      ...(result.pinWarning ? { pinWarning: result.pinWarning } : {}),
    })
  }

  const result = await createStaffFromClerk({
    venueId,
    clerkId: String(body?.clerkId ?? ''),
    clerkName: body?.clerkName ?? null,
    pin: body?.pin,
    firstName: body?.firstName,
    lastName: body?.lastName,
    actorId,
    actorName,
  })
  if (!result.ok) {
    return NextResponse.json(
      {
        ...(result.body ?? {}),
        error: result.error,
        ...(result.identity ? { identity: result.identity } : {}),
      },
      { status: result.status },
    )
  }
  return NextResponse.json({ ok: true, staff: result.staff }, { status: 201 })
}
