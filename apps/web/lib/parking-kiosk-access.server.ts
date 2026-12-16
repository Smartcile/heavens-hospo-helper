// Server-only kiosk access resolver shared by the public 4-hour routes. Mirrors
// the 90-minute register route: a signed kiosk cookie wins, otherwise an open
// kiosk is identified by the venueId in the request body.
//
// #424: the cookie/body venueId is the CONSUMER venue. The effective FTP
// settings are resolved through `resolveFtpContext` so a shared receiver reads
// the source venue's kiosk configuration; any resolver failure fails closed as
// KIOSK LOCKED (never a silent fallback to the consumer's own rows).

import { prisma, type FtpSettings } from '@hospo-ops/db'
import { resolveFtpContext } from './ftp-source.server'
import { getKioskSession } from './parking-kiosk.server'

export type KioskAccessResult =
  | {
      ok: true
      settings: FtpSettings
      /** Consumer venue id (kept for callers/tokens/cookies). */
      venueId: string
      consumerVenueId: string
      effectiveVenueId: string
      timezone: string
    }
  | { ok: false; status: number; error: string }

export async function resolveKioskAccess(
  body: Record<string, unknown>,
): Promise<KioskAccessResult> {
  const session = await getKioskSession()
  const venueId =
    session?.venueId ?? (typeof body.venueId === 'string' ? body.venueId : '')
  if (!venueId) return { ok: false, status: 401, error: 'KIOSK LOCKED' }

  const resolved = await resolveFtpContext(venueId)
  if (!resolved.ok) return { ok: false, status: 401, error: 'KIOSK LOCKED' }
  const context = resolved.context

  const settings = await prisma.ftpSettings.findUnique({
    where: { venueId: context.effectiveVenueId },
  })
  if (!settings || settings.deletedAt || !settings.kioskEnabled) {
    return { ok: false, status: 401, error: 'KIOSK LOCKED' }
  }
  if (settings.kioskRequireCode === true) {
    if (!session || settings.kioskCodeHash !== session.codeHash) {
      return { ok: false, status: 401, error: 'KIOSK LOCKED' }
    }
  }
  return {
    ok: true,
    settings,
    venueId: context.consumerVenueId,
    consumerVenueId: context.consumerVenueId,
    effectiveVenueId: context.effectiveVenueId,
    timezone: context.timezone,
  }
}
