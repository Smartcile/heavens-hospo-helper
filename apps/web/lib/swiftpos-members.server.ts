// Server half of the SwiftPOS gift-card/member link (#540 Phase 1, #579
// manual link + truthful report).
//
// One vendor read (`GET /api/members`) is shared for ~60 s in the #374 route
// cache, keyed by resolved venue + non-secret connection fingerprint. Local
// gift cards + their GIFT CARDS memberships are read fresh AFTER the cache and
// matched by manual link or member number. SwiftPOS is authoritative for the
// balances; HHH only reads them. The additive `Account_*` fields land with
// SwiftDOSnet#85 and `pointsBalance` (raw Member_Points) lands with
// SwiftDOSnet#91; all stay nullable so older builds keep working.
//
// Read-only to SwiftPOS: nothing is written to SwiftPOS. The report itself
// mutates nothing; only the manual link/unlink actions persist the local
// `GiftCard.swiftPosMemberNumber` override + history (#579). Connection /
// upstream failures become a report with per-card NOT_CONNECTED rows instead
// of a throw, so the admin panel degrades cleanly. Tokens and PII never leave
// this module.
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
import { appendHistoryEvent, type GiftCardHistoryEvent } from '@/lib/gift-card-history'
import {
  GIFT_CARD_POS_LINK_CARD_LIMIT,
  buildGiftCardPosLinkReport,
  isGiftCardMember,
  isGiftCardMemberType,
  matchesGiftCardGroup,
  parseSwiftPosMemberNumber,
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
  swiftPosGroupCode: number | null
}

/**
 * The GIFT CARDS group's editable SwiftPOS type/status/group mapping; falls
 * back to the defaults when the venue has no gift-card group yet.
 */
export function giftCardPosLinkMapping(
  group: GiftCardGroupMappingRow | null | undefined,
): GiftCardPosLinkMapping {
  return {
    typeActive: group?.swiftPosTypeActive ?? DEFAULT_SWIFTPOS_MEMBER_MAPPING.typeActive,
    statusActive: group?.swiftPosStatusActive ?? DEFAULT_SWIFTPOS_MEMBER_MAPPING.statusActive,
    typeRemoved: group?.swiftPosTypeRemoved ?? DEFAULT_SWIFTPOS_MEMBER_MAPPING.typeRemoved,
    statusRemoved: group?.swiftPosStatusRemoved ?? DEFAULT_SWIFTPOS_MEMBER_MAPPING.statusRemoved,
    groupCode: group?.swiftPosGroupCode ?? null,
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

const SWIFTPOS_NOT_CONNECTED_ERROR =
  'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE'

interface SwiftPosMembersFailure {
  state: Exclude<GiftCardPosLinkConnectionState, 'OK'>
  status: number
  error: string
  authFailed?: boolean
  vendorCode?: string
}

type SwiftPosMembersLoadResult =
  | { ok: true; read: SwiftPosMembersRead }
  | { ok: false; failure: SwiftPosMembersFailure }

/**
 * Resolve the venue's effective SwiftPOS connection, verify identity and read
 * the cached `GET /api/members` list (read-only). Shared by the link report,
 * the member picker and manual link validation so every caller fails the same
 * way and never writes to SwiftPOS.
 */
async function loadVenueSwiftPosMembers(args: {
  venueId: string
  venue: SwiftPosConsumerVenueRow
  force?: boolean
}): Promise<SwiftPosMembersLoadResult> {
  const resolved = await resolveSwiftPosVenue(args.venueId, { venue: args.venue })
  if (!resolved.ok) {
    // A broken shared source fails closed — never silently falls back.
    return {
      ok: false,
      failure: { state: 'UNAVAILABLE', status: resolved.status, error: resolved.error },
    }
  }

  const connection = resolved.context.connection
  if (!connection || !resolved.context.baseUrl) {
    return {
      ok: false,
      failure: { state: 'NOT_CONNECTED', status: 400, error: SWIFTPOS_NOT_CONNECTED_ERROR },
    }
  }

  const identity = await resolveSwiftPosIdentity(connection)
  if (!identity.canProceed) {
    return {
      ok: false,
      failure: {
        state: identity.status === 'AUTH_REQUIRED' ? 'AUTH_FAILED' : 'IDENTITY_BLOCKED',
        status: 409,
        error: identity.message,
        ...(identity.status === 'AUTH_REQUIRED' ? { authFailed: true } : {}),
      },
    }
  }

  try {
    const read = await fetchSwiftPosMembers({
      venueId: args.venueId,
      connection,
      fingerprint: resolved.context.fingerprint,
      force: args.force === true,
    })
    return { ok: true, read }
  } catch (e) {
    if (e instanceof SwiftPosHttpError && e.status === 404) {
      const buildSuffix = identity.build ? ` — BUILD ${identity.build}` : ''
      return {
        ok: false,
        failure: {
          state: 'NOT_AVAILABLE',
          status: 502,
          error: `SWIFTPOS MEMBERS ARE NOT AVAILABLE ON THIS SWIFTDOSNET BUILD${buildSuffix}`,
        },
      }
    }
    if (isSwiftPosAuthFailure(e)) {
      const authCode = e instanceof SwiftPosHttpError ? e.authCode : null
      return {
        ok: false,
        failure: {
          state: 'AUTH_FAILED',
          status: 502,
          error: SWIFTPOS_AUTH_FAILED_MESSAGE,
          authFailed: true,
          ...(authCode ? { vendorCode: authCode } : {}),
        },
      }
    }
    if (e instanceof SyntaxError) {
      // Never echo a malformed-body parse error: the member payload is PII.
      return {
        ok: false,
        failure: {
          state: 'UNAVAILABLE',
          status: 502,
          error: 'SWIFTDOSNET RETURNED AN INVALID MEMBERS RESPONSE',
        },
      }
    }
    const rawFailure = swiftPosFailureResponse(e)
    const detail = reportErrorDetail(rawFailure.body.error)
    return {
      ok: false,
      failure: {
        state: 'UNAVAILABLE',
        status: 502,
        error: detail ?? 'COULD NOT REACH SWIFTDOSNET',
      },
    }
  }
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
    posGiftCardsNotInHhh: built.posGiftCardsNotInHhh,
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
        swiftPosMemberNumber: true,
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
        swiftPosGroupCode: true,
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
    swiftPosMemberNumber: card.swiftPosMemberNumber ?? null,
  }))

  const mapping = giftCardPosLinkMapping(group)
  const venueId = input.venueId
  const venueName = venue.name ?? venueId

  const loaded = await loadVenueSwiftPosMembers({
    venueId,
    venue: venue as unknown as SwiftPosConsumerVenueRow,
    force: input.force === true,
  })
  if (!loaded.ok) {
    const { state, error, authFailed, vendorCode } = loaded.failure
    return {
      ok: true,
      report: failureReport({
        venueId,
        venueName,
        state,
        error,
        ...(authFailed ? { authFailed: true } : {}),
        ...(vendorCode ? { vendorCode } : {}),
        cards: cardInputs,
        cardsTruncated,
        mapping,
        now,
      }),
    }
  }

  const read = loaded.read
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
      posGiftCardsNotInHhh: built.posGiftCardsNotInHhh,
      cardsTruncated,
    },
  }
}

export const GIFT_CARD_MAPPING_SELECT = {
  swiftPosTypeActive: true,
  swiftPosStatusActive: true,
  swiftPosTypeRemoved: true,
  swiftPosStatusRemoved: true,
  swiftPosGroupCode: true,
} as const

interface PosLinkClaimCard {
  id: string
  number: string
  swiftPosMemberNumber: number | null
}

interface PosLinkClaimMembership {
  giftCardId: string | null
  membershipNumber: string
}

/**
 * Find another live card that already claims a SwiftPOS member number — either
 * via its persisted manual link or by automatic card/member number matching
 * (manual link takes precedence over auto-match, mirroring the report).
 */
function findPosLinkClaimant(args: {
  cards: readonly PosLinkClaimCard[]
  memberships: readonly PosLinkClaimMembership[]
  memberNumber: number
  excludeCardId: string
}): { id: string; number: string } | null {
  const membershipNumberByCardId = new Map<string, string>()
  for (const membership of args.memberships) {
    if (membership.giftCardId) {
      membershipNumberByCardId.set(membership.giftCardId, membership.membershipNumber)
    }
  }
  for (const card of args.cards) {
    if (card.id === args.excludeCardId) continue
    const manualNumber = parseSwiftPosMemberNumber(card.swiftPosMemberNumber)
    if (manualNumber !== null) {
      if (manualNumber === args.memberNumber) return { id: card.id, number: card.number }
      continue
    }
    const autoNumber =
      parseSwiftPosMemberNumber(card.number) ??
      parseSwiftPosMemberNumber(membershipNumberByCardId.get(card.id) ?? null)
    if (autoNumber === args.memberNumber) return { id: card.id, number: card.number }
  }
  return null
}

export interface LinkGiftCardPosMemberInput {
  venueId: string
  cardId: string
  memberNumber: unknown
}

export type LinkGiftCardPosMemberResult =
  | { ok: true; cardId: string; number: string; swiftPosMemberNumber: number }
  | { ok: false; status: number; error: string }

/**
 * Persist a manual HHH card → SwiftPOS member link (#579). Local only: the
 * SwiftPOS side is read (cached `GET /api/members`) to validate the member
 * exists and belongs to a mapped GIFT CARDS type. Rejects a member another
 * live card already claims (manual or automatic) and appends a POS_LINK
 * history event. The card number and mirrored membership are never changed.
 */
export async function linkGiftCardPosMember(
  input: LinkGiftCardPosMemberInput,
): Promise<LinkGiftCardPosMemberResult> {
  const memberNumber = parseSwiftPosMemberNumber(input.memberNumber)
  if (memberNumber === null) {
    return { ok: false, status: 422, error: 'INVALID SWIFT POS MEMBER NUMBER' }
  }

  const card = await prisma.giftCard.findFirst({
    where: { id: input.cardId, venueId: input.venueId, deletedAt: null },
    select: { id: true, number: true, history: true },
  })
  if (!card) return { ok: false, status: 404, error: 'GIFT CARD NOT FOUND' }

  const [otherCards, memberships] = await Promise.all([
    prisma.giftCard.findMany({
      where: { venueId: input.venueId, deletedAt: null, id: { not: card.id } },
      select: { id: true, number: true, swiftPosMemberNumber: true },
    }),
    prisma.customerMembership.findMany({
      where: {
        venueId: input.venueId,
        deletedAt: null,
        OR: [{ giftCardId: { not: null } }, { source: 'GIFT_CARD' }],
      },
      select: { giftCardId: true, membershipNumber: true },
    }),
  ])
  const claimant = findPosLinkClaimant({
    cards: otherCards,
    memberships,
    memberNumber,
    excludeCardId: card.id,
  })
  if (claimant) {
    return {
      ok: false,
      status: 409,
      error: `SWIFT POS MEMBER #${memberNumber} IS ALREADY CLAIMED BY CARD #${claimant.number}`,
    }
  }

  const venue = await prisma.venue.findFirst({
    where: { id: input.venueId, deletedAt: null },
    select: SWIFTPOS_CONSUMER_SELECT,
  })
  if (!venue) return { ok: false, status: 404, error: 'Venue not found' }

  const [group, loaded] = await Promise.all([
    prisma.customerGroup.findFirst({
      where: { venueId: input.venueId, slug: GIFT_CARD_GROUP_SLUG, deletedAt: null },
      select: GIFT_CARD_MAPPING_SELECT,
    }),
    loadVenueSwiftPosMembers({
      venueId: input.venueId,
      venue: venue as unknown as SwiftPosConsumerVenueRow,
    }),
  ])
  if (!loaded.ok) {
    return { ok: false, status: loaded.failure.status, error: loaded.failure.error }
  }

  const mapping = giftCardPosLinkMapping(group)
  const member = loaded.read.members.find((row) => row.memberNumber === memberNumber)
  if (!member) {
    return { ok: false, status: 422, error: `SWIFT POS MEMBER #${memberNumber} NOT FOUND` }
  }
  if (!isGiftCardMemberType(member.membershipType, mapping)) {
    return {
      ok: false,
      status: 422,
      error: `SWIFT POS MEMBER #${memberNumber} IS NOT A GIFT CARDS MEMBER — ONLY MAPPED GIFT CARD TYPES CAN BE LINKED`,
    }
  }
  if (!matchesGiftCardGroup(member.membershipGroup, mapping)) {
    return {
      ok: false,
      status: 422,
      error: `SWIFT POS MEMBER #${memberNumber} IS NOT A GIFT CARDS MEMBER — MEMBERSHIP GROUP ${member.membershipGroup ?? 'UNKNOWN'} IS OUTSIDE THE MAPPED GROUP`,
    }
  }

  const history = appendHistoryEvent(
    card.history as unknown as GiftCardHistoryEvent[],
    'POS_LINK',
    `LINKED TO SWIFT POS MEMBER #${memberNumber}`,
  )
  await prisma.giftCard.update({
    where: { id: card.id },
    data: {
      swiftPosMemberNumber: memberNumber,
      history: JSON.parse(JSON.stringify(history)),
    },
  })
  return { ok: true, cardId: card.id, number: card.number, swiftPosMemberNumber: memberNumber }
}

export interface UnlinkGiftCardPosMemberInput {
  venueId: string
  cardId: string
}

export type UnlinkGiftCardPosMemberResult =
  | { ok: true; cardId: string; number: string; swiftPosMemberNumber: null; unlinked: boolean }
  | { ok: false; status: number; error: string }

/**
 * Clear a card's persisted manual link (#579), returning it to automatic
 * card-number matching. Appends POS_UNLINK with the previous member number
 * (no PII). Idempotent when the card has no manual link.
 */
export async function unlinkGiftCardPosMember(
  input: UnlinkGiftCardPosMemberInput,
): Promise<UnlinkGiftCardPosMemberResult> {
  const card = await prisma.giftCard.findFirst({
    where: { id: input.cardId, venueId: input.venueId, deletedAt: null },
    select: { id: true, number: true, swiftPosMemberNumber: true, history: true },
  })
  if (!card) return { ok: false, status: 404, error: 'GIFT CARD NOT FOUND' }

  const previous = card.swiftPosMemberNumber ?? null
  if (previous === null) {
    return {
      ok: true,
      cardId: card.id,
      number: card.number,
      swiftPosMemberNumber: null,
      unlinked: false,
    }
  }

  const history = appendHistoryEvent(
    card.history as unknown as GiftCardHistoryEvent[],
    'POS_UNLINK',
    `UNLINKED FROM SWIFT POS MEMBER #${previous} — MATCHING FALLS BACK TO CARD NUMBER`,
  )
  await prisma.giftCard.update({
    where: { id: card.id },
    data: {
      swiftPosMemberNumber: null,
      history: JSON.parse(JSON.stringify(history)),
    },
  })
  return {
    ok: true,
    cardId: card.id,
    number: card.number,
    swiftPosMemberNumber: null,
    unlinked: true,
  }
}

export const SWIFTPOS_MEMBER_PICKER_LIMIT = 50

export interface SearchSwiftPosGiftCardMembersInput {
  venueId: string
  query?: string | null
  limit?: number
  force?: boolean
}

export type SearchSwiftPosGiftCardMembersResult =
  | {
      ok: true
      members: SwiftPosMember[]
      truncated: boolean
      cached: boolean
      fetchedAt: string
    }
  | { ok: false; status: number; error: string }

/**
 * Cached picker search for filtering the read-only SwiftPOS member list to
 * mapped GIFT CARDS types (#579). PII is already stripped by the parser; only
 * a capped slice is returned so the full member list never ships in the panel
 * report. Read-only vendor call; no writes.
 */
export async function searchSwiftPosGiftCardMembers(
  input: SearchSwiftPosGiftCardMembersInput,
): Promise<SearchSwiftPosGiftCardMembersResult> {
  const venue = await prisma.venue.findFirst({
    where: { id: input.venueId, deletedAt: null },
    select: SWIFTPOS_CONSUMER_SELECT,
  })
  if (!venue) return { ok: false, status: 404, error: 'Venue not found' }

  const [group, loaded] = await Promise.all([
    prisma.customerGroup.findFirst({
      where: { venueId: input.venueId, slug: GIFT_CARD_GROUP_SLUG, deletedAt: null },
      select: GIFT_CARD_MAPPING_SELECT,
    }),
    loadVenueSwiftPosMembers({
      venueId: input.venueId,
      venue: venue as unknown as SwiftPosConsumerVenueRow,
      force: input.force === true,
    }),
  ])
  if (!loaded.ok) {
    return { ok: false, status: loaded.failure.status, error: loaded.failure.error }
  }

  const requestedLimit = input.limit
  const limit =
    typeof requestedLimit === 'number' && Number.isFinite(requestedLimit) && requestedLimit >= 1
      ? Math.min(Math.floor(requestedLimit), 100)
      : SWIFTPOS_MEMBER_PICKER_LIMIT
  const mapping = giftCardPosLinkMapping(group)
  const q = String(input.query ?? '').trim().toLowerCase()
  const matches = loaded.read.members
    .filter((member) => {
      if (!isGiftCardMember(member, mapping)) return false
      if (!q) return true
      return (
        String(member.memberNumber).includes(q) ||
        (member.membershipTypeDescription ?? '').toLowerCase().includes(q) ||
        (member.membershipGroupDescription ?? '').toLowerCase().includes(q)
      )
    })
    .sort((a, b) => a.memberNumber - b.memberNumber)
  const members = matches.slice(0, limit)
  return {
    ok: true,
    members,
    truncated: matches.length > members.length,
    cached: loaded.read.cached,
    fetchedAt: new Date(loaded.read.fetchedAt).toISOString(),
  }
}
