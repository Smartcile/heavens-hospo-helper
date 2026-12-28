import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccessAtVenue, guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId, resolveScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import {
  parsePrintGroupIdListInput,
  parseSwiftPosPrinterNameInput,
} from '@/lib/swiftpos-print-groups'

// HHH-local kitchen printers (#630) — consumer-venue-scoped. Captures which
// print groups a printer serves for future device/screen routing; no printing
// driver yet and SwiftPOS exposes no reliable printer mapping (§5.12).
// Guarded like MENU LINKS: `ops.menus.view` read, `ops.menus.edit` write.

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

  const rows = await prisma.swiftPosPrinter.findMany({
    where: { venueId, deletedAt: null },
    select: {
      id: true,
      name: true,
      printGroups: { select: { printGroupId: true } },
    },
    orderBy: { name: 'asc' },
  })
  return NextResponse.json(
    {
      venueId,
      canEdit,
      printers: rows.map((printer) => ({
        id: printer.id,
        name: printer.name,
        printGroupIds: (printer.printGroups ?? []).map((link) => link.printGroupId),
      })),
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

  const name = parseSwiftPosPrinterNameInput(body.name)
  if (!name.ok) return NextResponse.json({ error: name.error }, { status: 400 })
  const ids = parsePrintGroupIdListInput(body.printGroupIds)
  if (!ids.ok) return NextResponse.json({ error: ids.error }, { status: 400 })
  const printGroupIds = ids.ids ?? []

  if (printGroupIds.length > 0) {
    const known = await prisma.swiftPosPrintGroup.findMany({
      where: { venueId, deletedAt: null, id: { in: printGroupIds } },
      select: { id: true },
    })
    if (known.length !== printGroupIds.length) {
      return NextResponse.json({ error: 'UNKNOWN PRINT GROUP' }, { status: 400 })
    }
  }

  const printer = await prisma.$transaction(async (tx) => {
    const created = await tx.swiftPosPrinter.create({
      data: { venueId, name: name.value },
      select: { id: true, name: true },
    })
    for (const printGroupId of printGroupIds) {
      await tx.swiftPosPrinterPrintGroup.create({
        data: { venueId, printerId: created.id, printGroupId },
      })
    }
    return created
  })

  return NextResponse.json(
    {
      ok: true,
      printer: { id: printer.id, name: printer.name, printGroupIds },
    },
    { status: 201 },
  )
}
