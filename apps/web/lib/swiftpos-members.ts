// Pure parser, matcher and privacy normaliser for SwiftPOS members (#540
// Phase 1, read-only).
//
// SwiftDOSnet `GET /api/members` returns the read-only SWIFTPOS MemberTable
// view. The paired SwiftDOSnet#85 change adds optional Account_Balance /
// Account_Total_Sales / Account_Last_Sale fields and SwiftDOSnet#91 adds
// optional pointsBalance (raw Member_Points), so every one of those is
// treated as nullable here. HHH gift cards are mirrored into the venue's
// GIFT CARDS customer membership; the card number is the SwiftPOS
// Member_Number. This module owns number parsing, category resolution and
// gift-card <-> member matching so it can be unit-tested without DB/network.
//
// Read-only to SwiftPOS: nothing here writes to SwiftPOS. A persisted local
// manual link (`GiftCard.swiftPosMemberNumber`, #579) overrides the automatic
// card-number match. PII (email, mobile, home phone, address and names) is
// stripped before parsing and never included in admin responses or logs.
//
// Prisma-free and client-safe.

import { giftCardExportIsActiveForCard } from './gift-card-members'

/** SWIFTPOS `Member_Number` is a SQL `int`; reject anything outside it. */
export const SWIFTPOS_MEMBER_NUMBER_MAX = 2_147_483_647

/** Max gift cards checked per read-only POS link report (newest numbers first). */
export const GIFT_CARD_POS_LINK_CARD_LIMIT = 2000

/** The fields exposed to the admin response. No PII is present. */
export interface SwiftPosMember {
  memberNumber: number
  membershipType: number | null
  membershipTypeDescription: string | null
  membershipGroup: number | null
  membershipGroupDescription: string | null
  membershipStatus: number | null
  /** Optional until Smartcile/SwiftDOSnet#85 ships. */
  accountBalance: number | null
  /** Optional until Smartcile/SwiftDOSnet#85 ships. */
  accountTotalSales: number | null
  /** Optional until Smartcile/SwiftDOSnet#85 ships. */
  accountLastSale: string | null
  /** Optional until Smartcile/SwiftDOSnet#91 ships. */
  pointsBalance: number | null
}

function flatKey(key: string): string {
  return key.trim().toLowerCase().replace(/[^a-z0-9]/g, '')
}

// Contact details + names returned by `/api/members` are never part of an
// admin response or a log line. Both camelCase (`homePhone`) and PascalCase
// (`Member_Home_Phone`) collapse to the same flat key, and vendor variants
// (`Member_Internet_Address`, `workPhone`, `firstName`) are matched by token.
// Safe keys (`memberNumber`, `membershipType`, `membershipTypeDescription`,
// `membershipStatus`, `accountBalance`, `pointsBalance`, ...) contain none of
// these tokens.
const PII_KEY_TOKENS = [
  'email',
  'mobile',
  'phone',
  'address',
  'street',
  'postal',
  'postcode',
  'suburb',
  'city',
  'name',
]

function isPiiKey(key: string): boolean {
  const flat = flatKey(key)
  return PII_KEY_TOKENS.some((token) => flat.includes(token))
}

/**
 * Strip PII from a raw SwiftPOS member object before it is parsed, returned by
 * an admin route or written to a log. Keys are matched case/separator
 * insensitively so camelCase and PascalCase fields are both removed.
 */
export function stripSwiftPosMemberPii(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const safe: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (isPiiKey(key)) continue
    safe[key] = value
  }
  return safe
}

function readRecord(raw: Record<string, unknown>): Map<string, unknown> {
  const safe = stripSwiftPosMemberPii(raw)
  const map = new Map<string, unknown>()
  for (const [key, value] of Object.entries(safe)) {
    const flat = flatKey(key)
    if (!map.has(flat)) map.set(flat, value)
  }
  return map
}

function stringOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text || null
}

function optionalText(value: unknown): string | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString()
  return stringOrNull(value)
}

function optionalInt(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && Number.isInteger(value) && value >= 0 ? value : null
  }
  if (typeof value === 'string') {
    const text = value.trim()
    if (!/^\d+$/.test(text)) return null
    const parsed = Number(text)
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
  }
  return null
}

function optionalDecimal(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') {
    const text = value.trim()
    if (!text) return null
    const parsed = Number(text)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

/**
 * Parse a SwiftPOS `Member_Number` safely. Accepts a JSON number or a plain
 * digit string (including 8-digit `YYYY####` gift-card numbers such as
 * `20260001`), trims whitespace and rejects family suffixes, signs, decimals,
 * non-digits and values outside SQL `int` / positive member numbers.
 */
export function parseSwiftPosMemberNumber(raw: unknown): number | null {
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 1 || raw > SWIFTPOS_MEMBER_NUMBER_MAX) return null
    return raw
  }
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!/^\d+$/.test(text)) return null
  const digits = text.replace(/^0+/, '')
  if (!digits || digits.length > 10) return null
  const parsed = Number(digits)
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > SWIFTPOS_MEMBER_NUMBER_MAX) return null
  return parsed
}

/**
 * Whether the vendor payload carried the optional balance keys at all (even
 * with a null/malformed value). Lets the report tell an older build whose
 * fields are genuinely absent from a build that returns null values.
 */
export interface SwiftPosMembersFieldPresence {
  accountBalance: boolean
  pointsBalance: boolean
}

export interface ParsedSwiftPosMembers {
  members: SwiftPosMember[]
  fields: SwiftPosMembersFieldPresence
}

/**
 * Parse the body of `GET /api/members` (a bare array per the v1 contract, and
 * tolerant of a `{ members }` / `{ rows }` / `{ items }` / `{ data }` wrapper).
 * An unrecognised 200 shape throws `SyntaxError` (no payload echoed — members
 * are PII) so the server reports UNAVAILABLE instead of caching an empty list.
 * Rows with no valid member number are skipped; every optional field (including
 * the #85 account fields and #91 pointsBalance) parses as `null` when absent or
 * malformed. PII is removed before extraction.
 */
export function parseSwiftPosMembersPayload(raw: unknown): ParsedSwiftPosMembers {
  let rows: unknown
  if (Array.isArray(raw)) {
    rows = raw
  } else if (raw && typeof raw === 'object') {
    const map = readRecord(raw as Record<string, unknown>)
    for (const key of ['members', 'rows', 'items', 'data']) {
      const candidate = map.get(key)
      if (Array.isArray(candidate)) {
        rows = candidate
        break
      }
    }
  }
  if (!Array.isArray(rows)) {
    throw new SyntaxError('Unexpected SwiftPOS members response shape')
  }

  const members: SwiftPosMember[] = []
  let accountBalance = false
  let pointsBalance = false
  for (const entry of rows) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const map = readRecord(entry as Record<string, unknown>)
    const memberNumber = parseSwiftPosMemberNumber(map.get('membernumber'))
    if (memberNumber === null) continue
    if (map.has('accountbalance')) accountBalance = true
    if (map.has('pointsbalance')) pointsBalance = true
    members.push({
      memberNumber,
      membershipType: optionalInt(map.get('membershiptype')),
      membershipTypeDescription: stringOrNull(map.get('membershiptypedescription')),
      membershipGroup: optionalInt(map.get('membershipgroup')),
      membershipGroupDescription: stringOrNull(map.get('membershipgroupdescription')),
      membershipStatus: optionalInt(map.get('membershipstatus')),
      accountBalance: optionalDecimal(map.get('accountbalance')),
      accountTotalSales: optionalDecimal(map.get('accounttotalsales')),
      accountLastSale: optionalText(map.get('accountlastsale')),
      pointsBalance: optionalDecimal(map.get('pointsbalance')),
    })
  }
  return { members, fields: { accountBalance, pointsBalance } }
}

/**
 * Parse the body of `GET /api/members` into member rows only. Throws
 * `SyntaxError` on an unrecognised 200 shape (see `parseSwiftPosMembersPayload`).
 */
export function parseSwiftPosMembers(raw: unknown): SwiftPosMember[] {
  return parseSwiftPosMembersPayload(raw).members
}

export interface ResolvedMemberCategory {
  type: { code: number | null; description: string | null; label: string }
  group: { code: number | null; description: string | null; label: string }
}

function categoryLabel(prefix: string, code: number | null, description: string | null): string {
  const desc = description?.trim() || null
  if (code != null && desc) return `${prefix} ${code} — ${desc}`
  if (code != null) return `${prefix} ${code}`
  if (desc) return desc
  return `${prefix} UNKNOWN`
}

/**
 * Resolve the display category. "Category" is `Membership_Type` plus its
 * description; `Membership_Group` + description is shown alongside.
 */
export function resolveMemberCategory(
  member: Pick<
    SwiftPosMember,
    'membershipType' | 'membershipTypeDescription' | 'membershipGroup' | 'membershipGroupDescription'
  >,
): ResolvedMemberCategory {
  return {
    type: {
      code: member.membershipType,
      description: member.membershipTypeDescription,
      label: categoryLabel('TYPE', member.membershipType, member.membershipTypeDescription),
    },
    group: {
      code: member.membershipGroup,
      description: member.membershipGroupDescription,
      label: categoryLabel('GROUP', member.membershipGroup, member.membershipGroupDescription),
    },
  }
}

export type GiftCardPosLinkState = 'LINKED' | 'NOT_IN_SWIFT_POS' | 'NOT_CONNECTED'

export type GiftCardPosLinkConnectionState =
  | 'OK'
  | 'NOT_CONNECTED'
  | 'AUTH_FAILED'
  | 'NOT_AVAILABLE'
  | 'IDENTITY_BLOCKED'
  | 'UNAVAILABLE'

export interface GiftCardPosLinkMapping {
  typeActive: number
  typeRemoved: number
  statusActive: number
  statusRemoved: number
  /** SwiftPOS Membership_Group scope; null/undefined = all groups. 0 is valid. */
  groupCode?: number | null
}

export interface GiftCardPosLinkMembership {
  membershipNumber: string
  memberType: string | null
  isActive: boolean
}

export interface GiftCardPosLinkCardInput {
  id: string
  number: string
  status: string
  amount?: number | null
  redeemedAmount?: number | null
  expiresAt?: string | Date | null
  /** The mirrored local GIFT CARDS membership, when one exists. */
  membership?: GiftCardPosLinkMembership | null
  /** Persisted manual link override (#579); null/undefined = match by card number. */
  swiftPosMemberNumber?: number | null
}

export interface GiftCardPosLinkRow {
  cardId: string
  number: string
  status: string
  amount: number
  redeemedAmount: number
  expiresAt: string | null
  linkState: GiftCardPosLinkState
  member: SwiftPosMember | null
  category: ResolvedMemberCategory | null
  /** POS `Membership_Type` does not match the group mapping for the card state. */
  categoryMismatch: boolean
  /** POS status does not match the mapping for the card state. */
  statusMismatch: boolean
  /** Card number and local membership number disagree (both parseable). */
  membershipNumberMismatch: boolean
  /** More than one POS member shares the number — never silently pick one. */
  ambiguous: boolean
  /** Stored manual link target; null when matching automatically by card number. */
  swiftPosMemberNumber: number | null
  /** True when the row resolves through the persisted manual link (#579). */
  linkedManually: boolean
  /** Expected POS membership type from the group mapping (null when unmapped/unlinked). */
  expectedType: number | null
  /** Expected POS membership status from the group mapping (null when unmapped/unlinked). */
  expectedStatus: number | null
  /** Why those codes are expected (DRAFT / ISSUED / EXPIRED / REDEEMED / ...). */
  expectedBasis: string | null
}

export interface GiftCardPosLinkSummary {
  cards: number
  matched: number
  unmatched: number
  notConnected: number
  draft: number
  voided: number
  expired: number
  categoryMismatch: number
  statusMismatch: number
  ambiguous: number
  /** All SwiftPOS members regardless of membership type. */
  posMembers: number
  /** All matched POS member numbers (automatic or manual link). */
  posMembersMatched: number
  posMembersUnmatched: number
  /** POS members whose type is one of the GIFT CARDS group's mapped types. */
  posGiftCardMembers: number
  /** Mapped gift-card-type POS members matched to an HHH card. */
  posGiftCardMembersMatched: number
  /** Mapped gift-card-type POS members with no HHH card match. */
  posGiftCardMembersNotInHhh: number
  /** POS members whose type is NOT one of the mapped gift-card types. */
  otherPosMembers: number
  balanceProvided: boolean
  pointsProvided: boolean
  /** The vendor payload carried the Account_Balance key on at least one member row (even null). */
  balanceFieldPresent: boolean
  /** The vendor payload carried the pointsBalance key on at least one member row (even null). */
  pointsFieldPresent: boolean
}

export interface GiftCardPosLinkReport {
  venueId: string
  venueName: string
  state: GiftCardPosLinkConnectionState
  error: string | null
  authFailed?: true
  vendorCode?: string
  fetchedAt: string | null
  cached: boolean
  summary: GiftCardPosLinkSummary
  cards: GiftCardPosLinkRow[]
  /** Read-only list of mapped gift-card-type POS members with no HHH card match (#579). */
  posGiftCardsNotInHhh: SwiftPosMember[]
  /** True when the venue has more than 2,000 live gift cards and only the newest were checked. */
  cardsTruncated?: boolean
}

export interface GiftCardPosLinkReportInput {
  cards: readonly GiftCardPosLinkCardInput[]
  members: readonly SwiftPosMember[]
  /** Optional parsed field-presence metadata from the vendor payload. */
  fields?: SwiftPosMembersFieldPresence
  /** False when SwiftPOS is not connected/unavailable. Defaults to true. */
  connected?: boolean
  mapping?: GiftCardPosLinkMapping | null
  now?: Date
}

function finiteOrZero(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function expiresOrNull(value: string | Date | null | undefined): string | null {
  if (!value) return null
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString()
  }
  const text = value.trim()
  return text || null
}

/**
 * Whether a SwiftPOS member belongs to one of the GIFT CARDS group's mapped
 * membership types (active or removed). Used to scope POS counters to gift
 * cards and to restrict manual links to gift-card members (#579).
 */
export function isGiftCardMemberType(
  membershipType: number | null | undefined,
  mapping: GiftCardPosLinkMapping | null | undefined,
): boolean {
  if (!mapping || membershipType === null || membershipType === undefined) return false
  return membershipType === mapping.typeActive || membershipType === mapping.typeRemoved
}

/**
 * Whether a member's `Membership_Group` is inside the GIFT CARDS group's
 * mapped group scope (#599). Unscoped mappings accept every group; a scoped
 * mapping requires an exact match, so null/unknown groups fail closed. `0` is
 * a valid group code and is never treated as falsy.
 */
export function matchesGiftCardGroup(
  membershipGroup: number | null | undefined,
  mapping: GiftCardPosLinkMapping | null | undefined,
): boolean {
  const scope = mapping?.groupCode
  if (scope === null || scope === undefined) return true
  return typeof membershipGroup === 'number' && membershipGroup === scope
}

/**
 * A gift-card POS member matches both a mapped gift-card `Membership_Type`
 * (active or removed) and the mapped `Membership_Group` scope (#599).
 */
export function isGiftCardMember(
  member: Pick<SwiftPosMember, 'membershipType' | 'membershipGroup'>,
  mapping: GiftCardPosLinkMapping | null | undefined,
): boolean {
  return (
    isGiftCardMemberType(member.membershipType, mapping) &&
    matchesGiftCardGroup(member.membershipGroup, mapping)
  )
}

function expectedCodesBasis(status: string, activeCard: boolean): string {
  if (status === 'DRAFT') return 'DRAFT'
  if (activeCard) return status
  if (status === 'ISSUED' || status === 'SENT') return 'EXPIRED'
  return status
}

/**
 * Match every local gift card to a SwiftPOS member and build the read-only
 * report rows + summary counts. Precedence: persisted manual link
 * (`swiftPosMemberNumber`) > card number > mirrored membership number. A
 * manual link to a missing POS member stays NOT_IN_SWIFT_POS (never silently
 * falls back). Card status (including DRAFT / VOIDED / EXPIRED) is always
 * returned; the expected category/status codes come from the same active
 * predicate as the #553 SwiftPOS CSV export, and are used only to flag
 * mismatches.
 */
export function buildGiftCardPosLinkReport(
  input: GiftCardPosLinkReportInput,
): {
  summary: GiftCardPosLinkSummary
  cards: GiftCardPosLinkRow[]
  posGiftCardsNotInHhh: SwiftPosMember[]
} {
  const connected = input.connected !== false
  const mapping = input.mapping ?? null
  const now = input.now ?? new Date()

  const membersByNumber = new Map<number, SwiftPosMember[]>()
  for (const member of input.members) {
    const list = membersByNumber.get(member.memberNumber)
    if (list) list.push(member)
    else membersByNumber.set(member.memberNumber, [member])
  }

  const matchedPosNumbers = new Set<number>()
  const cards: GiftCardPosLinkRow[] = []

  for (const card of input.cards) {
    const status = String(card.status ?? '').trim().toUpperCase()
    const cardNumber = parseSwiftPosMemberNumber(card.number)
    const membershipNumber = parseSwiftPosMemberNumber(card.membership?.membershipNumber ?? null)
    const membershipNumberMismatch =
      cardNumber !== null && membershipNumber !== null && cardNumber !== membershipNumber
    const manualNumber = parseSwiftPosMemberNumber(card.swiftPosMemberNumber ?? null)
    const linkedManually = manualNumber !== null
    const targetNumber = manualNumber ?? cardNumber ?? membershipNumber
    const base = {
      cardId: card.id,
      number: card.number,
      status,
      amount: finiteOrZero(card.amount),
      redeemedAmount: finiteOrZero(card.redeemedAmount),
      expiresAt: expiresOrNull(card.expiresAt),
      swiftPosMemberNumber: manualNumber,
      linkedManually,
    }

    if (!connected) {
      cards.push({
        ...base,
        linkState: 'NOT_CONNECTED',
        member: null,
        category: null,
        categoryMismatch: false,
        statusMismatch: false,
        membershipNumberMismatch,
        ambiguous: false,
        expectedType: null,
        expectedStatus: null,
        expectedBasis: null,
      })
      continue
    }

    const candidates =
      targetNumber !== null
        ? (membersByNumber.get(targetNumber) ?? []).filter((member) =>
            matchesGiftCardGroup(member.membershipGroup, mapping),
          )
        : []
    if (candidates.length > 1) {
      cards.push({
        ...base,
        linkState: 'NOT_IN_SWIFT_POS',
        member: null,
        category: null,
        categoryMismatch: false,
        statusMismatch: false,
        membershipNumberMismatch,
        ambiguous: true,
        expectedType: null,
        expectedStatus: null,
        expectedBasis: null,
      })
      continue
    }

    const member = candidates[0] ?? null
    if (!member) {
      cards.push({
        ...base,
        linkState: 'NOT_IN_SWIFT_POS',
        member: null,
        category: null,
        categoryMismatch: false,
        statusMismatch: false,
        membershipNumberMismatch,
        ambiguous: false,
        expectedType: null,
        expectedStatus: null,
        expectedBasis: null,
      })
      continue
    }

    if (targetNumber !== null) matchedPosNumbers.add(targetNumber)

    const activeCard = giftCardExportIsActiveForCard(
      { status, expiresAt: card.expiresAt ?? null },
      now,
    )
    const expectedType = mapping ? (activeCard ? mapping.typeActive : mapping.typeRemoved) : null
    const expectedStatus = mapping ? (activeCard ? mapping.statusActive : mapping.statusRemoved) : null
    const categoryMismatch =
      expectedType !== null &&
      member.membershipType !== null &&
      member.membershipType !== expectedType
    const statusMismatch =
      expectedStatus !== null &&
      member.membershipStatus !== null &&
      member.membershipStatus !== expectedStatus

    cards.push({
      ...base,
      linkState: 'LINKED',
      member,
      category: resolveMemberCategory(member),
      categoryMismatch,
      statusMismatch,
      membershipNumberMismatch,
      ambiguous: false,
      expectedType,
      expectedStatus,
      expectedBasis: mapping ? expectedCodesBasis(status, activeCard) : null,
    })
  }

  const posMembers = connected ? membersByNumber.size : 0
  const posMembersMatched = connected ? matchedPosNumbers.size : 0
  let posGiftCardMembers = 0
  let posGiftCardMembersMatched = 0
  const posGiftCardsNotInHhh: SwiftPosMember[] = []
  if (connected) {
    for (const [memberNumber, list] of membersByNumber) {
      const giftCardMember = list.find((member) => isGiftCardMember(member, mapping))
      if (!giftCardMember) continue
      posGiftCardMembers += 1
      if (matchedPosNumbers.has(memberNumber)) posGiftCardMembersMatched += 1
      else posGiftCardsNotInHhh.push(giftCardMember)
    }
    posGiftCardsNotInHhh.sort((a, b) => a.memberNumber - b.memberNumber)
  }
  const summary: GiftCardPosLinkSummary = {
    cards: cards.length,
    matched: cards.filter((row) => row.linkState === 'LINKED').length,
    unmatched: cards.filter((row) => row.linkState === 'NOT_IN_SWIFT_POS').length,
    notConnected: cards.filter((row) => row.linkState === 'NOT_CONNECTED').length,
    draft: cards.filter((row) => row.status === 'DRAFT').length,
    voided: cards.filter((row) => row.status === 'VOIDED').length,
    expired: cards.filter((row) => row.status === 'EXPIRED').length,
    categoryMismatch: cards.filter((row) => row.categoryMismatch).length,
    statusMismatch: cards.filter((row) => row.statusMismatch).length,
    ambiguous: cards.filter((row) => row.ambiguous).length,
    posMembers,
    posMembersMatched,
    posMembersUnmatched: Math.max(0, posMembers - posMembersMatched),
    posGiftCardMembers,
    posGiftCardMembersMatched,
    posGiftCardMembersNotInHhh: posGiftCardsNotInHhh.length,
    otherPosMembers: Math.max(0, posMembers - posGiftCardMembers),
    balanceProvided: connected && input.members.some((member) => member.accountBalance !== null),
    pointsProvided: connected && input.members.some((member) => member.pointsBalance !== null),
    balanceFieldPresent: connected && input.fields?.accountBalance === true,
    pointsFieldPresent: connected && input.fields?.pointsBalance === true,
  }

  return { summary, cards, posGiftCardsNotInHhh }
}
