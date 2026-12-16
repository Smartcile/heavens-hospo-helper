import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { normalisePlate } from '@/lib/parking'
import { plateSubmissionError } from '@/lib/staff-parking'
import { ftpSettingsView } from '@/lib/ftp-settings'
import { ftpSharedFrom, resolveFtpContext } from '@/lib/ftp-source.server'

// Staff number plates are worker-app only (their own phone/PIN session), never
// the shared customer kiosk. Every add/change becomes a manager-approved
// request. A plate belongs to exactly one parking area (#240 PR 2).

const areaSelect = { select: { id: true, name: true } } as const

export async function GET() {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.parking.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // #424: resolve the worker's venue to the effective FTP source; fail closed
  // by hiding the card when the share is broken.
  const resolved = await resolveFtpContext(session.venueId)
  if (!resolved.ok) return NextResponse.json({ enabled: false })
  const ctx = resolved.context
  const effectiveVenueId = ctx.effectiveVenueId

  const settings = await prisma.ftpSettings.findUnique({
    where: { venueId: effectiveVenueId },
  })
  const enabled = Boolean(settings && !settings.deletedAt && settings.staffParkingEnabled)
  if (!enabled) return NextResponse.json({ enabled: false })

  const [areas, plates, requests] = await Promise.all([
    prisma.staffParkingArea.findMany({
      where: { venueId: effectiveVenueId, deletedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, notes: true, isActive: true, sortOrder: true },
    }),
    prisma.staffParkingPlate.findMany({
      where: { venueId: effectiveVenueId, staffId: session.staffId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { area: areaSelect },
    }),
    prisma.staffParkingPlateRequest.findMany({
      where: { venueId: effectiveVenueId, staffId: session.staffId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { area: areaSelect },
    }),
  ])

  // Active areas are places to add a plate. An inactive area is only listed
  // when the person already has history there, so their plate never vanishes.
  const visibleAreas = areas.filter(
    (area) =>
      area.isActive ||
      plates.some((row) => row.staffParkingAreaId === area.id) ||
      requests.some((row) => row.staffParkingAreaId === area.id),
  )

  const unassignedPlates = plates.filter((row) => !row.staffParkingAreaId)
  const unassignedRequests = requests.filter((row) => !row.staffParkingAreaId)

  const areaRows: {
    id: string
    name: string
    notes: string | null
    isActive: boolean
    assignable: boolean
    sortOrder: number
    plates: typeof plates
    requests: typeof requests
  }[] = visibleAreas.map((area) => ({
    id: area.id,
    name: area.name,
    notes: area.notes,
    isActive: area.isActive,
    assignable: area.isActive,
    sortOrder: area.sortOrder,
    plates: plates.filter((row) => row.staffParkingAreaId === area.id),
    requests: requests.filter((row) => row.staffParkingAreaId === area.id),
  }))

  // One-release upgrade safety: if the boot backfill has not assigned a plate
  // or request yet, show it under a synthetic, non-assignable UNASSIGNED area
  // rather than letting it disappear from the phone.
  if (unassignedPlates.length > 0 || unassignedRequests.length > 0) {
    areaRows.push({
      id: 'unassigned',
      name: 'UNASSIGNED',
      notes: 'THE PARKING BACKFILL HAS NOT PUT THIS PLATE IN AN AREA YET.',
      isActive: true,
      assignable: false,
      sortOrder: Number.MAX_SAFE_INTEGER,
      plates: unassignedPlates,
      requests: unassignedRequests,
    })
  }

  const view = ftpSettingsView(settings)
  return NextResponse.json({
    enabled: true,
    areas: areaRows,
    // Legacy flat arrays for one release so a cached worker page keeps working.
    plates,
    requests,
    settings: {
      name: view.staffCarparkName,
      notes: view.staffCarparkNotes,
    },
    sharedFrom: ftpSharedFrom(ctx),
  })
}

export async function POST(req: NextRequest) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.parking.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const resolved = await resolveFtpContext(session.venueId)
  if (!resolved.ok) {
    return NextResponse.json({ error: resolved.error }, { status: 403 })
  }
  const ctx = resolved.context
  const effectiveVenueId = ctx.effectiveVenueId

  const settings = await prisma.ftpSettings.findUnique({
    where: { venueId: effectiveVenueId },
  })
  if (!settings || settings.deletedAt || !settings.staffParkingEnabled) {
    return NextResponse.json({ error: 'STAFF PARKING IS NOT ENABLED' }, { status: 403 })
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const plate = normalisePlate(typeof body.licensePlate === 'string' ? body.licensePlate : '')
  const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
  const replacePlateId =
    typeof body.replacePlateId === 'string' && body.replacePlateId ? body.replacePlateId : null

  // One-release fallback for cached clients that do not send an area.
  let areaId =
    typeof body.staffParkingAreaId === 'string' && body.staffParkingAreaId.trim()
      ? body.staffParkingAreaId.trim()
      : null
  if (!areaId) {
    const first = await prisma.staffParkingArea.findFirst({
      where: { venueId: effectiveVenueId, deletedAt: null, isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true },
    })
    if (!first) {
      return NextResponse.json(
        { error: 'ASK A MANAGER TO SET UP A PARKING AREA' },
        { status: 422 },
      )
    }
    areaId = first.id
  }

  const area = await prisma.staffParkingArea.findUnique({
    where: { id: areaId },
    select: { id: true, name: true, venueId: true, isActive: true, deletedAt: true },
  })
  if (!area || area.deletedAt || area.venueId !== effectiveVenueId) {
    return NextResponse.json({ error: 'PARKING AREA NOT FOUND' }, { status: 422 })
  }
  if (!area.isActive) {
    return NextResponse.json({ error: 'PARKING AREA IS NOT ACTIVE' }, { status: 422 })
  }

  const [activePlates, pending, owners] = await Promise.all([
    prisma.staffParkingPlate.findMany({
      where: { venueId: effectiveVenueId, staffId: session.staffId, deletedAt: null },
      select: {
        id: true,
        plate: true,
        status: true,
        staffParkingAreaId: true,
        area: areaSelect,
      },
    }),
    prisma.staffParkingPlateRequest.findMany({
      where: {
        venueId: effectiveVenueId,
        staffId: session.staffId,
        status: 'PENDING',
        deletedAt: null,
      },
      select: { plate: true, staffParkingAreaId: true, area: areaSelect },
    }),
    // Venue-wide: another staff member cannot own the same plate in any area.
    prisma.staffParkingPlate.findMany({
      where: { venueId: effectiveVenueId, plate, status: 'ACTIVE', deletedAt: null },
      select: { staffId: true, plate: true },
    }),
  ])

  let previousPlate: string | null = null
  if (replacePlateId) {
    const target = activePlates.find(
      (row) =>
        row.id === replacePlateId &&
        row.status === 'ACTIVE' &&
        row.staffParkingAreaId === area.id,
    )
    if (!target) {
      return NextResponse.json({ error: 'PLATE TO CHANGE NOT FOUND' }, { status: 404 })
    }
    previousPlate = target.plate
    if (normalisePlate(target.plate) === plate) {
      return NextResponse.json({ error: 'THAT IS ALREADY THIS PLATE' }, { status: 422 })
    }
  }

  const error = plateSubmissionError({
    plate,
    reason,
    activePlates: activePlates.map((row) => ({
      id: row.id,
      plate: row.plate,
      status: row.status,
      staffParkingAreaId: row.staffParkingAreaId,
      areaName: row.area?.name ?? null,
    })),
    pendingPlates: pending.map((row) => ({
      plate: row.plate,
      staffParkingAreaId: row.staffParkingAreaId,
      areaName: row.area?.name ?? null,
    })),
    otherOwners: owners,
    staffId: session.staffId,
    staffParkingAreaId: area.id,
  })
  if (error) return NextResponse.json({ error }, { status: 422 })

  const request = await prisma.staffParkingPlateRequest.create({
    data: {
      // Shared operational rows are stamped at the effective venue (#424).
      venueId: effectiveVenueId,
      staffId: session.staffId,
      staffParkingAreaId: area.id,
      plate,
      previousPlate,
      reason: reason || null,
      status: 'PENDING',
    },
  })

  return NextResponse.json({ request })
}
