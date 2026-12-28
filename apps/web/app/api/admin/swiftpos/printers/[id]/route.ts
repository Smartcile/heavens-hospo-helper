import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import {
  parsePrintGroupIdListInput,
  parseSwiftPosPrinterNameInput,
} from '@/lib/swiftpos-print-groups'

function requestedVenue(body: Record<string, unknown> | null, req: NextRequest): string | null {
  if (body && typeof body.venueId === 'string' && body.venueId.trim()) return body.venueId
  const param = req.nextUrl.searchParams.get('venueId')
  return param && param.trim() ? param : null
}

export async function PUT(
  req: NextRequest,
  { params }: { params: { id: string } },
) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.menus.edit')
  if (denied) return denied

  const raw = await req.json().catch(() => null)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return NextResponse.json({ error: 'INVALID REQUEST BODY' }, { status: 400 })
  }
  const body = raw as Record<string, unknown>

  const scoped = requireScopedVenueId(session, req, requestedVenue(body, req))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.menus.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const printer = await prisma.swiftPosPrinter.findFirst({
    where: { id: params.id, venueId, deletedAt: null },
    select: { id: true, name: true },
  })
  if (!printer) return NextResponse.json({ error: 'PRINTER NOT FOUND' }, { status: 404 })

  let nameUpdate: string | undefined
  if ('name' in body) {
    const name = parseSwiftPosPrinterNameInput(body.name)
    if (!name.ok) return NextResponse.json({ error: name.error }, { status: 400 })
    nameUpdate = name.value
  }
  const idsInput = parsePrintGroupIdListInput(body.printGroupIds)
  if (!idsInput.ok) return NextResponse.json({ error: idsInput.error }, { status: 400 })
  if (nameUpdate === undefined && idsInput.ids === null) {
    return NextResponse.json({ error: 'NOTHING TO UPDATE' }, { status: 400 })
  }

  let printGroupIds = idsInput.ids
  if (printGroupIds !== null && printGroupIds.length > 0) {
    const known = await prisma.swiftPosPrintGroup.findMany({
      where: { venueId, deletedAt: null, id: { in: printGroupIds } },
      select: { id: true },
    })
    if (known.length !== printGroupIds.length) {
      return NextResponse.json({ error: 'UNKNOWN PRINT GROUP' }, { status: 400 })
    }
  }
  if (printGroupIds === null) {
    const current = await prisma.swiftPosPrinterPrintGroup.findMany({
      where: { venueId, printerId: printer.id },
      select: { printGroupId: true },
    })
    printGroupIds = current.map((row) => row.printGroupId)
  }

  await prisma.$transaction(async (tx) => {
    if (nameUpdate !== undefined) {
      await tx.swiftPosPrinter.update({
        where: { id: printer.id },
        data: { name: nameUpdate },
      })
    }
    if (idsInput.ids !== null) {
      await tx.swiftPosPrinterPrintGroup.deleteMany({
        where: { venueId, printerId: printer.id },
      })
      for (const printGroupId of idsInput.ids) {
        await tx.swiftPosPrinterPrintGroup.create({
          data: { venueId, printerId: printer.id, printGroupId },
        })
      }
    }
  })

  return NextResponse.json({
    ok: true,
    printer: {
      id: printer.id,
      name: nameUpdate ?? printer.name,
      printGroupIds,
    },
  })
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: { id: string } },
) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.menus.edit')
  if (denied) return denied

  const raw = await req.json().catch(() => null)
  const body =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : null
  const scoped = requireScopedVenueId(session, req, requestedVenue(body, req))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.menus.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const printer = await prisma.swiftPosPrinter.findFirst({
    where: { id: params.id, venueId, deletedAt: null },
    select: { id: true },
  })
  if (!printer) return NextResponse.json({ error: 'PRINTER NOT FOUND' }, { status: 404 })

  await prisma.$transaction([
    prisma.swiftPosPrinterPrintGroup.deleteMany({
      where: { venueId, printerId: printer.id },
    }),
    prisma.swiftPosPrinter.update({
      where: { id: printer.id },
      data: { deletedAt: new Date() },
    }),
  ])
  return NextResponse.json({ ok: true })
}
