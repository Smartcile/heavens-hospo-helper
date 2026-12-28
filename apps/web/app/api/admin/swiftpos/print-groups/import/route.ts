import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { swiftPosFailureResponse } from '@/lib/swiftpos.server'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'
import {
  loadSwiftPosPrintGroupSource,
  loadVenuePrintGroups,
} from '@/lib/swiftpos-print-groups.server'
import { planSwiftPosPrintGroupImport } from '@/lib/swiftpos-print-groups'

// Copy SwiftPOS print groups + category mapping into HOSPO (#630). Explicit
// admin action, idempotent: existing groups are matched by SwiftPOS number (or
// name), missing groups/categories are created, and an already-mapped category
// is never moved (a manual HOSPO move always wins). Uses `GET /api/print-groups`
// with the old-build lookups/products fallback; never writes to SwiftDOSnet.
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.menus.edit')
  if (denied) return denied

  const raw = await req.json().catch(() => null)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return NextResponse.json({ error: 'INVALID REQUEST BODY' }, { status: 400 })
  }
  const body = raw as Record<string, unknown>

  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.menus.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: SWIFTPOS_CONSUMER_SELECT,
  })
  if (!venue) return NextResponse.json({ error: 'Venue not found' }, { status: 404 })

  const resolved = await resolveSwiftPosVenue(venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  if (!resolved.ok) {
    return NextResponse.json({ error: resolved.error }, { status: resolved.status })
  }
  if (!resolved.context.connection) {
    return NextResponse.json(
      { error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' },
      { status: 400 },
    )
  }

  const identity = await resolveSwiftPosIdentity(resolved.context.connection)
  if (!identity.canProceed) {
    return NextResponse.json({ error: identity.message, identity }, { status: 409 })
  }

  let source
  try {
    source = await loadSwiftPosPrintGroupSource(resolved.context.connection)
  } catch (error) {
    const failure = swiftPosFailureResponse(error)
    return NextResponse.json(failure.body, { status: failure.status })
  }

  let existingGroups
  try {
    existingGroups = await loadVenuePrintGroups(venueId)
  } catch {
    return NextResponse.json({ error: 'COULD NOT LOAD PRINT GROUPS' }, { status: 500 })
  }

  const plan = planSwiftPosPrintGroupImport({
    details: source.details,
    existingGroups: existingGroups.map((group) => ({
      id: group.id,
      name: group.name,
      swiftPosPrintGroupNumber: group.swiftPosPrintGroupNumber,
    })),
    existingCategories: existingGroups.flatMap((group) =>
      group.categories.map((category) => ({
        categoryKey: category.categoryKey,
        printGroupId: group.id,
        swiftPosCategoryNumber: category.swiftPosCategoryNumber,
      })),
    ),
  })

  const baseSortOrder =
    existingGroups.reduce((max, group) => Math.max(max, group.sortOrder), 0) + 1

  const categoriesCreated = await prisma.$transaction(async (tx) => {
    const groupIdByNumber = new Map<number, string>(plan.matchedGroupIdsByNumber)
    for (let index = 0; index < plan.groupsToCreate.length; index += 1) {
      const group = plan.groupsToCreate[index]
      const created = await tx.swiftPosPrintGroup.create({
        data: {
          venueId,
          name: group.name,
          swiftPosPrintGroupNumber: group.swiftPosPrintGroupNumber,
          sortOrder: baseSortOrder + index,
        },
        select: { id: true },
      })
      groupIdByNumber.set(group.swiftPosPrintGroupNumber, created.id)
    }

    let created = 0
    for (const category of plan.categoriesToCreate) {
      const targetGroupId = groupIdByNumber.get(category.sourceGroupNumber)
      if (!targetGroupId) continue
      await tx.swiftPosPrintGroupCategory.upsert({
        where: {
          venueId_categoryKey: { venueId, categoryKey: category.categoryKey },
        },
        update: {},
        create: {
          venueId,
          printGroupId: targetGroupId,
          categoryKey: category.categoryKey,
          label: category.label,
          swiftPosCategoryNumber: category.swiftPosCategoryNumber,
        },
      })
      created += 1
    }
    return created
  })

  return NextResponse.json({
    ok: true,
    source: source.source,
    truncated: source.truncated,
    counts: {
      ...plan.counts,
      categoriesCreated,
    },
  })
}
