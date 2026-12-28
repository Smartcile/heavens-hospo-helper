import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { areaScopeWhereForVenue } from '@/lib/venue-sharing.server'
import { createIvvyClient, ivvyVenueContext } from '@/lib/ivvy.server'
import { parseIvvySpace } from '@/lib/ivvy'

// Room map: HHH Area ⇄ iVvy function space. Reads are venue-scoped; writes are
// ADMIN only (the mapping decides what each venue's sync imports).
//   GET          — mapped rooms (owned + shared); `?spaces=1` also fetches the
//                  iVvy function-space list (one billed API call on demand).
//   PUT          — APPLY ALL: replace the venue's mappings in one transaction.

interface RoomRow {
  id: string
  name: string
  ivvySpaceId: number | null
  shared: boolean
  colour: string | null
  ownerVenueId: string
  ownerVenueName: string | null
  /** Component rooms when this room is a combination (#304). */
  components: Array<{ id: string; name: string }>
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'events.events.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'events.events.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const areas = await prisma.area.findMany({
    where: {
      deletedAt: null,
      isActive: true,
      ...(await areaScopeWhereForVenue(scoped.venueId)),
    },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    select: {
      id: true,
      name: true,
      venueId: true,
      ivvySpaceId: true,
      colour: true,
      venue: { select: { name: true } },
      components: {
        where: { deletedAt: null, componentArea: { deletedAt: null } },
        orderBy: { sortOrder: 'asc' },
        select: { componentArea: { select: { id: true, name: true } } },
      },
    },
  })
  const rooms: RoomRow[] = areas.map((a) => {
    const shared = a.venueId !== scoped.venueId
    return {
      id: a.id,
      name: a.name,
      // #456 (narrowing #353): a receiving venue sees the owner's iVvy space
      // mapping READ-ONLY so it does not have to re-map the room. Credentials
      // and the iVvy venue id stay owner-only; PUT still only writes own rooms.
      ivvySpaceId: a.ivvySpaceId,
      shared,
      colour: a.colour,
      ownerVenueId: a.venueId,
      ownerVenueName: a.venue?.name ?? null,
      components: (a.components ?? []).map((link) => link.componentArea),
    }
  })

  let spaces: Array<{ id: number; name: string }> | null = null
  let spaceError: string | null = null
  if (req.nextUrl.searchParams.get('spaces') === '1') {
    const resolved = await ivvyVenueContext(scoped.venueId)
    if (!resolved.ok) {
      spaceError = resolved.error
    } else if (
      !resolved.context.integration?.isActive ||
      !resolved.context.integration.apiKey ||
      !resolved.context.integration.apiSecret ||
      resolved.context.integration.ivvyVenueId == null
    ) {
      spaceError = 'IVVY IS NOT CONNECTED FOR THIS VENUE'
    } else {
      try {
        const client = createIvvyClient(resolved.context.integration)
        const envelope = await client.getFunctionSpaceList(
          resolved.context.integration.ivvyVenueId,
          0,
        )
        spaces = envelope.rows
          .map(parseIvvySpace)
          .filter((s): s is { id: number; name: string } => s !== null)
          .sort((a, b) => a.name.localeCompare(b.name))
      } catch (e) {
        spaceError = (e as Error).message
      }
    }
  }

  return NextResponse.json({
    venue: { id: scoped.venueId },
    canEdit: await staffHasPermission(session.user.id, scoped.venueId, 'settings.integrations.manage'),
    rooms,
    spaces,
    spaceError,
  })
}

export async function PUT(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const scoped = resolveScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : undefined,
  )
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'settings.integrations.manage'))) {
    return NextResponse.json({ error: 'ONLY A SETTINGS MANAGER CAN MAP IVVY ROOMS' }, { status: 403 })
  }

  const mapping = Array.isArray(body.mapping) ? body.mapping : []
  const usedSpaces = new Set<number>()
  const updates: Array<{ areaId: string; ivvySpaceId: number | null }> = []

  for (const raw of mapping) {
    if (typeof raw !== 'object' || raw === null) continue
    const row = raw as Record<string, unknown>
    const areaId = typeof row.areaId === 'string' ? row.areaId : ''
    if (!areaId) continue
    const spaceRaw = row.ivvySpaceId
    const ivvySpaceId =
      spaceRaw === null || spaceRaw === '' || spaceRaw === undefined ? null : Number(spaceRaw)
    if (ivvySpaceId !== null && (!Number.isInteger(ivvySpaceId) || ivvySpaceId <= 0)) {
      return NextResponse.json({ error: 'IVVY SPACE IDS MUST BE WHOLE NUMBERS' }, { status: 422 })
    }
    if (ivvySpaceId != null) {
      if (usedSpaces.has(ivvySpaceId)) {
        return NextResponse.json(
          { error: `IVVY SPACE ${ivvySpaceId} IS MAPPED TO MORE THAN ONE ROOM` },
          { status: 422 },
        )
      }
      usedSpaces.add(ivvySpaceId)
    }
    updates.push({ areaId, ivvySpaceId })
  }

  // Only the venue's OWN rooms may be re-mapped; a shared room is edited by the
  // venue that owns it (its mapping already applies to both calendars).
  const owned = await prisma.area.findMany({
    where: {
      venueId: scoped.venueId,
      deletedAt: null,
      ...(updates.length > 0 ? { id: { in: updates.map((u) => u.areaId) } } : { id: { in: [] } }),
    },
    select: { id: true },
  })
  const ownedIds = new Set(owned.map((a) => a.id))
  const allowed = updates.filter((u) => ownedIds.has(u.areaId))

  // A visible shared-in room already has its owner's iVvy mapping applied to
  // both calendars — mapping the same space here would import it a second time
  // (#456). Reject before writing anything.
  const requestedSpaceIds = [
    ...new Set(
      allowed
        .map((u) => u.ivvySpaceId)
        .filter((id): id is number => typeof id === 'number'),
    ),
  ]
  if (requestedSpaceIds.length > 0) {
    const sharedMapped = await prisma.area.findMany({
      where: {
        deletedAt: null,
        ivvySpaceId: { in: requestedSpaceIds },
        venueId: { not: scoped.venueId },
        ...(await areaScopeWhereForVenue(scoped.venueId)),
      },
      select: { name: true, ivvySpaceId: true, venue: { select: { name: true } } },
    })
    const conflict = sharedMapped.find((a) => typeof a.ivvySpaceId === 'number')
    if (conflict) {
      const owner = conflict.venue?.name
      return NextResponse.json(
        {
          error: `SPACE #${conflict.ivvySpaceId} IS ALREADY MAPPED TO ${conflict.name}${owner ? ` (${owner})` : ''}`,
        },
        { status: 409 },
      )
    }
  }

  // `@@unique([venueId, ivvySpaceId])` makes a direct swap collide (A→B while
  // B still holds B). Clear the affected rows first, then apply every mapping
  // in the same transaction so the swap is atomic.
  const clear = prisma.area.updateMany({
    where: { id: { in: allowed.map((u) => u.areaId) } },
    data: { ivvySpaceId: null },
  })
  await prisma.$transaction([
    clear,
    ...allowed.map((u) =>
      prisma.area.update({ where: { id: u.areaId }, data: { ivvySpaceId: u.ivvySpaceId } }),
    ),
  ])

  return NextResponse.json({ ok: true, updated: allowed.length, skipped: updates.length - allowed.length })
}
