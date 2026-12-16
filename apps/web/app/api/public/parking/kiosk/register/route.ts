import { NextRequest, NextResponse } from 'next/server'
import QRCode from 'qrcode'
import { prisma } from '@hospo-ops/db'
import { resolveFtpContext } from '@/lib/ftp-source.server'
import {
  buildParkingWindow,
  buildSelectTimeUrl,
  findBlockingParkingRegistration,
  isValidPlate,
  normalisePlate,
  resolveExistingKind,
  SCAN2PAY_BASE_URL,
  wallClockParts,
} from '@/lib/parking'
import { formatKioskClock } from '@/lib/parking-kiosk'
import { getKioskSession } from '@/lib/parking-kiosk.server'
import { registerParking } from '@/lib/scan2pay.server'
import { clientKey, createRateLimiter } from '@/lib/rate-limit'

// Customer-facing registration. Deliberately writes NOTHING to the database:
// the plate exists only in the Scan2Pay session and the browser's memory, and
// the kiosk clears it when the visible timer runs out. The shared
// ParkingRegistration check (#424) is read-only — it only detects a plate
// already registered through any venue sharing this FTP source.

const limiter = createRateLimiter(20, 60_000)

function noStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

export async function POST(req: NextRequest) {
  const limit = limiter.take(clientKey(req.headers))
  if (!limit.allowed) {
    return noStore({ error: 'TOO MANY ATTEMPTS — PLEASE SPEAK WITH STAFF' }, 429)
  }

  const session = await getKioskSession()
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>

  // Open kiosks (code off) identify the venue in the body. A session always
  // wins, so a previously unlocked iPad keeps working after the mode changes.
  // #424: the id is the CONSUMER venue; settings/data resolve at the effective
  // (source) venue and a broken share fails closed.
  const venueId =
    session?.venueId ?? (typeof body.venueId === 'string' ? body.venueId : '')
  if (!venueId) return noStore({ error: 'KIOSK LOCKED' }, 401)

  const resolved = await resolveFtpContext(venueId)
  if (!resolved.ok) return noStore({ error: 'KIOSK LOCKED' }, 401)
  const effectiveVenueId = resolved.context.effectiveVenueId

  const [settings, config] = await Promise.all([
    prisma.ftpSettings.findUnique({ where: { venueId: effectiveVenueId } }),
    prisma.parkingConfig.findUnique({ where: { venueId: effectiveVenueId } }),
  ])

  if (!settings || settings.deletedAt || !settings.kioskEnabled) {
    return noStore({ error: 'KIOSK LOCKED' }, 401)
  }
  if (settings.kioskRequireCode === true) {
    if (!session || settings.kioskCodeHash !== session.codeHash) {
      return noStore({ error: 'KIOSK LOCKED' }, 401)
    }
  }
  if (!config || !config.enabled || config.deletedAt || !config.carparkId) {
    return noStore({ error: 'GUEST PARKING IS NOT ENABLED FOR THIS VENUE' }, 403)
  }

  const plate = normalisePlate(typeof body.licensePlate === 'string' ? body.licensePlate : '')
  if (!isValidPlate(plate)) {
    return noStore({ error: 'NUMBER PLATE MUST BE 1—6 LETTERS OR DIGITS' }, 422)
  }

  const timezone = resolved.context.timezone
  const now = new Date()

  // Shared 90-minute duplicate guard (#424): read the shared ParkingRegistration
  // rows at the effective/source venue (never the consumer's own legacy rows).
  // A plate registered through venue A blocks venue B on the same shared day —
  // or while a CONFIRMED window is still running across local midnight.
  const recent = await prisma.parkingRegistration.findMany({
    where: { venueId: effectiveVenueId, licensePlate: plate, deletedAt: null },
    orderBy: { createdAt: 'desc' },
    take: 20,
  })
  const duplicate = findBlockingParkingRegistration(recent, {
    today: wallClockParts(now, timezone).date,
    timezone,
    now,
  })

  const startedAt = Date.now()
  let result
  if (duplicate) {
    const expiresRaw = duplicate.expiresAt
    const expiresAt =
      expiresRaw instanceof Date
        ? expiresRaw
        : expiresRaw
          ? new Date(expiresRaw)
          : null
    const validExpiry = expiresAt && !Number.isNaN(expiresAt.getTime()) ? expiresAt : null
    const parts = validExpiry ? wallClockParts(validExpiry, timezone) : null
    const expiryLabel = parts
      ? `${parts.date.slice(8, 10)}-${parts.date.slice(5, 7)}-${parts.date.slice(0, 4)} ${parts.time.slice(0, 5)}`
      : null
    result = {
      status: 'ALREADY_ACTIVE' as const,
      ok: true,
      message: 'THIS PLATE ALREADY HAS A SESSION TODAY',
      licensePlate: plate,
      window: buildParkingWindow(now, timezone, config.durationMinutes),
      snippet: '',
      httpStatus: 200,
      existing: {
        active: true,
        expiry: expiryLabel ?? undefined,
        existingKind: resolveExistingKind({ expiresAt: validExpiry, now }),
      },
    }
  } else {
    result = await registerParking({
      target: {
        baseUrl: SCAN2PAY_BASE_URL,
        carparkId: config.carparkId,
        carparkName: config.carparkName,
        durationMinutes: config.durationMinutes,
      },
      plate,
      arrivedAt: now,
      timezone,
      customerEmail: settings.contactEmail,
    })
  }

  // Anonymous metric only: no plate, no hash, no staff identity. Never block
  // the kiosk on a metrics write.
  prisma.parkingKioskEvent
    .create({
      data: {
        // Shared operational rows are stamped at the effective venue (#424).
        venueId: effectiveVenueId,
        status: result.status,
        reason: result.message?.slice(0, 500) ?? null,
        httpStatus: result.httpStatus,
        durationMs: Date.now() - startedAt,
        carparkId: config.carparkId,
        carparkName: config.carparkName,
      },
    })
    .catch(() => {})

  const linkUrl = buildSelectTimeUrl({
    baseUrl: SCAN2PAY_BASE_URL,
    carparkId: config.carparkId,
    carparkName: config.carparkName,
    plate,
  })

  let qrDataUrl: string | null = null
  try {
    qrDataUrl = await QRCode.toDataURL(linkUrl, {
      width: 520,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#0A0A0A', light: '#FFFFFF' },
    })
  } catch {
    qrDataUrl = null
  }

  return noStore({
    status: result.status,
    ok: result.ok,
    message: result.message,
    plate,
    endTime: formatKioskClock(result.window.expiresAt, timezone),
    expiresAt: result.window.expiresAt.toISOString(),
    existingExpiry: result.existing?.expiry ?? null,
    existingKind: result.existing?.existingKind ?? null,
    alreadyActive: result.status === 'ALREADY_ACTIVE',
    qrDataUrl,
    linkUrl,
    carparkName: config.carparkName,
    durationMinutes: config.durationMinutes,
    timezone,
  })
}
