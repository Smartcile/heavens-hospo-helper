import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import {
  buildSelectTimeUrl,
  checkArrival,
  findBlockingParkingRegistration,
  isValidPlate,
  normalisePlate,
  resolveExistingKind,
  SCAN2PAY_BASE_URL,
  wallClockParts,
  type ExistingSessionKind,
} from '@/lib/parking'
import { fetchSelectTime, registerParking } from '@/lib/scan2pay.server'
import { parkingHealthForVenue } from '@/lib/parking-health.server'
import { ftpSharedFrom, resolveFtpContext } from '@/lib/ftp-source.server'

// A duplicate labels the card from the vendor page. Keep the stall short: a
// vendor outage must not hold the 409 for the full shared timeout.
const DUPLICATE_PROBE_TIMEOUT_MS = 4_000

export async function GET() {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.parking.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // #424: resolve the worker's venue to its effective FTP source; a broken
  // share fails closed by hiding the tile.
  const resolved = await resolveFtpContext(session.venueId)
  if (!resolved.ok) return NextResponse.json({ enabled: false })
  const ctx = resolved.context
  const effectiveVenueId = ctx.effectiveVenueId

  const config = await prisma.parkingConfig.findUnique({
    where: { venueId: effectiveVenueId },
  })
  if (!config || !config.enabled || config.deletedAt) {
    return NextResponse.json({ enabled: false })
  }

  const timezone = ctx.timezone
  const now = new Date()
  const today = wallClockParts(now, timezone).date

  const rows = await prisma.parkingRegistration.findMany({
    where: { venueId: effectiveVenueId, deletedAt: null },
    orderBy: { createdAt: 'desc' },
    take: 60,
  })
  const registrations = rows.filter(
    (row) => wallClockParts(row.createdAt, timezone).date === today,
  )

  return NextResponse.json({
    enabled: true,
    config: {
      carparkId: config.carparkId,
      carparkName: config.carparkName,
      durationMinutes: config.durationMinutes,
    },
    health: await parkingHealthForVenue(effectiveVenueId, now),
    timezone,
    today,
    registrations,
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

  const config = await prisma.parkingConfig.findUnique({
    where: { venueId: effectiveVenueId },
  })
  if (!config || !config.enabled || config.deletedAt) {
    return NextResponse.json({ error: 'PARKING NOT ENABLED' }, { status: 403 })
  }
  if (!config.carparkId) {
    return NextResponse.json({ error: 'PARKING IS NOT CONFIGURED' }, { status: 400 })
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const plate = normalisePlate(typeof body.licensePlate === 'string' ? body.licensePlate : '')
  if (!isValidPlate(plate)) {
    return NextResponse.json(
      { error: 'NUMBER PLATE MUST BE 1–6 LETTERS OR DIGITS' },
      { status: 422 },
    )
  }

  const arrivedAt = new Date(typeof body.arrivedAt === 'string' ? body.arrivedAt : '')
  if (Number.isNaN(arrivedAt.getTime())) {
    return NextResponse.json({ error: 'ARRIVAL TIME IS NOT VALID' }, { status: 422 })
  }

  const now = new Date()
  const arrivalCheck = checkArrival(arrivedAt, now, config.durationMinutes)
  if (arrivalCheck.error) {
    return NextResponse.json({ error: arrivalCheck.error }, { status: 422 })
  }

  const timezone = ctx.timezone
  const today = wallClockParts(now, timezone).date

  const recent = await prisma.parkingRegistration.findMany({
    where: { venueId: effectiveVenueId, licensePlate: plate, deletedAt: null },
    orderBy: { createdAt: 'desc' },
    take: 20,
  })
  const duplicate = findBlockingParkingRegistration(recent, {
    today,
    timezone,
    now,
  })

  const extendUrl = buildSelectTimeUrl({
    baseUrl: SCAN2PAY_BASE_URL,
    carparkId: config.carparkId,
    carparkName: config.carparkName,
    plate,
  })

  if (duplicate) {
    // The vendor page is authoritative: a live session ("nothing owed yet") and
    // an expired one (Extend Previous pays for time used) need different
    // actions. Read-only probe — no session is created. If it fails, fall back
    // to the registration's own window via resolveExistingKind.
    let vendorKind: ExistingSessionKind | null = null
    let existingExpiry: string | null = null
    try {
      const select = await fetchSelectTime(
        {
          baseUrl: SCAN2PAY_BASE_URL,
          carparkId: config.carparkId,
          carparkName: config.carparkName,
          durationMinutes: config.durationMinutes,
        },
        plate,
        { timeoutMs: DUPLICATE_PROBE_TIMEOUT_MS },
      )
      vendorKind = select.existing.existingKind ?? null
      existingExpiry = select.existing.expiry ?? null
    } catch {
      vendorKind = null
    }
    const existingKind = resolveExistingKind({
      existingKind: vendorKind,
      expiresAt: duplicate.expiresAt,
      now,
    })

    return NextResponse.json(
      {
        error: 'THIS PLATE IS ALREADY REGISTERED TODAY',
        registration: duplicate,
        extendUrl,
        existingKind,
        existingExpiry,
        timezone,
        sharedFrom: ftpSharedFrom(ctx),
      },
      { status: 409 },
    )
  }

  const ftp = await prisma.ftpSettings.findUnique({
    where: { venueId: effectiveVenueId },
    select: { contactEmail: true },
  })

  const result = await registerParking({
    target: {
      baseUrl: SCAN2PAY_BASE_URL,
      carparkId: config.carparkId,
      carparkName: config.carparkName,
      durationMinutes: config.durationMinutes,
    },
    plate,
    arrivedAt,
    timezone,
    customerEmail: ftp?.contactEmail ?? null,
  })

  const registration = await prisma.parkingRegistration.create({
    data: {
      // Shared operational rows are stamped at the effective venue (#424).
      venueId: effectiveVenueId,
      staffId: session.staffId,
      licensePlate: plate,
      carparkId: config.carparkId,
      carparkName: config.carparkName,
      arrivedAt,
      startsAt: result.window.startsAt,
      expiresAt: result.window.expiresAt,
      durationMinutes: config.durationMinutes,
      status: result.status,
      confirmationRef: result.confirmationRef ?? null,
      responseSnippet: result.snippet || null,
      httpStatus: result.httpStatus,
    },
  })

  if (!result.ok) {
    return NextResponse.json(
      { error: result.message, result, registration, extendUrl },
      { status: 502 },
    )
  }

  // The vendor already holds a session for this plate even though we had no
  // local row (e.g. it was started only at the 90-minute kiosk, which stores no
  // plate). The row above is kept as an ALREADY_ACTIVE blocker, and the
  // response mirrors the local-duplicate 409 shape so the UI offers PAY /
  // EXTEND instead of a fresh "PARKING REGISTERED" card.
  if (result.status === 'ALREADY_ACTIVE') {
    return NextResponse.json(
      {
        error: 'THIS PLATE IS ALREADY REGISTERED TODAY',
        alreadyActive: true,
        result,
        registration,
        extendUrl,
        existingKind: result.existing?.existingKind ?? null,
        existingExpiry: result.existing?.expiry ?? null,
        timezone,
        sharedFrom: ftpSharedFrom(ctx),
      },
      { status: 409 },
    )
  }

  return NextResponse.json({
    result,
    registration,
    extendUrl,
    existingKind: result.existing?.existingKind ?? null,
    timezone,
    sharedFrom: ftpSharedFrom(ctx),
  })
}
