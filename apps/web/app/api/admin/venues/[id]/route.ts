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
import { getAccessibleVenueIds } from '@/lib/venue-scope'
import { canShareFromVenue, recordVenueShareEvent } from '@/lib/venue-sharing.server'
import { canManageVenueSharing, guardGlobalAccess, sessionHasPermissionAnywhere } from '@/lib/permissions'
import {
  SWIFTPOS_SOURCE_FIELDS,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'
import {
  LOCATION_SOURCE_NESTED_SELECT,
  resolveVenueLocationSource,
  type LocationSourceVenueRow,
} from '@/lib/location-source.server'
import { serializeVenueForAdmin } from '@/lib/venue-admin-serialization.server'
import { parseLicenceNotificationEmail } from '@/lib/licence-email'
import { parseAlcoholVenueSettings } from '@/lib/alcohol-settings'
import { parseVenueLocationIdsInput } from '@/lib/swiftpos-location-filter'
import { formatSwiftPosLocationConflictError } from '@/lib/swiftpos-venue-locations'
import { findSwiftPosLocationSaveConflict } from '@/lib/swiftpos-venue-locations.server'
import { parseMasterGroupLocationMapInput } from '@/lib/swiftpos-master-groups'
import {
  isSwiftPosGiftCardConfigEmpty,
  parseSwiftPosGiftCardConfigInput,
} from '@/lib/swiftpos-gift-cards'
import { parseVenueExcludedTableNumbersInput } from '@/lib/swiftpos-pending-sales'
import { parseTemperaturePickerSetting } from '@/lib/food-safety-temperature'
import { normaliseImageFileRef } from '@/lib/print-blocks'
import {
  normaliseGoogleReviewUrl,
  parseReviewRequestCooldownDaysInput,
} from '@/lib/review-requests'

interface Params {
  params: { id: string }
}

interface LocationSourceWrite {
  latitude?: number | null
  longitude?: number | null
  locationLabel?: string | null
  weatherLastFetchedAt?: null
}

interface SwiftPosSourceWrite {
  swiftPosBaseUrl?: string | null
  swiftPosAuthMode?: 'NONE' | 'TOKEN'
  swiftPosAuthToken?: string | null
  swiftPosTokenUpdatedAt?: Date | null
  swiftPosLastCheckAt?: null
  swiftPosLastCheckOk?: null
  swiftPosLastCheck?: typeof Prisma.DbNull
  swiftPosDocketRefreshSeconds?: number
  swiftPosSalesRefreshMinutes?: number
  swiftPosTradingDayStart?: string
  swiftPosSalesPullTime?: string
}

export async function PUT(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const isAdmin = await sessionHasPermissionAnywhere(session, 'settings.system.manage')
  const isOwnVenueManager = getAccessibleVenueIds(session).includes(params.id)
  if (!isAdmin && !isOwnVenueManager) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await req.json()
  const {
    name,
    address,
    timezone,
    isActive,
    brandName,
    brandPhone,
    brandEmail,
    brandWebsite,
    brandLogoFile,
    loadedRosterUrl,
    googleCalendarUrl,
    icalFeedUrl,
    calendarImportEnabled,
    swiftPosBaseUrl,
    swiftPosAuthMode,
    swiftPosAuthToken,
    clearSwiftPosAuthToken,
    swiftPosDocketRefreshSeconds,
    swiftPosSalesRefreshMinutes,
    swiftPosTradingDayStart,
    swiftPosSalesPullTime,
    swiftPosLocationIds,
    swiftPosMasterGroupLocationMap,
    swiftPosExcludedTableNumbers,
    swiftPosGiftCardConfig,
    externalRefreshMinutes,
    availabilityLockDays,
    availabilityCutoff,
    availabilityPresets,
    staffCanDeleteAvailabilityComments,
    workerSessionTimeoutMinutes,
    sharingEnabled,
    sharedWooVenueId,
    sharedIvvyVenueId,
    sharedSwiftPosVenueId,
    sharedLocationVenueId,
    sharedFtpVenueId,
    latitude,
    longitude,
    locationLabel,
    weatherEnabled,
    dlcNotificationEmail,
    policeNotificationEmail,
    sellsAlcohol,
    workerFoodSafetyEnabled,
    foodSafetyTemperaturePicker,
    googleReviewUrl,
    reviewRequestCooldownDays,
  } = body

  // Sharing settings are ADMIN + unrestricted MANAGER only (same rule as
  // Settings → SHARING). Checked before anything is read or written.
  const sharingFieldsPresent =
    'sharingEnabled' in body ||
    'sharedWooVenueId' in body ||
    'sharedIvvyVenueId' in body ||
    'sharedSwiftPosVenueId' in body ||
    'sharedLocationVenueId' in body ||
    'sharedFtpVenueId' in body
  if (sharingFieldsPresent && !(await canManageVenueSharing(session))) {
    return NextResponse.json(
      { error: 'ONLY AN ADMIN OR UNRESTRICTED MANAGER CAN CHANGE SHARING' },
      { status: 403 },
    )
  }

  // One read of the current row covers pointer links, shared-source resolution
  // and the local weather/SwiftPOS fallbacks (#423).
  const current = await prisma.venue.findUnique({
    where: { id: params.id },
    select: {
      name: true,
      timezone: true,
      latitude: true,
      longitude: true,
      locationLabel: true,
      sharingEnabled: true,
      sharingScopes: true,
      sharedWooVenueId: true,
      sharedIvvyVenueId: true,
      sharedSwiftPosVenueId: true,
      sharedLocationVenueId: true,
      sharedFtpVenueId: true,
      swiftPosBaseUrl: true,
      swiftPosAuthMode: true,
      swiftPosAuthToken: true,
      swiftPosTokenUpdatedAt: true,
      swiftPosTradingDayStart: true,
      swiftPosSalesPullTime: true,
      swiftPosSalesRefreshMinutes: true,
      swiftPosDocketRefreshSeconds: true,
      sharedSwiftPosVenue: { select: SWIFTPOS_SOURCE_FIELDS },
      sharedLocationVenue: { select: LOCATION_SOURCE_NESTED_SELECT },
    },
  })

  const data: Record<string, unknown> = {}
  // Licence notification template recipients (#417). Blank/null clears; a
  // malformed address is rejected before anything is written. No automatic send.
  if (dlcNotificationEmail !== undefined) {
    const parsed = parseLicenceNotificationEmail(dlcNotificationEmail)
    if (!parsed.ok) {
      return NextResponse.json({ error: 'DLC NOTIFICATION EMAIL IS NOT A VALID EMAIL' }, { status: 422 })
    }
    data.dlcNotificationEmail = parsed.value
  }
  if (policeNotificationEmail !== undefined) {
    const parsed = parseLicenceNotificationEmail(policeNotificationEmail)
    if (!parsed.ok) {
      return NextResponse.json({ error: 'POLICE NOTIFICATION EMAIL IS NOT A VALID EMAIL' }, { status: 422 })
    }
    data.policeNotificationEmail = parsed.value
  }
  // Liquor licensing toggle (#431): only a real boolean writes; omitted leaves
  // the setting untouched and a non-boolean value is ignored. Turning it off
  // never deletes existing venue licences.
  if (typeof sellsAlcohol === 'boolean') data.sellsAlcohol = sellsAlcohol
  // Worker food-safety records screen switch (#406): off by default; only a
  // real boolean writes, omitted leaves it untouched, non-boolean is ignored.
  if (typeof workerFoodSafetyEnabled === 'boolean') {
    data.workerFoodSafetyEnabled = workerFoodSafetyEnabled
  }
  // Worker food-safety quick temperature picker (#498): null clears back to the
  // defaults; malformed/out-of-range is rejected before anything is written.
  // Omitted leaves the stored setting untouched.
  if (foodSafetyTemperaturePicker !== undefined) {
    const parsed = parseTemperaturePickerSetting(foodSafetyTemperaturePicker)
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error }, { status: 422 })
    }
    data.foodSafetyTemperaturePicker = parsed.value
      ? (parsed.value as unknown as Prisma.InputJsonValue)
      : Prisma.DbNull
  }
  // Print branding (#538): optional overrides printed on A5 voucher/adverts.
  // Blank/null clears; malformed values are rejected before anything is written.
  const brandTextFields: [string, unknown, string, number][] = [
    ['brandName', brandName, 'PRINT BRAND NAME', 100],
    ['brandPhone', brandPhone, 'PRINT BRAND PHONE', 60],
    ['brandWebsite', brandWebsite, 'PRINT BRAND WEBSITE', 200],
  ]
  for (const [key, value, label, max] of brandTextFields) {
    if (value === undefined) continue
    if (value !== null && typeof value !== 'string') {
      return NextResponse.json({ error: `${label} MUST BE TEXT` }, { status: 422 })
    }
    const clean = typeof value === 'string' ? value.trim() : ''
    if (clean.length > max) {
      return NextResponse.json(
        { error: `${label} MUST BE ${max} CHARACTERS OR FEWER` },
        { status: 422 },
      )
    }
    data[key] = clean || null
  }
  if (brandEmail !== undefined) {
    if (brandEmail !== null && typeof brandEmail !== 'string') {
      return NextResponse.json({ error: 'PRINT BRAND EMAIL MUST BE TEXT' }, { status: 422 })
    }
    const clean = typeof brandEmail === 'string' ? brandEmail.trim() : ''
    if (clean && (clean.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean))) {
      return NextResponse.json({ error: 'PRINT BRAND EMAIL IS NOT A VALID EMAIL' }, { status: 422 })
    }
    data.brandEmail = clean || null
  }
  if (brandLogoFile !== undefined) {
    if (brandLogoFile === null || brandLogoFile === '') {
      data.brandLogoFile = null
    } else {
      const file = normaliseImageFileRef(brandLogoFile)
      if (!file) {
        return NextResponse.json(
          { error: 'PRINT BRAND LOGO MUST BE AN UPLOADED PNG/JPEG/WEBP IMAGE' },
          { status: 422 },
        )
      }
      data.brandLogoFile = file
    }
  }
  // Review requests (#537): Google review URL (http/https only, blank clears)
  // + per-venue cooldown window (clamped 1-365 on write, default 30 days).
  if (googleReviewUrl !== undefined) {
    const parsed = normaliseGoogleReviewUrl(googleReviewUrl)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 422 })
    data.googleReviewUrl = parsed.value
  }
  if (reviewRequestCooldownDays !== undefined) {
    const parsed = parseReviewRequestCooldownDaysInput(reviewRequestCooldownDays)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 422 })
    data.reviewRequestCooldownDays = parsed.value
  }
  // Council Notice of Management Change form settings (#434): trim, cap,
  // blank -> null, omitted untouched. Same admin / own-manager access as the
  // rest of the ALCOHOL / LICENSING block.
  const alcoholSettings = parseAlcoholVenueSettings(body)
  if (!alcoholSettings.ok) {
    return NextResponse.json({ error: alcoholSettings.error }, { status: 422 })
  }
  Object.assign(data, alcoholSettings.data)
  // Integration settings — editable by an admin or the venue's own manager.
  if (loadedRosterUrl !== undefined) data.loadedRosterUrl = loadedRosterUrl?.trim() || null
  if (googleCalendarUrl !== undefined) data.googleCalendarUrl = googleCalendarUrl?.trim() || null
  if (icalFeedUrl !== undefined) data.icalFeedUrl = icalFeedUrl?.trim() || null
  // Calendar import switch (#254) — off stops new imports/feed creation only;
  // existing events and feeds are left for the admin to remove.
  if (calendarImportEnabled !== undefined) data.calendarImportEnabled = calendarImportEnabled === true

  // ── Sharing links ───────────────────────────────────────────────────
  // The SOURCE venue opts in: the linked source must be live and share that
  // integration scope (#322/#423). The actor must be able to access the source
  // too, so a manager cannot link a venue they cannot see.
  if (sharingEnabled !== undefined) data.sharingEnabled = sharingEnabled === true
  const shareAudits: Array<{
    sourceVenueId: string
    scope: 'WOO' | 'IVVY' | 'SWIFTPOS' | 'LOCATION' | 'FTP'
    action: 'GRANT' | 'REVOKE'
  }> = []

  if (sharedWooVenueId !== undefined) {
    if (sharedWooVenueId && sharedWooVenueId !== params.id) {
      if (!getAccessibleVenueIds(session).includes(sharedWooVenueId)) {
        return NextResponse.json({ error: 'SOURCE VENUE NOT AVAILABLE TO THIS SESSION' }, { status: 403 })
      }
      const source = await canShareFromVenue(sharedWooVenueId, 'WOO')
      if (!source.ok) return NextResponse.json({ error: source.error }, { status: source.status })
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
      if (!source.ok) return NextResponse.json({ error: source.error }, { status: source.status })
      data.sharedIvvyVenueId = sharedIvvyVenueId
    } else {
      data.sharedIvvyVenueId = null
    }
  }
  if (sharedSwiftPosVenueId !== undefined) {
    if (sharedSwiftPosVenueId && sharedSwiftPosVenueId !== params.id) {
      if (!getAccessibleVenueIds(session).includes(sharedSwiftPosVenueId)) {
        return NextResponse.json({ error: 'SOURCE VENUE NOT AVAILABLE TO THIS SESSION' }, { status: 403 })
      }
      const source = await canShareFromVenue(sharedSwiftPosVenueId, 'SWIFTPOS')
      if (!source.ok) return NextResponse.json({ error: source.error }, { status: source.status })
      data.sharedSwiftPosVenueId = sharedSwiftPosVenueId
    } else if (sharedSwiftPosVenueId === params.id) {
      // A venue can never be its own SwiftPOS source.
      data.sharedSwiftPosVenueId = null
    } else {
      data.sharedSwiftPosVenueId = null
    }
  }
  if (sharedLocationVenueId !== undefined) {
    if (sharedLocationVenueId && sharedLocationVenueId !== params.id) {
      if (!getAccessibleVenueIds(session).includes(sharedLocationVenueId)) {
        return NextResponse.json({ error: 'SOURCE VENUE NOT AVAILABLE TO THIS SESSION' }, { status: 403 })
      }
      const source = await canShareFromVenue(sharedLocationVenueId, 'LOCATION')
      if (!source.ok) return NextResponse.json({ error: source.error }, { status: source.status })
      data.sharedLocationVenueId = sharedLocationVenueId
    } else {
      data.sharedLocationVenueId = null
    }
  }
  if (sharedFtpVenueId !== undefined) {
    if (sharedFtpVenueId && sharedFtpVenueId !== params.id) {
      if (!getAccessibleVenueIds(session).includes(sharedFtpVenueId)) {
        return NextResponse.json({ error: 'SOURCE VENUE NOT AVAILABLE TO THIS SESSION' }, { status: 403 })
      }
      const source = await canShareFromVenue(sharedFtpVenueId, 'FTP')
      if (!source.ok) return NextResponse.json({ error: source.error }, { status: source.status })
      // Single hop only: a venue that itself receives FTP cannot pass it on.
      if (source.venue.sharedFtpVenueId) {
        return NextResponse.json(
          {
            error: `FREE THE PARKING SHARING IS SINGLE-HOP — ${source.venue.name} ALSO USES ANOTHER VENUE'S FREE THE PARKING`,
          },
          { status: 409 },
        )
      }
      data.sharedFtpVenueId = sharedFtpVenueId
    } else {
      // Blank/self-link clears the pointer.
      data.sharedFtpVenueId = null
    }
  }

  // Effective links after this request (for shared-setting redirects).
  const effectiveSharedSwiftPosId: string | null =
    data.sharedSwiftPosVenueId !== undefined
      ? ((data.sharedSwiftPosVenueId as string | null) ?? null)
      : (current?.sharedSwiftPosVenueId ?? null)
  const effectiveSharedLocationId: string | null =
    data.sharedLocationVenueId !== undefined
      ? ((data.sharedLocationVenueId as string | null) ?? null)
      : (current?.sharedLocationVenueId ?? null)

  // Audit only a REAL link change: re-saving the same source is not a new grant.
  if (data.sharedWooVenueId !== undefined) {
    const previous = current?.sharedWooVenueId ?? null
    const next = (data.sharedWooVenueId as string | null) ?? null
    if (previous !== next) {
      if (previous) shareAudits.push({ sourceVenueId: previous, scope: 'WOO', action: 'REVOKE' })
      if (next) shareAudits.push({ sourceVenueId: next, scope: 'WOO', action: 'GRANT' })
    }
  }
  if (data.sharedIvvyVenueId !== undefined) {
    const previous = current?.sharedIvvyVenueId ?? null
    const next = (data.sharedIvvyVenueId as string | null) ?? null
    if (previous !== next) {
      if (previous) shareAudits.push({ sourceVenueId: previous, scope: 'IVVY', action: 'REVOKE' })
      if (next) shareAudits.push({ sourceVenueId: next, scope: 'IVVY', action: 'GRANT' })
    }
  }
  if (data.sharedSwiftPosVenueId !== undefined) {
    const previous = current?.sharedSwiftPosVenueId ?? null
    const next = (data.sharedSwiftPosVenueId as string | null) ?? null
    if (previous !== next) {
      if (previous) shareAudits.push({ sourceVenueId: previous, scope: 'SWIFTPOS', action: 'REVOKE' })
      if (next) shareAudits.push({ sourceVenueId: next, scope: 'SWIFTPOS', action: 'GRANT' })
      // The effective connection changed — the receiver's cached check belongs
      // to the old source.
      data.swiftPosLastCheckAt = null
      data.swiftPosLastCheckOk = null
      data.swiftPosLastCheck = Prisma.DbNull
    }
  }
  if (data.sharedFtpVenueId !== undefined) {
    const previous = current?.sharedFtpVenueId ?? null
    const next = (data.sharedFtpVenueId as string | null) ?? null
    if (previous !== next) {
      if (previous) shareAudits.push({ sourceVenueId: previous, scope: 'FTP', action: 'REVOKE' })
      if (next) shareAudits.push({ sourceVenueId: next, scope: 'FTP', action: 'GRANT' })
      // FTP reads are live (no cache); clearing/detaching never touches the
      // receiver's own legacy rows.
    }
  }
  const locationLinkChanged =
    data.sharedLocationVenueId !== undefined &&
    (current?.sharedLocationVenueId ?? null) !== ((data.sharedLocationVenueId as string | null) ?? null)
  if (locationLinkChanged) {
    const previous = current?.sharedLocationVenueId ?? null
    const next = (data.sharedLocationVenueId as string | null) ?? null
    if (previous) shareAudits.push({ sourceVenueId: previous, scope: 'LOCATION', action: 'REVOKE' })
    if (next) shareAudits.push({ sourceVenueId: next, scope: 'LOCATION', action: 'GRANT' })
    // Effective coordinates changed — drop the receiver's cached forecast.
    data.weatherLastFetchedAt = null
    await prisma.weatherCache.updateMany({
      where: { venueId: params.id, deletedAt: null },
      data: { deletedAt: new Date() },
    })
  }

  // ── SwiftPOS connection + shared settings (#423) ────────────────────
  // Validated the same as before. On a venue with a live shared SwiftPOS
  // source, every shared field is written to the SINGLE source record so all
  // venues in the share group see the change immediately (decision: settings
  // synchronise across shared venues, edited from either side). Local-only
  // fields (menu links, staff links, runs, health snapshot, caches) stay here.
  const swiftPosData: SwiftPosSourceWrite = {}
  let swiftPosInvalidateCheck = false

  if (swiftPosBaseUrl !== undefined) {
    const raw = typeof swiftPosBaseUrl === 'string' ? swiftPosBaseUrl.trim() : ''
    let nextUrl: string | null = null
    if (raw) {
      const parsed = normaliseSwiftPosBaseUrl(raw)
      if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 422 })
      nextUrl = parsed.url
    }
    const previousOwn = current?.swiftPosBaseUrl?.trim() || null
    const previousShared =
      current?.sharedSwiftPosVenueId && effectiveSharedSwiftPosId === current.sharedSwiftPosVenueId
        ? current.sharedSwiftPosVenue?.swiftPosBaseUrl?.trim() || null
        : null
    const previous = effectiveSharedSwiftPosId ? previousShared : previousOwn
    if (nextUrl !== previous) swiftPosInvalidateCheck = true
    swiftPosData.swiftPosBaseUrl = nextUrl
  }
  let swiftPosAuthChanged = false
  if (swiftPosAuthMode !== undefined) {
    const mode = normaliseSwiftPosAuthMode(swiftPosAuthMode)
    if (!mode) return NextResponse.json({ error: 'AUTH MODE MUST BE NONE OR TOKEN' }, { status: 422 })
    swiftPosData.swiftPosAuthMode = mode
    swiftPosAuthChanged = true
  }
  if (clearSwiftPosAuthToken === true) {
    swiftPosData.swiftPosAuthToken = null
    swiftPosData.swiftPosTokenUpdatedAt = null
    if (swiftPosAuthMode === undefined) swiftPosData.swiftPosAuthMode = 'NONE'
    swiftPosAuthChanged = true
  }
  if (swiftPosAuthToken !== undefined) {
    const parsed = normaliseSwiftPosToken(swiftPosAuthToken)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 422 })
    if (parsed.token !== null) {
      swiftPosData.swiftPosAuthToken = encryptSecret(parsed.token)
      swiftPosData.swiftPosTokenUpdatedAt = new Date()
      swiftPosAuthChanged = true
    }
  }
  if (swiftPosAuthChanged) swiftPosInvalidateCheck = true
  if (swiftPosDocketRefreshSeconds !== undefined) {
    const parsed = parseDocketRefreshSeconds(swiftPosDocketRefreshSeconds)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    swiftPosData.swiftPosDocketRefreshSeconds = parsed.seconds
  }
  if (swiftPosSalesRefreshMinutes !== undefined) {
    const parsed = parseSwiftPosRefreshMinutes(swiftPosSalesRefreshMinutes)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 422 })
    swiftPosData.swiftPosSalesRefreshMinutes = parsed.minutes
  }
  if (swiftPosTradingDayStart !== undefined) {
    const parsed = normaliseSwiftPosTradingDayStart(swiftPosTradingDayStart)
    if (parsed === null) {
      return NextResponse.json(
        { error: 'TRADING DAY START MUST BE HH:MM (00:00–23:59)' },
        { status: 422 },
      )
    }
    swiftPosData.swiftPosTradingDayStart = parsed
  }
  if (swiftPosSalesPullTime !== undefined) {
    const parsed = normaliseSwiftPosSalesPullTime(swiftPosSalesPullTime)
    if (parsed === null) {
      return NextResponse.json(
        { error: 'SALES PULL TIME MUST BE HH:MM (00:00–23:59)' },
        { status: 422 },
      )
    }
    swiftPosData.swiftPosSalesPullTime = parsed
  }
  // Venue configured SwiftPOS locations (#443) — CONSUMER-scoped (stays local
  // to this venue even when the SwiftPOS connection is shared). Validated
  // strictly: a bad id is a 422, never silently dropped.
  if (swiftPosLocationIds !== undefined) {
    const parsed = parseVenueLocationIdsInput(swiftPosLocationIds)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 422 })
    // Shared SwiftPOS family (#483): one location = one owning venue. Reject
    // a selection claiming a location another live family venue already claims
    // (409 naming the venue); single-venue saves are unchanged.
    const conflict = await findSwiftPosLocationSaveConflict(params.id, parsed.ids)
    if (conflict.inSharedFamily && conflict.conflicts.length > 0) {
      return NextResponse.json(
        {
          error: formatSwiftPosLocationConflictError(conflict.conflicts),
          conflicts: conflict.conflicts,
        },
        { status: 409 },
      )
    }
    data.swiftPosLocationIds = parsed.ids
  }
  // SwiftPOS master-group → venue location attribution map (#482) — CONSUMER-
  // scoped like swiftPosLocationIds (never written to a shared SwiftPOS
  // source). Validated strictly: a bad shape, blank key or group mapped to more
  // than one location is a 422, never silently dropped. Null / {} clears.
  if (swiftPosMasterGroupLocationMap !== undefined) {
    const parsed = parseMasterGroupLocationMapInput(swiftPosMasterGroupLocationMap)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 422 })
    data.swiftPosMasterGroupLocationMap =
      Object.keys(parsed.map).length === 0
        ? Prisma.DbNull
        : (parsed.map as unknown as Prisma.InputJsonValue)
  }
  // PENDING SALES excluded table numbers (#558) — CONSUMER-scoped like
  // swiftPosLocationIds / the master-group map (never written to a shared
  // SwiftPOS source). Strict 422 on anything that is not a whole positive
  // table number; values are deduped/sorted on save.
  if (swiftPosExcludedTableNumbers !== undefined) {
    const parsed = parseVenueExcludedTableNumbersInput(swiftPosExcludedTableNumbers)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 422 })
    data.swiftPosExcludedTableNumbers = parsed.tableNumbers
  }
  // Per-venue SwiftPOS gift-card mapping (#568 Phase 2) — CONSUMER-scoped like
  // the location config above (never written to a shared SwiftPOS source).
  // Strict validation: an unknown funding source / malformed entry is a 422,
  // never silently dropped or invented. Null / an empty mapping clears to NULL.
  if (swiftPosGiftCardConfig !== undefined) {
    const parsed = parseSwiftPosGiftCardConfigInput(swiftPosGiftCardConfig)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 422 })
    data.swiftPosGiftCardConfig = isSwiftPosGiftCardConfigEmpty(parsed.config)
      ? Prisma.DbNull
      : (parsed.config as unknown as Prisma.InputJsonValue)
  }
  if (swiftPosInvalidateCheck) {
    swiftPosData.swiftPosLastCheckAt = null
    swiftPosData.swiftPosLastCheckOk = null
    swiftPosData.swiftPosLastCheck = Prisma.DbNull
  }

  const hasSwiftPosWrites = Object.keys(swiftPosData).length > 0
  let swiftPosSourceId: string | null = null
  let swiftPosSourceWrite: SwiftPosSourceWrite | null = null
  if (hasSwiftPosWrites && effectiveSharedSwiftPosId) {
    const resolved = await resolveSwiftPosVenue(params.id, {
      venue: {
        ...(current ?? {}),
        id: params.id,
        sharedSwiftPosVenueId: effectiveSharedSwiftPosId,
        sharedSwiftPosVenue:
          effectiveSharedSwiftPosId === current?.sharedSwiftPosVenueId
            ? current?.sharedSwiftPosVenue
            : undefined,
      } as unknown as SwiftPosConsumerVenueRow,
    })
    if (!resolved.ok) {
      return NextResponse.json({ error: resolved.error }, { status: resolved.status })
    }
    swiftPosSourceId = resolved.context.sourceVenueId
    swiftPosSourceWrite = swiftPosData
  } else {
    Object.assign(data, swiftPosData)
  }

  if (externalRefreshMinutes !== undefined) data.externalRefreshMinutes = Number(externalRefreshMinutes) || 0

  // ── Weather location + shared location (#423) ───────────────────────
  // Shares latitude / longitude / locationLabel only; weatherEnabled,
  // weather rules, timezone and alerts stay local. On a receiver with a live
  // shared LOCATION source, shared-field edits write to the single source
  // record (settings synchronise across the share group); local WEATHER ENABLED
  // still saves on the receiver. A broken share fails closed.
  const locationFieldsPresent =
    latitude !== undefined || longitude !== undefined || locationLabel !== undefined
  const weatherFieldsPresent =
    locationFieldsPresent || weatherEnabled !== undefined || (isAdmin && timezone !== undefined)
  let locationSourceId: string | null = null
  let locationSourceWrite: LocationSourceWrite | null = null

  if (weatherFieldsPresent) {
    if (effectiveSharedLocationId) {
      const resolved = await resolveVenueLocationSource(params.id, {
        venue: {
          ...(current ?? {}),
          id: params.id,
          sharedLocationVenueId: effectiveSharedLocationId,
          sharedLocationVenue:
            effectiveSharedLocationId === current?.sharedLocationVenueId
              ? current?.sharedLocationVenue
              : undefined,
        } as unknown as LocationSourceVenueRow,
      })
      if (!resolved.ok) {
        return NextResponse.json({ error: resolved.error }, { status: resolved.status })
      }
      const ctx = resolved.context
      const prevLat = ctx.shared ? ctx.latitude : (current?.latitude ?? null)
      const prevLon = ctx.shared ? ctx.longitude : (current?.longitude ?? null)
      const nextLat = latitude !== undefined ? optionalLatitude(latitude) : prevLat
      const nextLon = longitude !== undefined ? optionalLongitude(longitude) : prevLon
      if (nextLat === 'INVALID' || nextLon === 'INVALID') {
        return NextResponse.json({ error: 'Coordinates must be valid latitude/longitude numbers' }, { status: 422 })
      }
      if (weatherEnabled === true && (nextLat === null || nextLon === null)) {
        return NextResponse.json({ error: 'Set coordinates before enabling weather' }, { status: 422 })
      }
      if (weatherEnabled !== undefined) data.weatherEnabled = weatherEnabled === true
      if (locationFieldsPresent) {
        locationSourceId = ctx.sourceVenueId
        const write: LocationSourceWrite = {}
        if (latitude !== undefined) write.latitude = nextLat
        if (longitude !== undefined) write.longitude = nextLon
        if (locationLabel !== undefined) {
          write.locationLabel =
            typeof locationLabel === 'string' && locationLabel.trim()
              ? locationLabel.toUpperCase().trim()
              : null
        }
        const coordsChanged =
          (latitude !== undefined && nextLat !== prevLat) ||
          (longitude !== undefined && nextLon !== prevLon)
        if (coordsChanged) write.weatherLastFetchedAt = null
        locationSourceWrite = write
        if (coordsChanged) {
          const receivers = await prisma.venue.findMany({
            where: { deletedAt: null, sharedLocationVenueId: ctx.sourceVenueId },
            select: { id: true },
          })
          const affectedIds = [
            ...new Set([ctx.sourceVenueId, ...receivers.map((row) => row.id)]),
          ]
          await prisma.weatherCache.updateMany({
            where: { venueId: { in: affectedIds }, deletedAt: null },
            data: { deletedAt: new Date() },
          })
          await prisma.venue.updateMany({
            where: { id: { in: affectedIds } },
            data: { weatherLastFetchedAt: null },
          })
        }
      }
    } else {
      const prevLat = current?.latitude ?? null
      const prevLon = current?.longitude ?? null
      const nextLat = latitude !== undefined ? optionalLatitude(latitude) : prevLat
      const nextLon = longitude !== undefined ? optionalLongitude(longitude) : prevLon
      if (nextLat === 'INVALID' || nextLon === 'INVALID') {
        return NextResponse.json({ error: 'Coordinates must be valid latitude/longitude numbers' }, { status: 422 })
      }
      if (weatherEnabled === true && (nextLat === null || nextLon === null)) {
        return NextResponse.json({ error: 'Set coordinates before enabling weather' }, { status: 422 })
      }
      if (latitude !== undefined) data.latitude = nextLat
      if (longitude !== undefined) data.longitude = nextLon
      if (locationLabel !== undefined) {
        data.locationLabel =
          typeof locationLabel === 'string' && locationLabel.trim()
            ? locationLabel.toUpperCase().trim()
            : null
      }
      if (weatherEnabled !== undefined) data.weatherEnabled = weatherEnabled === true
      const coordsChanged =
        (latitude !== undefined && nextLat !== prevLat) ||
        (longitude !== undefined && nextLon !== prevLon)
      const timezoneChanged =
        isAdmin && timezone !== undefined && String(timezone) !== (current?.timezone ?? '')
      if (coordsChanged || timezoneChanged) {
        data.weatherLastFetchedAt = null
        await prisma.weatherCache.updateMany({
          where: { venueId: params.id, deletedAt: null },
          data: { deletedAt: new Date() },
        })
        const receivers = coordsChanged
          ? await prisma.venue.findMany({
              where: { deletedAt: null, sharedLocationVenueId: params.id },
              select: { id: true },
            })
          : []
        const receiverIds = receivers.map((row) => row.id).filter((id) => id !== params.id)
        if (receiverIds.length > 0) {
          await prisma.venue.updateMany({
            where: { id: { in: receiverIds } },
            data: { weatherLastFetchedAt: null },
          })
          await prisma.weatherCache.updateMany({
            where: { venueId: { in: receiverIds }, deletedAt: null },
            data: { deletedAt: new Date() },
          })
        }
      }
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
        { status: 400 },
      )
    }
    data.workerSessionTimeoutMinutes = parsed.minutes
  }

  // Core venue fields — admin only.
  if (isAdmin) {
    if (name !== undefined) data.name = String(name).toUpperCase().trim()
    if (address !== undefined) data.address = address?.trim() ?? null
    if (timezone !== undefined) data.timezone = timezone
    if (isActive !== undefined) data.isActive = isActive
  }

  // Shared-source writes land on the SINGLE source record; the receiving venue
  // keeps its own local fields and caches invalidate immediately.
  let updatedSwiftPosSource: Record<string, unknown> | null = null
  if (swiftPosSourceId && swiftPosSourceWrite) {
    updatedSwiftPosSource = (await prisma.venue.update({
      where: { id: swiftPosSourceId },
      data: swiftPosSourceWrite,
    })) as unknown as Record<string, unknown>
    if (swiftPosInvalidateCheck) {
      // Every venue consuming this source sees a fresh check state.
      await prisma.venue.updateMany({
        where: { deletedAt: null, sharedSwiftPosVenueId: swiftPosSourceId },
        data: {
          swiftPosLastCheckAt: null,
          swiftPosLastCheckOk: null,
          swiftPosLastCheck: Prisma.DbNull,
        },
      })
    }
  }
  let updatedLocationSource: Record<string, unknown> | null = null
  if (locationSourceId && locationSourceWrite) {
    updatedLocationSource = (await prisma.venue.update({
      where: { id: locationSourceId },
      data: locationSourceWrite,
    })) as unknown as Record<string, unknown>
  }

  const venue = await prisma.venue.update({ where: { id: params.id }, data })

  if (
    sharingEnabled !== undefined &&
    (current?.sharingEnabled ?? false) !== (sharingEnabled === true)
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

  // Never serialise the write-only token — only its derived configured/hint
  // state (and a shared receiver gets the effective source settings without
  // the source token hint).
  const responseVenue = {
    ...venue,
    ...(effectiveSharedSwiftPosId
      ? {
          sharedSwiftPosVenueId: effectiveSharedSwiftPosId,
          sharedSwiftPosVenue:
            updatedSwiftPosSource &&
            (updatedSwiftPosSource as { id?: string }).id === effectiveSharedSwiftPosId
              ? updatedSwiftPosSource
              : effectiveSharedSwiftPosId === current?.sharedSwiftPosVenueId
                ? current?.sharedSwiftPosVenue
                : undefined,
        }
      : {}),
    ...(effectiveSharedLocationId
      ? {
          sharedLocationVenueId: effectiveSharedLocationId,
          sharedLocationVenue:
            updatedLocationSource &&
            (updatedLocationSource as { id?: string }).id === effectiveSharedLocationId
              ? updatedLocationSource
              : effectiveSharedLocationId === current?.sharedLocationVenueId
                ? current?.sharedLocationVenue
                : undefined,
        }
      : {}),
  }
  return NextResponse.json(await serializeVenueForAdmin(responseVenue))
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
  const denied = await guardGlobalAccess(session, 'settings.system.manage')
  if (denied) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  await prisma.venue.update({
    where: { id: params.id },
    data: { deletedAt: new Date(), isActive: false },
  })

  return NextResponse.json({ success: true })
}
