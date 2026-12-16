// Shared public kiosk bootstrap. The existing /park page and the public
// bootstrap route both use this so the two cannot drift.
//
// #424: the session/requested venue is the CONSUMER venue. All configuration
// reads resolve through `resolveFtpContext` at the effective (source) venue;
// the returned `config.venueId` stays the consumer id so the client keeps
// posting the receiver id and revocation fails closed per receiver.

import { prisma } from '@hospo-ops/db'
import type { KioskParkingConfig } from '@/components/parking/KioskParkingClient'
import { venueNow } from './availability'
import { FTP_OWNING_VENUE_WHERE, resolveFtpContext, type FtpContext } from './ftp-source.server'
import { ftpHealthForVenue } from './ftp-health-state.server'
import { ftpSettingsView } from './ftp-settings'
import { slotStatesForTypes } from './parking-capacity.server'
import { getKioskSession } from './parking-kiosk.server'
import { parkingTypeAvailableOn, parkingTypeWindowState } from './parking-window'

export type KioskBootstrapResult =
  | { locked: true; message?: string }
  | { locked: false; config: KioskParkingConfig }

export async function loadKioskBootstrap(
  requestedVenue?: string | null,
): Promise<KioskBootstrapResult> {
  const session = await getKioskSession()

  let context: FtpContext
  let settings: Awaited<ReturnType<typeof prisma.ftpSettings.findUnique>> = null

  const resolveConsumer = async (venueId: string) => {
    const resolved = await resolveFtpContext(venueId)
    if (!resolved.ok) return null
    return resolved.context
  }

  if (session) {
    const resolvedContext = await resolveConsumer(session.venueId)
    if (!resolvedContext) return { locked: true, message: 'KIOSK LOCKED' }
    context = resolvedContext
    settings = await prisma.ftpSettings.findUnique({
      where: { venueId: context.effectiveVenueId },
    })
    if (!settings) return { locked: true }
  } else if (requestedVenue) {
    // No session: a venue may come from the COPY URL. Fail closed when the
    // consumer link is broken; never fall through to another venue's kiosk.
    const resolvedContext = await resolveConsumer(requestedVenue)
    if (!resolvedContext) return { locked: true, message: 'KIOSK LOCKED' }
    context = resolvedContext
    settings = await prisma.ftpSettings.findUnique({
      where: { venueId: context.effectiveVenueId },
    })
    if (!settings) return { locked: true }
    // Only an open kiosk (no code) resolves without a session.
    if (settings.kioskRequireCode === true) {
      return { locked: true }
    }
  } else {
    // No session and no venue param: the most recently updated open kiosk of a
    // live OWNING venue. A shared receiver is excluded so stale/legacy receiver
    // rows can never resolve here.
    const fallback = await prisma.ftpSettings.findFirst({
      where: {
        kioskEnabled: true,
        kioskRequireCode: false,
        deletedAt: null,
        venue: FTP_OWNING_VENUE_WHERE,
      },
      orderBy: { updatedAt: 'desc' },
    })
    if (!fallback) return { locked: true }
    const resolvedContext = await resolveConsumer(fallback.venueId)
    if (!resolvedContext) return { locked: true, message: 'KIOSK LOCKED' }
    context = resolvedContext
    settings = fallback
  }

  if (settings.deletedAt || !settings.kioskEnabled) {
    return { locked: true, message: 'THE KIOSK IS NOT ENABLED FOR THIS VENUE' }
  }

  const open = settings.kioskRequireCode !== true
  const codeOk = Boolean(session && settings.kioskCodeHash === session.codeHash)
  if (!open && !codeOk) {
    return {
      locked: true,
      message: session ? 'KIOSK CODE HAS CHANGED — ENTER THE NEW CODE' : undefined,
    }
  }

  const effectiveVenueId = context.effectiveVenueId
  const [config, venue, types, health] = await Promise.all([
    prisma.parkingConfig.findUnique({ where: { venueId: effectiveVenueId } }),
    prisma.venue.findUnique({
      where: { id: effectiveVenueId },
      select: { name: true, timezone: true },
    }),
    prisma.ftpParkingType.findMany({
      where: {
        venueId: effectiveVenueId,
        isActive: true,
        showOnKiosk: true,
        deletedAt: null,
        claimUrl: { not: null },
      },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        venueId: true,
        name: true,
        windowLabel: true,
        durationMinutes: true,
        credentialMode: true,
        kioskPinHash: true,
        availableFrom: true,
        availableUntil: true,
        slotLimit: true,
      },
    }),
    // Public view: never expose raw DB/vendor error text on the kiosk.
    ftpHealthForVenue(effectiveVenueId, undefined, { publicView: true }),
  ])

  const timezone = context.timezone || venue?.timezone || 'Pacific/Auckland'
  const now = new Date()
  const dayKey = venueNow(timezone).key
  // A pinned event type only appears while its date window is open, and a PIN
  // type with no PIN set stays hidden (it could never be used).
  const visibleTypes = types.filter(
    (type) =>
      parkingTypeAvailableOn(type, dayKey) &&
      (type.credentialMode !== 'PIN' || Boolean(type.kioskPinHash)),
  )
  const usageByType = await slotStatesForTypes(visibleTypes, now)

  const guestEnabled = Boolean(
    config?.enabled === true && !config?.deletedAt && config?.carparkId,
  )
  if (!guestEnabled && visibleTypes.length === 0) {
    return { locked: true, message: 'PARKING IS NOT ENABLED FOR THIS VENUE' }
  }

  const healthById = new Map(health.map((state) => [state.typeId, state]))
  const view = ftpSettingsView(settings)

  return {
    locked: false,
    config: {
      // Keep the consumer identity so POSTs stay scoped to the receiver.
      venueId: context.consumerVenueId,
      requireCode: !open,
      venueName: context.consumerVenueName || venue?.name || '',
      guestEnabled,
      carparkName: config?.carparkName ?? 'CARPARK',
      durationMinutes: config?.durationMinutes ?? 90,
      timezone,
      resetSeconds: view.kioskAutoResetSeconds,
      fourHourTypes: visibleTypes.map((type) => {
        const state = healthById.get(type.id)
        const usage = usageByType.get(type.id)
        return {
          id: type.id,
          name: type.name,
          windowLabel: type.windowLabel,
          durationMinutes: type.durationMinutes,
          credentialMode: type.credentialMode === 'PIN' ? 'PIN' : 'MEMBER',
          openToday: parkingTypeWindowState(type, dayKey) === 'OPEN',
          usage: {
            used: usage?.used ?? 0,
            limit: usage?.limit ?? null,
            remaining: usage?.remaining ?? null,
            full: usage?.full ?? false,
            nextFreeAt: usage?.nextFreeAt?.toISOString() ?? null,
          },
          health: state
            ? { ok: state.ok, stale: state.stale, message: state.message }
            : null,
        }
      }),
    },
  }
}
