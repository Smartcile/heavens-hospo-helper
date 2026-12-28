import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccessAtVenue, guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId, resolveScopedVenueId } from '@/lib/venue-scope'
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
import {
  parseOptionalSwiftPosNumberInput,
  parseSwiftPosPrintGroupNameInput,
} from '@/lib/swiftpos-print-groups'

// HHH-local SwiftPOS print groups (#630) — consumer-venue-scoped like menu
// links / docket states. Guarded with `ops.menus.view` for reads and
// `ops.menus.edit` for writes. GET also returns a fail-soft preview of what
// SwiftDOSnet has (`GET /api/print-groups`, with the older-build
// lookups/product-filters/products fallback) so the admin panel can copy it.
// Printer assignment is local only: SwiftPOS exposes no reliable mapping.

interface SwiftPosPreview {
  available: boolean
  source: 'print-groups' | 'fallback' | null
  printGroups: unknown[]
  printerMapping: { available: boolean; note: string | null } | null
  truncated: boolean
  error: string | null
}

async function loadSwiftPosPreview(venueId: string): Promise<SwiftPosPreview> {
  const empty: SwiftPosPreview = {
    available: false,
    source: null,
    printGroups: [],
    printerMapping: null,
    truncated: false,
    error: null,
  }
  try {
    const venue = await prisma.venue.findUnique({
      where: { id: venueId },
      select: SWIFTPOS_CONSUMER_SELECT,
    })
    if (!venue) return { ...empty, error: 'VENUE NOT FOUND' }
    const resolved = await resolveSwiftPosVenue(venueId, {
      venue: venue as unknown as SwiftPosConsumerVenueRow,
    })
    if (!resolved.ok) return { ...empty, error: resolved.error }
    if (!resolved.context.connection) {
      return {
        ...empty,
        error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE',
      }
    }
    const identity = await resolveSwiftPosIdentity(resolved.context.connection)
    if (!identity.canProceed) return { ...empty, error: identity.message }
    const source = await loadSwiftPosPrintGroupSource(resolved.context.connection)
    return {
      available: true,
      source: source.source,
      printGroups: source.details.printGroups,
      printerMapping: source.details.printerMapping,
      truncated: source.truncated,
      error: null,
    }
  } catch (error) {
    const failure = swiftPosFailureResponse(error)
    return {
      ...empty,
      error:
        typeof failure.body.error === 'string'
          ? failure.body.error
          : 'SWIFTPOS PRINT GROUPS UNAVAILABLE',
    }
  }
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.menus.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.menus.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  let canEdit = false
  try {
    canEdit = await canAccessAtVenue(session, venueId, 'ops.menus.edit')
  } catch {
    canEdit = false
  }

  let groups
  let printerRows
  try {
    ;[groups, printerRows] = await Promise.all([
      loadVenuePrintGroups(venueId),
      prisma.swiftPosPrinter.findMany({
        where: { venueId, deletedAt: null },
        select: {
          id: true,
          name: true,
          printGroups: { select: { printGroupId: true } },
        },
        orderBy: { name: 'asc' },
      }),
    ])
  } catch {
    return NextResponse.json({ error: 'COULD NOT LOAD PRINT GROUPS' }, { status: 500 })
  }

  const swiftpos = await loadSwiftPosPreview(venueId)
  return NextResponse.json(
    {
      venueId,
      canEdit,
      printGroups: groups.map((group) => ({
        id: group.id,
        name: group.name,
        swiftPosPrintGroupNumber: group.swiftPosPrintGroupNumber,
        sortOrder: group.sortOrder,
        categories: group.categories,
        printerIds: group.printerIds,
      })),
      printers: printerRows.map((printer) => ({
        id: printer.id,
        name: printer.name,
        printGroupIds: (printer.printGroups ?? []).map((link) => link.printGroupId),
      })),
      swiftpos,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}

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

  const name = parseSwiftPosPrintGroupNameInput(body.name)
  if (!name.ok) return NextResponse.json({ error: name.error }, { status: 400 })
  const number = parseOptionalSwiftPosNumberInput(body.swiftPosPrintGroupNumber)
  if (!number.ok) return NextResponse.json({ error: number.error }, { status: 400 })

  if (number.value !== null) {
    const clash = await prisma.swiftPosPrintGroup.findFirst({
      where: {
        venueId,
        deletedAt: null,
        swiftPosPrintGroupNumber: number.value,
      },
      select: { id: true, name: true },
    })
    if (clash) {
      return NextResponse.json(
        {
          error: `SWIFTPOS PRINT GROUP ${number.value} IS ALREADY ASSIGNED TO ${clash.name.toUpperCase()}`,
        },
        { status: 409 },
      )
    }
  }

  const last = await prisma.swiftPosPrintGroup.findFirst({
    where: { venueId, deletedAt: null },
    orderBy: { sortOrder: 'desc' },
    select: { sortOrder: true },
  })
  const created = await prisma.swiftPosPrintGroup.create({
    data: {
      venueId,
      name: name.value,
      swiftPosPrintGroupNumber: number.value,
      sortOrder: (last?.sortOrder ?? 0) + 1,
    },
    select: { id: true, name: true, swiftPosPrintGroupNumber: true, sortOrder: true },
  })

  return NextResponse.json({ ok: true, printGroup: created }, { status: 201 })
}
