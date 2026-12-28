import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardFtpManage, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { normaliseStaffAreaInput } from '@/lib/staff-parking'
import {
  ftpContextFlags,
  ftpReadOnlyError,
  resolveFtpContext,
} from '@/lib/ftp-source.server'

// Staff parking areas (#240 PR 2): named places a staff plate can belong to.
// One area per plate; this route only manages the places themselves.

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardFtpManage(session)
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'settings.integrations.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const resolved = await resolveFtpContext(scoped.venueId)
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: resolved.status })
  const ctx = resolved.context
  const effectiveVenueId = ctx.effectiveVenueId

  const [areas, plateCounts, pendingCounts] = await Promise.all([
    prisma.staffParkingArea.findMany({
      where: { venueId: effectiveVenueId, deletedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        notes: true,
        isActive: true,
        sortOrder: true,
      },
    }),
    prisma.staffParkingPlate.groupBy({
      by: ['staffParkingAreaId'],
      where: { venueId: effectiveVenueId, deletedAt: null, status: 'ACTIVE' },
      _count: { _all: true },
    }),
    prisma.staffParkingPlateRequest.groupBy({
      by: ['staffParkingAreaId'],
      where: { venueId: effectiveVenueId, deletedAt: null, status: 'PENDING' },
      _count: { _all: true },
    }),
  ])

  const plateMap = new Map(plateCounts.map((row) => [row.staffParkingAreaId, row._count._all]))
  const pendingMap = new Map(
    pendingCounts.map((row) => [row.staffParkingAreaId, row._count._all]),
  )

  return NextResponse.json({
    areas: areas.map((area) => ({
      ...area,
      plateCount: plateMap.get(area.id) ?? 0,
      pendingCount: pendingMap.get(area.id) ?? 0,
    })),
    ...ftpContextFlags(ctx),
  })
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardFtpManage(session)
  if (denied) return denied

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const scoped = resolveScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'settings.integrations.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const resolved = await resolveFtpContext(scoped.venueId)
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: resolved.status })
  const readOnly = ftpReadOnlyError(resolved.context)
  if (readOnly) return NextResponse.json({ error: readOnly.error }, { status: readOnly.status })
  const effectiveVenueId = resolved.context.effectiveVenueId

  const parsed = normaliseStaffAreaInput(body)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 422 })

  const existing = await prisma.staffParkingArea.findFirst({
    where: { venueId: effectiveVenueId, name: parsed.value.name },
    select: { id: true, deletedAt: true },
  })

  if (existing && !existing.deletedAt) {
    return NextResponse.json({ error: 'AN AREA WITH THAT NAME ALREADY EXISTS' }, { status: 409 })
  }

  if (existing) {
    // A soft-deleted row still owns the venue+name unique key. Revive it
    // instead of failing (or creating a duplicate).
    const area = await prisma.staffParkingArea.update({
      where: { id: existing.id },
      data: { ...parsed.value, deletedAt: null },
    })
    return NextResponse.json({ area, revived: true })
  }

  const area = await prisma.staffParkingArea.create({
    data: { venueId: effectiveVenueId, ...parsed.value },
  })
  return NextResponse.json({ area }, { status: 201 })
}
