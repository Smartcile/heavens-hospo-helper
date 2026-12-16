// Server-only half of the event guest-entry link. A guest unlocks one link
// with a shared PIN, then submits plate after plate to that link's vPermit
// claim URL. The rolling limit is computed from confirmed claims.

import { prisma, type FtpParkingType } from '@hospo-ops/db'
import bcrypt from 'bcryptjs'
import { SignJWT, jwtVerify } from 'jose'
import { venueNow } from './availability'
import { submitFtpClaim } from './ftp-claims.server'
import {
  FTP_OWNING_VENUE_WHERE,
  resolveFtpContext,
  type FtpContext,
} from './ftp-source.server'
import {
  DEFAULT_GUEST_ENTRY_LABEL,
  GUEST_CLAIM_CREDENTIAL_KIND,
  GUEST_TOKEN_TTL_MINUTES,
  effectiveGuestLimit,
  guestEntryLabel,
  guestSlotState,
  type GuestSlotClaim,
} from './ftp-guest-entry'
import { guestEntryUrlFor } from './ftp-settings'
import {
  loadCapacityClaimsForTypes,
  recordSlotLimitRefusal,
  type CapacityClaim,
} from './parking-capacity.server'
import { parkingTypeAvailableOn } from './parking-window'

const secret = new TextEncoder().encode(
  process.env.NEXTAUTH_SECRET ?? 'fallback-dev-secret-change-in-prod',
)

const PUBLIC_APP_URL =
  process.env.PARKING_PUBLIC_URL ??
  process.env.APP_URL ??
  process.env.NEXTAUTH_URL ??
  ''

export interface GuestEntryLinkView {
  id: string
  name: string
  label: string
  windowLabel: string | null
  durationMinutes: number
  limitEnabled: boolean
  limit: number | null
  used: number
  remaining: number | null
  full: boolean
  nextFreeAt: string | null
  pinSet: boolean
  entryUrl: string
}

export interface GuestEntryBootstrap {
  enabled: boolean
  venueId: string | null
  venueName: string
  label: string
  timezone: string
  links: GuestEntryLinkView[]
  message?: string
}

export interface GuestEntryToken {
  venueId: string
  typeId: string
}

export type ResolvedGuestType =
  | { ok: true; type: FtpParkingType; context: FtpContext }
  | { ok: false; status: number; error: string }

function appUrl(): string {
  return PUBLIC_APP_URL
}

export async function resolveGuestEntryType(
  venueId: string,
  typeId: string,
): Promise<ResolvedGuestType> {
  // The venueId is the CONSUMER venue (kept in the URL/token). Resolve the
  // effective FTP source and load the type under it (#424); fail closed when
  // the share is broken.
  const resolved = await resolveFtpContext(venueId)
  if (!resolved.ok) {
    return { ok: false, status: 403, error: resolved.error }
  }
  const { context } = resolved
  const type = await prisma.ftpParkingType.findFirst({
    where: {
      id: typeId,
      venueId: context.effectiveVenueId,
      guestEntryEnabled: true,
      isActive: true,
      deletedAt: null,
      claimUrl: { not: null },
    },
  })
  if (!type) {
    return { ok: false, status: 404, error: 'THIS CUSTOMER ENTRY LINK IS NOT AVAILABLE' }
  }
  if (!type.guestEntryPinHash) {
    return { ok: false, status: 409, error: 'THE PIN HAS NOT BEEN SET FOR THIS LINK' }
  }
  // A one-off type dies with its window, so a shared link cannot outlive the
  // event day it was created for. The effective (source) timezone governs.
  if (!parkingTypeAvailableOn(type, venueNow(context.timezone).key)) {
    return { ok: false, status: 409, error: 'THIS PARKING TYPE IS NOT AVAILABLE TODAY' }
  }
  return { ok: true, type, context }
}

async function claimsForType(
  type: FtpParkingType,
  now = new Date(),
): Promise<GuestSlotClaim[]> {
  const byType = await loadCapacityClaimsForTypes([type], now)
  return byType.get(type.id) ?? []
}

export async function guestSlotStateForType(
  type: FtpParkingType,
  now = new Date(),
  claims?: CapacityClaim[],
) {
  const rows = claims ?? (await claimsForType(type, now))
  const limit = effectiveGuestLimit({
    typeSlotLimit: type.slotLimit,
    limitEnabled: type.guestPlateLimitEnabled,
    limit: type.guestPlateLimit,
  })
  return guestSlotState({
    limitEnabled: limit != null,
    limit,
    durationMinutes: type.durationMinutes,
    claims: rows,
    now,
  })
}

export function guestEntryLinkView(
  type: FtpParkingType,
  state: ReturnType<typeof guestSlotState>,
  now = new Date(),
  /** Consumer venue id (#424): links point at the receiver for fail-closed revocation. */
  venueIdOverride?: string,
): GuestEntryLinkView {
  return {
    id: type.id,
    name: type.name,
    label: (type.guestEntryLabel ?? '').trim().toUpperCase() || type.name,
    windowLabel: type.windowLabel,
    durationMinutes: type.durationMinutes,
    limitEnabled: state.limit != null,
    limit: state.limit,
    used: state.used,
    remaining: state.remaining,
    full: state.full,
    nextFreeAt: state.nextFreeAt ? state.nextFreeAt.toISOString() : null,
    pinSet: Boolean(type.guestEntryPinHash),
    entryUrl: guestEntryUrlFor(appUrl(), venueIdOverride ?? type.venueId, type.id),
  }
}

export async function loadGuestEntryBootstrap(
  requestedVenue?: string | null,
  requestedType?: string | null,
): Promise<GuestEntryBootstrap> {
  const fallback: GuestEntryBootstrap = {
    enabled: false,
    venueId: null,
    venueName: '',
    label: DEFAULT_GUEST_ENTRY_LABEL,
    timezone: 'Pacific/Auckland',
    links: [],
  }

  let context: FtpContext
  let settings: Awaited<ReturnType<typeof prisma.ftpSettings.findUnique>> = null

  if (requestedVenue) {
    const resolved = await resolveFtpContext(requestedVenue)
    if (!resolved.ok) {
      return { ...fallback, message: resolved.error }
    }
    context = resolved.context
    settings = await prisma.ftpSettings.findUnique({
      where: { venueId: context.effectiveVenueId },
    })
  } else {
    // No venue given: most recently updated enabled guest-entry settings on a
    // live OWNING venue (a shared receiver's legacy rows are excluded).
    const candidate = await prisma.ftpSettings.findFirst({
      where: {
        customerEntryEnabled: true,
        deletedAt: null,
        venue: FTP_OWNING_VENUE_WHERE,
      },
      orderBy: { updatedAt: 'desc' },
    })
    if (!candidate) {
      return {
        ...fallback,
        message: 'CUSTOMER ENTRY IS NOT ENABLED FOR THIS VENUE',
      }
    }
    const resolved = await resolveFtpContext(candidate.venueId)
    if (!resolved.ok) return { ...fallback, message: resolved.error }
    context = resolved.context
    settings = candidate
  }

  if (!settings || settings.deletedAt || !settings.customerEntryEnabled) {
    return {
      ...fallback,
      message: 'CUSTOMER ENTRY IS NOT ENABLED FOR THIS VENUE',
    }
  }

  const consumerVenueId = context.consumerVenueId
  const consumerVenueName = context.consumerVenueName
  const timezone = context.timezone
  const types = await prisma.ftpParkingType.findMany({
    where: {
      venueId: context.effectiveVenueId,
      guestEntryEnabled: true,
      isActive: true,
      deletedAt: null,
      claimUrl: { not: null },
    },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  })

  const usable = types.filter(
    (type) =>
      Boolean(type.guestEntryPinHash) &&
      parkingTypeAvailableOn(type, venueNow(timezone).key),
  )
  let chosen = usable
  if (requestedType) {
    const match = usable.find((type) => type.id === requestedType)
    if (!match) {
      return {
        ...fallback,
        venueId: consumerVenueId,
        venueName: consumerVenueName,
        label: guestEntryLabel(settings.customerEntryLabel),
        timezone,
        message: 'THIS CUSTOMER ENTRY LINK IS NOT AVAILABLE',
      }
    }
    chosen = [match]
  }

  const now = new Date()
  const links = await Promise.all(
    chosen.map(async (type) => {
      const state = await guestSlotStateForType(type, now)
      return guestEntryLinkView(type, state, now, consumerVenueId)
    }),
  )

  return {
    enabled: links.length > 0,
    venueId: consumerVenueId,
    venueName: consumerVenueName,
    label: guestEntryLabel(settings.customerEntryLabel),
    timezone,
    links,
    message: links.length > 0 ? undefined : 'NO CUSTOMER ENTRY LINKS ARE SET UP',
  }
}

export async function verifyGuestEntryPin(
  type: FtpParkingType,
  pin: string,
): Promise<boolean> {
  if (!type.guestEntryPinHash) return false
  return bcrypt.compare(pin, type.guestEntryPinHash)
}

export async function createGuestEntryToken(token: GuestEntryToken): Promise<string> {
  return new SignJWT({ venueId: token.venueId, typeId: token.typeId, kind: 'GUEST' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(`${GUEST_TOKEN_TTL_MINUTES}m`)
    .sign(secret)
}

export async function verifyGuestEntryToken(
  raw: string,
): Promise<GuestEntryToken | null> {
  try {
    const { payload } = await jwtVerify(raw, secret)
    if (payload.kind !== 'GUEST') return null
    if (typeof payload.venueId !== 'string' || typeof payload.typeId !== 'string') {
      return null
    }
    return { venueId: payload.venueId, typeId: payload.typeId }
  } catch {
    return null
  }
}

export interface SubmitGuestPlateArgs {
  venueId: string
  typeId: string
  plate: string
  timezone: string
}

export type SubmitGuestPlateResult =
  | {
      ok: true
      claim: Awaited<ReturnType<typeof submitFtpClaim>>
      slots: ReturnType<typeof guestSlotState>
    }
  | {
      ok: false
      full: boolean
      error: string
      slots: ReturnType<typeof guestSlotState>
    }

export async function submitGuestEntryPlate(
  args: SubmitGuestPlateArgs,
): Promise<SubmitGuestPlateResult> {
  const resolved = await resolveGuestEntryType(args.venueId, args.typeId)
  if (!resolved.ok) {
    return {
      ok: false,
      full: false,
      error: resolved.error,
      slots: guestSlotState({
        limitEnabled: false,
        limit: null,
        durationMinutes: 240,
        claims: [],
      }),
    }
  }

  const effectiveVenueId = resolved.context.effectiveVenueId
  const timezone = resolved.context.timezone || args.timezone
  const before = await guestSlotStateForType(resolved.type)
  if (before.full) {
    // The guest sub-limit can be tighter than the type pool, so its refusal is
    // logged as a soft-limit hit too (never as a vPermit failure).
    try {
      await recordSlotLimitRefusal({
        venueId: effectiveVenueId,
        type: resolved.type,
        memberId: null,
        membershipNumber: null,
        credentialKind: GUEST_CLAIM_CREDENTIAL_KIND,
        message: 'NO PARKING SLOTS ARE AVAILABLE FOR THIS LINK',
      })
    } catch {
      // Measurement only; the refusal below is what matters.
    }
    return {
      ok: false,
      full: true,
      error: 'NO PARKING SLOTS ARE AVAILABLE FOR THIS LINK',
      slots: before,
    }
  }

  const claim = await submitFtpClaim({
    venueId: effectiveVenueId,
    typeId: args.typeId,
    memberId: null,
    credentialKind: GUEST_CLAIM_CREDENTIAL_KIND,
    plate: args.plate,
    timezone,
    // Keep the consumer venue in the manual fallback token (#424).
    consumerVenueId: args.venueId,
  })

  const after = await guestSlotStateForType(resolved.type)
  return { ok: true, claim, slots: after }
}

export function guestEntryPinHint(pin: string): string {
  return pin.trim().slice(-2)
}
