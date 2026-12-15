import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, Prisma } from '@hospo-ops/db'
import { resolveAvailabilityPresets, parseAvailabilityCutoff } from '@/lib/availability'
import { parseVenueWorkerSessionMinutes } from '@/lib/worker-session-timeout'
import { normaliseSwiftPosBaseUrl, normaliseSwiftPosAuthMode, normaliseSwiftPosToken } from '@/lib/swiftpos-connection'
import { parseDocketRefreshSeconds } from '@/lib/swiftpos-dockets'
import { parseSwiftPosRefreshMinutes } from '@/lib/dashboard-refresh'
import {
  normaliseSwiftPosSalesPullTime,
  normaliseSwiftPosTradingDayStart,
} from '@/lib/swiftpos-trading-day'
import { encryptSecret } from '@/lib/secret-encryption.server'
import { publicSwiftPosVenue } from '@/lib/swiftpos-auth.server'
import { getAccessibleVenueIds } from '@/lib/venue-scope'
import { canShareFromVenue, recordVenueShareEvent } from '@/lib/venue-sharing.server'
import { canManageVenueSharing } from '@/lib/permissions'

interface Params {
  params: { id: string }
}

export async function PUT(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const isAdmin = session.user.role === 'ADMIN'
  const isOwnVenueManager = session.user.role === 'MANAGER' && (
    session.user.venueId === params.id ||
    (session.user.availableVenueIds ?? []).includes(params.id)
  )
  if (!isAdmin && !isOwnVenueManager) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await req.json()
  const { name, address, timezone, isActive, loadedRosterUrl, googleCalendarUrl, icalFeedUrl, calendarImportEnabled, swiftPosBaseUrl, swiftPosAuthMode, swiftPosAuthToken, clearSwiftPosAuthToken, swiftPosDocketRefreshSeconds, swiftPosSalesRefreshMinutes, swiftPosTradingDayStart, swiftPosSalesPullTime, externalRefreshMinutes, availabilityLockDays, availabilityCutoff, availabilityPresets, staffCanDeleteAvailabilityComments, workerSessionTimeoutMinutes, sharingEnabled, sharedWooVenueId, sharedIvvyVenueId, latitude, longitude, locationLabel, weatherEnabled } = body

  const data: Record<string, unknown> = {}
  // Integration settings — editable by an admin or the venue's own manager.
  if (loadedRosterUrl !== undefined) data.loadedRosterUrl = loadedRosterUrl?.trim() || null
  if (googleCalendarUrl !== undefined) data.googleCalendarUrl = googleCalendarUrl?.trim() || null
  if (icalFeedUrl !== undefined) data.icalFeedUrl = icalFeedUrl?.trim() || null
  // Calendar import switch (#254) — off stops new imports/feed creation only;
  // existing events and feeds are left for the admin to remove.
  if (calendarImportEnabled !== undefined) data.calendarImportEnabled = calendarImportEnabled === true
  // SwiftDOSnet base URL — the SwiftPOS sales feed that drives consumption.
  // http/https only: HHH never holds a SQL Server driver/host/port, so SQL
  // schemes, userinfo, a query/hash and ports 1433/1434 are rejected (422).
  if (swiftPosBaseUrl !== undefined) {
    const raw = typeof swiftPosBaseUrl === 'string' ? swiftPosBaseUrl.trim() : ''
    let nextUrl: string | null = null
    if (raw) {
      const parsed = normaliseSwiftPosBaseUrl(raw)
      if (!parsed.ok) {
        return NextResponse.json({ error: parsed.error }, { status: 422 })
      }
      nextUrl = parsed.url
    }

    // A different target invalidates the cached connection check — the snapshot
    // describes the old URL, not the new one. (The health/data routes cache
    // their verdicts because a save does not re-run the check.)
    const current = await prisma.venue.findUnique({
      where: { id: params.id },
      select: { swiftPosBaseUrl: true },
    })
    const previous = current?.swiftPosBaseUrl?.trim() || null
    if (nextUrl !== previous) {
      data.swiftPosLastCheckAt = null
      data.swiftPosLastCheckOk = null
      data.swiftPosLastCheck = Prisma.DbNull
    }
    data.swiftPosBaseUrl = nextUrl
  }
  // SwiftDOSnet auth (#221 PR 5). The token is write-only: a blank value keeps
  // the stored token, an explicit `clearSwiftPosAuthToken` removes it, and a new
  // value overwrites it (AES-256-GCM encrypted at rest). A saved mode/token
  // invalidates the cached check so the strip/data routes cannot judge a new
  // credential by the old verdict.
  let swiftPosAuthChanged = false
  if (swiftPosAuthMode !== undefined) {
    const mode = normaliseSwiftPosAuthMode(swiftPosAuthMode)
    if (!mode) {
      return NextResponse.json({ error: 'AUTH MODE MUST BE NONE OR TOKEN' }, { status: 422 })
    }
    data.swiftPosAuthMode = mode
    swiftPosAuthChanged = true
  }
  if (clearSwiftPosAuthToken === true) {
    data.swiftPosAuthToken = null
    // The rotation stamp describes the stored token; clearing removes both.
    data.swiftPosTokenUpdatedAt = null
    // Clearing the token also resets the mode: a venue left in TOKEN mode
    // would otherwise read `AUTH REQUIRED — TOKEN NOT CONFIGURED` until the
    // operator remembered to switch it. An explicit mode in the same request
    // still wins.
    if (swiftPosAuthMode === undefined) data.swiftPosAuthMode = 'NONE'
    swiftPosAuthChanged = true
  }
  if (swiftPosAuthToken !== undefined) {
    const parsed = normaliseSwiftPosToken(swiftPosAuthToken)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 422 })
    if (parsed.token !== null) {
      data.swiftPosAuthToken = encryptSecret(parsed.token)
      // Rotation audit (#313): only a real token overwrite moves the stamp.
      // Mode-only / blank-token / URL saves leave it untouched.
      data.swiftPosTokenUpdatedAt = new Date()
      swiftPosAuthChanged = true
    }
  }
  if (swiftPosAuthChanged) {
    data.swiftPosLastCheckAt = null
    data.swiftPosLastCheckOk = null
    data.swiftPosLastCheck = Prisma.DbNull
  }
  // Docket refresh setting (#312): whole seconds, 5–60 (400 otherwise). The
  // dockets route clamps the stored value too, so a hand-edited DB cannot
  // hammer the vendor.
  if (swiftPosDocketRefreshSeconds !== undefined) {
    const parsed = parseDocketRefreshSeconds(swiftPosDocketRefreshSeconds)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    data.swiftPosDocketRefreshSeconds = parsed.seconds
  }
  // Dashboard sales-by-location widget refresh (#315): whole minutes 1-60
  // (default 5). Blank/null falls back to 5; anything else is a 422. The
  // summary route clamps the stored value too.
  if (swiftPosSalesRefreshMinutes !== undefined) {
    const parsed = parseSwiftPosRefreshMinutes(swiftPosSalesRefreshMinutes)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 422 })
    data.swiftPosSalesRefreshMinutes = parsed.minutes
  }
  // Trading day + scheduled sales pull (#123): strict HH:mm; blank falls back
  // to the defaults (06:00 / 06:05), malformed input is a 422 with no write.
  if (swiftPosTradingDayStart !== undefined) {
    const parsed = normaliseSwiftPosTradingDayStart(swiftPosTradingDayStart)
    if (parsed === null) {
      return NextResponse.json(
        { error: 'TRADING DAY START MUST BE HH:MM (00:00–23:59)' },
        { status: 422 },
      )
    }
    data.swiftPosTradingDayStart = parsed
  }
  if (swiftPosSalesPullTime !== undefined) {
    const parsed = normaliseSwiftPosSalesPullTime(swiftPosSalesPullTime)
    if (parsed === null) {
      return NextResponse.json(
        { error: 'SALES PULL TIME MUST BE HH:MM (00:00–23:59)' },
        { status: 422 },
      )
    }
    data.swiftPosSalesPullTime = parsed
  }
  if (externalRefreshMinutes !== undefined) data.externalRefreshMinutes = Number(externalRefreshMinutes) || 0

  // Weather location (#234) — editable by an admin or the venue's own manager,
  // like the other integration settings. Coordinates are validated, and weather
  // cannot be enabled without them. A moved venue drops the cached forecast so
  // the next read fetches for the new point.
  if (
    latitude !== undefined ||
    longitude !== undefined ||
    locationLabel !== undefined ||
    weatherEnabled !== undefined ||
    (isAdmin && timezone !== undefined)
  ) {
    const current = await prisma.venue.findUnique({
      where: { id: params.id },
      select: { latitude: true, longitude: true, timezone: true },
    })
    const nextLat = latitude !== undefined ? optionalLatitude(latitude) : (current?.latitude ?? null)
    const nextLon = longitude !== undefined ? optionalLongitude(longitude) : (current?.longitude ?? null)
    if (nextLat === 'INVALID' || nextLon === 'INVALID') {
      return NextResponse.json({ error: 'Coordinates must be valid latitude/longitude numbers' }, { status: 422 })
    }
    if (weatherEnabled === true && (nextLat === null || nextLon === null)) {
      return NextResponse.json({ error: 'Set coordinates before enabling weather' }, { status: 422 })
    }
    if (latitude !== undefined) data.latitude = nextLat
    if (longitude !== undefined) data.longitude = nextLon
    if (locationLabel !== undefined) {
      data.locationLabel = typeof locationLabel === 'string' && locationLabel.trim()
        ? locationLabel.toUpperCase().trim()
        : null
    }
    if (weatherEnabled !== undefined) data.weatherEnabled = weatherEnabled === true
    const coordsChanged =
      (latitude !== undefined && nextLat !== (current?.latitude ?? null)) ||
      (longitude !== undefined && nextLon !== (current?.longitude ?? null))
    // The cache groups hourly samples into venue-local days, so a timezone
    // change invalidates it just like a move.
    const timezoneChanged =
      isAdmin && timezone !== undefined && String(timezone) !== (current?.timezone ?? '')
    if (coordsChanged || timezoneChanged) {
      data.weatherLastFetchedAt = null
      await prisma.weatherCache.updateMany({
        where: { venueId: params.id, deletedAt: null },
        data: { deletedAt: new Date() },
      })
    }
  }
  // Roster availability cut-off (0 = no lock) — admin or the venue's manager.
  if (availabilityLockDays !== undefined) data.availabilityLockDays = Math.max(0, Math.floor(Number(availabilityLockDays) || 0))
  // Weekly request deadline (null = no deadline) — validated against the
  // weekday range + 15-minute grid.
  if (availabilityCutoff !== undefined) {
    const parsed = parseAvailabilityCutoff(availabilityCutoff)
    data.availabilityCutoff = parsed ? (parsed as unknown as Prisma.InputJsonValue) : Prisma.DbNull
  }
  // Quick-pick preset sections (labels, windows, audiences) — validated against
  // the 15-minute grid so a bad payload can never poison the day editors. A
  // legacy flat array is accepted and stored as one `BOTH` section.
  if (availabilityPresets !== undefined) {
    data.availabilityPresets = {
      sections: resolveAvailabilityPresets(availabilityPresets),
    } as unknown as Prisma.InputJsonValue
  }
  // Staff comment-delete permission — default off (managers only).
  if (staffCanDeleteAvailabilityComments !== undefined) {
    data.staffCanDeleteAvailabilityComments = staffCanDeleteAvailabilityComments === true
  }
  // Worker phone-session idle timeout. Blank / 0 / null = env fallback;
  // non-numeric input is rejected (400) and other numbers are clamped to the
  // supported 5–480 minute window.
  if (workerSessionTimeoutMinutes !== undefined) {
    const parsed = parseVenueWorkerSessionMinutes(workerSessionTimeoutMinutes)
    if (!parsed.ok) {
      return NextResponse.json(
        { error: 'Worker session timeout must be a number between 5 and 480' },
        { status: 400 }
      )
    }
    data.workerSessionTimeoutMinutes = parsed.minutes
  }
  // Venue sharing settings. The SOURCE venue opts in: the linked source must
  // be live and share that integration scope (#322). The actor must be able to
  // access the source too, so a manager cannot link a venue they cannot see.
  // Sharing changes are ADMIN + unrestricted MANAGER only, the same rule as
  // Settings → SHARING — a restricted manager cannot flip the master gate or
  // borrow another venue's integration (#322 review B3).
  const sharingFieldsPresent =
    'sharingEnabled' in body || 'sharedWooVenueId' in body || 'sharedIvvyVenueId' in body
  if (sharingFieldsPresent && !(await canManageVenueSharing(session))) {
    return NextResponse.json(
      { error: 'ONLY AN ADMIN OR UNRESTRICTED MANAGER CAN CHANGE SHARING' },
      { status: 403 },
    )
  }
  if (sharingEnabled !== undefined) data.sharingEnabled = sharingEnabled === true
  const shareAudits: Array<{ sourceVenueId: string; scope: 'WOO' | 'IVVY'; action: 'GRANT' | 'REVOKE' }> = []
  const currentLinks = await prisma.venue.findUnique({
    where: { id: params.id },
    select: { sharedWooVenueId: true, sharedIvvyVenueId: true, sharingEnabled: true },
  })

  if (sharedWooVenueId !== undefined) {
    if (sharedWooVenueId && sharedWooVenueId !== params.id) {
      if (!getAccessibleVenueIds(session).includes(sharedWooVenueId)) {
        return NextResponse.json({ error: 'SOURCE VENUE NOT AVAILABLE TO THIS SESSION' }, { status: 403 })
      }
      const source = await canShareFromVenue(sharedWooVenueId, 'WOO')
      if (!source.ok) {
        return NextResponse.json({ error: source.error }, { status: source.status })
      }
      data.sharedWooVenueId = sharedWooVenueId
    } else {
      data.sharedWooVenueId = null
    }
  }

  if (sharedIvvyVenueId !== undefined) {
    if (sharedIvvyVenueId && sharedIvvyVenueId !== params.id) {
      if (!getAccessibleVenueIds(session).includes(sharedIvvyVenueId)) {
        return NextResponse.json({ error: 'SOURCE VENUE NOT AVAILABLE TO THIS SESSION' }, { status: 403 })
      }
      const source = await canShareFromVenue(sharedIvvyVenueId, 'IVVY')
      if (!source.ok) {
        return NextResponse.json({ error: source.error }, { status: source.status })
      }
      data.sharedIvvyVenueId = sharedIvvyVenueId
    } else {
      data.sharedIvvyVenueId = null
    }
  }

  // Audit only a REAL link change: re-saving the same source is not a new grant.
  if (data.sharedWooVenueId !== undefined) {
    const previous = currentLinks?.sharedWooVenueId ?? null
    const next = (data.sharedWooVenueId as string | null) ?? null
    if (previous !== next) {
      if (previous) shareAudits.push({ sourceVenueId: previous, scope: 'WOO', action: 'REVOKE' })
      if (next) shareAudits.push({ sourceVenueId: next, scope: 'WOO', action: 'GRANT' })
    }
  }
  if (data.sharedIvvyVenueId !== undefined) {
    const previous = currentLinks?.sharedIvvyVenueId ?? null
    const next = (data.sharedIvvyVenueId as string | null) ?? null
    if (previous !== next) {
      if (previous) shareAudits.push({ sourceVenueId: previous, scope: 'IVVY', action: 'REVOKE' })
      if (next) shareAudits.push({ sourceVenueId: next, scope: 'IVVY', action: 'GRANT' })
    }
  }
  // Core venue fields — admin only.
  if (isAdmin) {
    if (name !== undefined) data.name = String(name).toUpperCase().trim()
    if (address !== undefined) data.address = address?.trim() ?? null
    if (timezone !== undefined) data.timezone = timezone
    if (isActive !== undefined) data.isActive = isActive
  }

  const venue = await prisma.venue.update({ where: { id: params.id }, data })
  if (
    sharingEnabled !== undefined &&
    (currentLinks?.sharingEnabled ?? false) !== (sharingEnabled === true)
  ) {
    await recordVenueShareEvent({
      sourceVenueId: params.id,
      targetVenueId: params.id,
      scope: 'MASTER',
      action: 'SCOPE',
      itemCount: 0,
      reason: sharingEnabled === true ? 'MASTER SHARING ON' : 'MASTER SHARING OFF',
      session,
    })
  }
  for (const audit of shareAudits) {
    await recordVenueShareEvent({
      sourceVenueId: audit.sourceVenueId,
      targetVenueId: params.id,
      scope: audit.scope,
      action: audit.action,
      itemCount: 1,
      session,
    })
  }
  // Never serialise the write-only token — only its derived configured/hint state.
  return NextResponse.json(publicSwiftPosVenue(venue))
}

/** null/blank = clear; a finite number in range = use it; anything else = INVALID. */
function optionalLatitude(value: unknown): number | null | 'INVALID' {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  if (!Number.isFinite(n) || n < -90 || n > 90) return 'INVALID'
  return n
}

function optionalLongitude(value: unknown): number | null | 'INVALID' {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  if (!Number.isFinite(n) || n < -180 || n > 180) return 'INVALID'
  return n
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session || session.user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  await prisma.venue.update({
    where: { id: params.id },
    data: { deletedAt: new Date(), isActive: false },
  })

  return NextResponse.json({ success: true })
}
