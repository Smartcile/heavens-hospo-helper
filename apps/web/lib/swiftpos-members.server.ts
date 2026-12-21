// Server half of the read-only SwiftPOS gift-card/member link (#540 Phase 1).
//
// One vendor read (`GET /api/members`) is shared for ~60 s in the #374 route
// cache, keyed by resolved venue + non-secret connection fingerprint. Local
// gift cards + their GIFT CARDS memberships are read fresh AFTER the cache and
// matched by member number. SwiftPOS is authoritative for the balances; HHH
// only reads them. The additive `Account_*` fields land with SwiftDOSnet#85 and
// `pointsBalance` (raw Member_Points) lands with SwiftDOSnet#91; all stay
// nullable so older builds keep working.
//
// Read-only: nothing is written to SwiftPOS and no local row is mutated (no
// snapshot is persisted in Phase 1). Connection / upstream failures become a
// report with per-card NOT_CONNECTED rows instead of a throw, so the admin
// panel degrades cleanly. Tokens and PII never leave this module.
//
// Prisma/network — never import from a client component.

import { prisma } from '@hospo-ops/db'
import { buildCacheKey } from '@/lib/server-ttl-cache'
import {
  SWIFTPOS_MEMBERS_CACHE_TTL_MS,
  swiftPosMembersCache,
} from '@/lib/swiftpos-route-cache.server'
import {
  SwiftPosHttpError,
  fetchMembersPayload,
  isSwiftPosAuthFailure,
  swiftPosFailureResponse,
} from '@/lib/swiftpos.server'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import {
  SWIFTPOS_AUTH_FAILED_MESSAGE,
  type SwiftPosConnection,
} from '@/lib/swiftpos-connection'
import {
  DEFAULT_SWIFTPOS_MEMBER_MAPPING,
  GIFT_CARD_GROUP_SLUG,
} from '@/lib/customer-groups'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'
import {
  GIFT_CARD_POS_LINK_CARD_LIMIT,
  buildGiftCardPosLinkReport,
  type GiftCardPosLinkCardInput,
  type GiftCardPosLinkConnectionState,
  type GiftCardPosLinkMapping,
  type GiftCardPosLinkMembership,
  type GiftCardPosLinkReport,
  type SwiftPosMember,
  type SwiftPosMembersFieldPresence,
} from '@/lib/swiftpos-members'

export interface LoadGiftCardPosLinkReportInput {
  venueId: string
  /** Manual refresh — bypass the vendor cache (still single-flight). */
  force?: boolean
  /** Injectable clock for card-status expiry tests. */
  now?: Date
}

export type LoadGiftCardPosLinkReportResult =
  | { ok: true; report: GiftCardPosLinkReport }
  | { ok: false; status: number; error: string }

export interface SwiftPosMembersRead {
  members: SwiftPosMember[]
  fields: SwiftPosMembersFieldPresence
  fetchedAt: number
  cached: boolean
}

export interface FetchSwiftPosMembersInput {
  venueId: string
  connection: SwiftPosConnection
  fingerprint: string
  force?: boolean
}

/**
 * Shared cached read of SwiftDOSnet `GET /api/members` — one 60 s
 * fingerprint-keyed cache entry. Failures are never cached; `force` bypasses a
 * hit but still stores the fresh result. The parser strips PII before rows
 * enter the cache or a response.
 */
export async function fetchSwiftPosMembers(
  input: FetchSwiftPosMembersInput,
): Promise<SwiftPosMembersRead> {
  const cacheKey = buildCacheKey({
    scope: 'swiftpos:members',
    venueId: input.venueId,
    fingerprint: input.fingerprint,
  })
  const loaded = await swiftPosMembersCache.getOrLoad(
    cacheKey,
    SWIFTPOS_MEMBERS_CACHE_TTL_MS,
    async () => {
      const parsed = await fetchMembersPayload(input.connection)
      return { ...parsed, fetchedAt: Date.now() }
    },
    { force: input.force === true },
  )
  return {
    members: loaded.value.members,
    fields: loaded.value.fields,
    fetchedAt: loaded.value.fetchedAt,
    cached: loaded.cached,
  }
}

export interface GiftCardGroupMappingRow {
  swiftPosTypeActive: number
  swiftPosStatusActive: number
  swiftPosTypeRemoved: number
  swiftPosStatusRemoved: number
}

/**
 * The GIFT CARDS group's editable SwiftPOS type/status mapping; falls back to
 * the defaults when the venue has no gift-card group yet.
 */
export function giftCardPosLinkMapping(
  group: GiftCardGroupMappingRow | null | undefined,
): GiftCardPosLinkMapping {
  return {
    typeActive: group?.swiftPosTypeActive ?? DEFAULT_SWIFTPOS_MEMBER_MAPPING.typeActive,
    statusActive: group?.swiftPosStatusActive ?? DEFAULT_SWIFTPOS_MEMBER_MAPPING.statusActive,
    typeRemoved: group?.swiftPosTypeRemoved ?? DEFAULT_SWIFTPOS_MEMBER_MAPPING.typeRemoved,
    statusRemoved: group?.swiftPosStatusRemoved ?? DEFAULT_SWIFTPOS_MEMBER_MAPPING.statusRemoved,
  }
}

/** Cap/flatten untrusted vendor error detail before it reaches the admin report. */
const MAX_REPORT_ERROR_LENGTH = 240

function reportErrorDetail(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return null
  if (cleaned.length <= MAX_REPORT_ERROR_LENGTH) return cleaned
  return `${cleaned.slice(0, MAX_REPORT_ERROR_LENGTH - 3).trimEnd()}...`
}

function failureReport(args: {
  venueId: string
  venueName: string
  state: Exclude<GiftCardPosLinkConnectionState, 'OK'>
  error: string
  authFailed?: boolean
  vendorCode?: string
  cards: readonly GiftCardPosLinkCardInput[]
  cardsTruncated: boolean
  mapping: GiftCardPosLinkMapping
  now: Date
}): GiftCardPosLinkReport {
  const built = buildGiftCardPosLinkReport({
    cards: args.cards,
    members: [],
    connected: false,
    mapping: args.mapping,
    now: args.now,
  })
  return {
    venueId: args.venueId,
    venueName: args.venueName,
    state: args.state,
    error: args.error,
    ...(args.authFailed ? { authFailed: true } : {}),
    ...(args.vendorCode ? { vendorCode: args.vendorCode } : {}),
    fetchedAt: null,
    cached: false,
    summary: built.summary,
    cards: built.cards,
    cardsTruncated: args.cardsTruncated,
  }
}

/**
 * Build the read-only gift-card ↔ SwiftPOS member link report for one venue.
 * The venue's effective SwiftPOS connection (own or live shared source) is
 * used; NOT CONNECTED, a broken share, an identity mismatch and every upstream
 * error become a report state rather than a throw. Missing venue is the only
 * `ok: false` result.
 */
export async function loadGiftCardPosLinkReport(
  input: LoadGiftCardPosLinkReportInput,
): Promise<LoadGiftCardPosLinkReportResult> {
  const now = input.now ?? new Date()
  const venue = await prisma.venue.findFirst({
    where: { id: input.venueId, deletedAt: null },
    select: SWIFTPOS_CONSUMER_SELECT,
  })
  if (!venue) return { ok: false, status: 404, error: 'Venue not found' }

  const [cards, memberships, group] = await Promise.all([
    prisma.giftCard.findMany({
      where: { venueId: input.venueId, deletedAt: null },
      select: {
        id: true,
        number: true,
        status: true,
        amount: true,
        redeemedAmount: true,
        expiresAt: true,
      },
      orderBy: { number: 'desc' },
      take: GIFT_CARD_POS_LINK_CARD_LIMIT + 1,
    }),
    prisma.customerMembership.findMany({
      where: {
        venueId: input.venueId,
        deletedAt: null,
        OR: [{ giftCardId: { not: null } }, { source: 'GIFT_CARD' }],
      },
      select: {
        giftCardId: true,
        membershipNumber: true,
        memberType: true,
        isActive: true,
        source: true,
      },
    }),
    prisma.customerGroup.findFirst({
      where: { venueId: input.venueId, slug: GIFT_CARD_GROUP_SLUG, deletedAt: null },
      select: {
        swiftPosTypeActive: true,
        swiftPosStatusActive: true,
        swiftPosTypeRemoved: true,
        swiftPosStatusRemoved: true,
      },
    }),
  ])

  const membershipByCardId = new Map<string, GiftCardPosLinkMembership>()
  const membershipByNumber = new Map<string, GiftCardPosLinkMembership>()
  for (const row of memberships) {
    const membership: GiftCardPosLinkMembership = {
      membershipNumber: row.membershipNumber,
      memberType: row.memberType ?? null,
      isActive: row.isActive,
    }
    if (row.giftCardId) membershipByCardId.set(row.giftCardId, membership)
    if (row.source === 'GIFT_CARD' || row.giftCardId) {
      membershipByNumber.set(row.membershipNumber, membership)
    }
  }

  const cardsTruncated = cards.length > GIFT_CARD_POS_LINK_CARD_LIMIT
  const checkedCards = cardsTruncated
    ? cards.slice(0, GIFT_CARD_POS_LINK_CARD_LIMIT)
    : cards
  const cardInputs: GiftCardPosLinkCardInput[] = checkedCards.map((card) => ({
    id: card.id,
    number: card.number,
    status: card.status,
    amount: card.amount,
    redeemedAmount: card.redeemedAmount,
    expiresAt: card.expiresAt,
    membership:
      membershipByCardId.get(card.id) ?? membershipByNumber.get(card.number) ?? null,
  }))

  const mapping = giftCardPosLinkMapping(group)
  const venueId = input.venueId
  const venueName = venue.name ?? venueId

  const resolved = await resolveSwiftPosVenue(venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  if (!resolved.ok) {
    // A broken shared source fails closed — never silently falls back.
    return {
      ok: true,
      report: failureReport({
        venueId,
        venueName,
        state: 'UNAVAILABLE',
        error: resolved.error,
        cards: cardInputs,
        cardsTruncated,
        mapping,
        now,
      }),
    }
  }

  const connection = resolved.context.connection
  if (!connection || !resolved.context.baseUrl) {
    return {
      ok: true,
      report: failureReport({
        venueId,
        venueName,
        state: 'NOT_CONNECTED',
        error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE',
        cards: cardInputs,
        cardsTruncated,
        mapping,
        now,
      }),
    }
  }

  const identity = await resolveSwiftPosIdentity(connection)
  if (!identity.canProceed) {
    return {
      ok: true,
      report: failureReport({
        venueId,
        venueName,
        state: identity.status === 'AUTH_REQUIRED' ? 'AUTH_FAILED' : 'IDENTITY_BLOCKED',
        error: identity.message,
        authFailed: identity.status === 'AUTH_REQUIRED',
        cards: cardInputs,
        cardsTruncated,
        mapping,
        now,
      }),
    }
  }

  let read: SwiftPosMembersRead
  try {
    read = await fetchSwiftPosMembers({
      venueId,
      connection,
      fingerprint: resolved.context.fingerprint,
      force: input.force === true,
    })
  } catch (e) {
    if (e instanceof SwiftPosHttpError && e.status === 404) {
      const buildSuffix = identity.build ? ` — BUILD ${identity.build}` : ''
      return {
        ok: true,
        report: failureReport({
          venueId,
          venueName,
          state: 'NOT_AVAILABLE',
          error: `SWIFTPOS MEMBERS ARE NOT AVAILABLE ON THIS SWIFTDOSNET BUILD${buildSuffix}`,
          cards: cardInputs,
          cardsTruncated,
          mapping,
          now,
        }),
      }
    }
    if (isSwiftPosAuthFailure(e)) {
      const authCode = e instanceof SwiftPosHttpError ? e.authCode : null
      return {
        ok: true,
        report: failureReport({
          venueId,
          venueName,
          state: 'AUTH_FAILED',
          error: SWIFTPOS_AUTH_FAILED_MESSAGE,
          authFailed: true,
          ...(authCode ? { vendorCode: authCode } : {}),
          cards: cardInputs,
          cardsTruncated,
          mapping,
          now,
        }),
      }
    }
    if (e instanceof SyntaxError) {
      // Never echo a malformed-body parse error: the member payload is PII.
      return {
        ok: true,
        report: failureReport({
          venueId,
          venueName,
          state: 'UNAVAILABLE',
          error: 'SWIFTDOSNET RETURNED AN INVALID MEMBERS RESPONSE',
          cards: cardInputs,
          cardsTruncated,
          mapping,
          now,
        }),
      }
    }
    const rawFailure = swiftPosFailureResponse(e)
    const detail = reportErrorDetail(rawFailure.body.error)
    return {
      ok: true,
      report: failureReport({
        venueId,
        venueName,
        state: 'UNAVAILABLE',
        error: detail ?? 'COULD NOT REACH SWIFTDOSNET',
        cards: cardInputs,
        cardsTruncated,
        mapping,
        now,
      }),
    }
  }

  const built = buildGiftCardPosLinkReport({
    cards: cardInputs,
    members: read.members,
    fields: read.fields,
    connected: true,
    mapping,
    now,
  })
  return {
    ok: true,
    report: {
      venueId,
      venueName,
      state: 'OK',
      error: null,
      fetchedAt: new Date(read.fetchedAt).toISOString(),
      cached: read.cached,
      summary: built.summary,
      cards: built.cards,
      cardsTruncated,
    },
  }
}
