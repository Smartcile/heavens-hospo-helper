// Pure venue-to-venue sharing policy (#319/#320/#322/#423/#424).
//
// `Venue.sharingEnabled` is the MASTER gate: nothing this venue owns is shared
// unless it is on. `Venue.sharingScopes` narrows that to individual scopes —
// STAFF, PRODUCTS, ROOMS, WOO, IVVY, SWIFTPOS, LOCATION and FTP — so an
// operator can share rooms but not products. For the five original scopes a
// null/legacy/localised JSON value resolves to ON, which keeps existing
// deployments behaving exactly as before the switch existed. The newer scopes
// (SWIFTPOS credentials, LOCATION coordinates and FTP parking) deliberately
// default OFF when absent: a legacy all-on venue must never start sharing
// credentials, its location or its car-park kiosk by accident. Prisma-free so
// routes, resolvers and UI read the same rule.

export type ShareScope = 'STAFF' | 'PRODUCTS' | 'ROOMS' | 'WOO' | 'IVVY' | 'SWIFTPOS' | 'LOCATION' | 'FTP'

export const SHARE_SCOPES: readonly ShareScope[] = [
  'STAFF',
  'PRODUCTS',
  'ROOMS',
  'WOO',
  'IVVY',
  'SWIFTPOS',
  'LOCATION',
  'FTP',
]

export const SHARE_SCOPE_LABELS: Record<ShareScope, string> = {
  STAFF: 'STAFF',
  PRODUCTS: 'PRODUCTS',
  ROOMS: 'ROOMS',
  WOO: 'WOOCOMMERCE',
  IVVY: 'IVVY',
  SWIFTPOS: 'SWIFTPOS',
  LOCATION: 'LOCATION',
  FTP: 'FREE THE PARKING',
}

/** Lower-case JSON keys stored on `Venue.sharingScopes`. */
export type SharingScopeKey =
  | 'staff'
  | 'products'
  | 'rooms'
  | 'woo'
  | 'ivvy'
  | 'swiftpos'
  | 'location'
  | 'ftp'

export const SHARING_SCOPE_KEYS: Record<ShareScope, SharingScopeKey> = {
  STAFF: 'staff',
  PRODUCTS: 'products',
  ROOMS: 'rooms',
  WOO: 'woo',
  IVVY: 'ivvy',
  SWIFTPOS: 'swiftpos',
  LOCATION: 'location',
  FTP: 'ftp',
}

export interface SharingScopes {
  staff: boolean
  products: boolean
  rooms: boolean
  woo: boolean
  ivvy: boolean
  swiftpos: boolean
  location: boolean
  ftp: boolean
}

/** Scopes added in #423/#424: absent means OFF, never legacy-ON. */
const DEFAULT_OFF_KEYS: readonly SharingScopeKey[] = ['swiftpos', 'location', 'ftp']

const LEGACY_ON: SharingScopes = {
  staff: true,
  products: true,
  rooms: true,
  woo: true,
  ivvy: true,
  swiftpos: false,
  location: false,
  ftp: false,
}

/**
 * Resolve the stored per-scope switches. Null, malformed or partially written
 * JSON resolves the FIVE original keys to ON (legacy behaviour). `swiftpos`,
 * `location` and `ftp` are the exception: they resolve to OFF unless explicitly
 * `true`, so legacy `sharingScopes: null` (or any partial object that omits
 * them) never starts sharing SwiftPOS credentials, coordinates or FTP
 * configuration. Accepts `{ scopes: {...} }` too so a caller can pass a full
 * settings payload.
 */
export function resolveSharingScopes(raw: unknown): SharingScopes {
  const source =
    raw && typeof raw === 'object' && 'scopes' in (raw as Record<string, unknown>)
      ? (raw as { scopes?: unknown }).scopes
      : raw
  if (!source || typeof source !== 'object' || Array.isArray(source)) return { ...LEGACY_ON }
  const obj = source as Record<string, unknown>
  const read = (key: SharingScopeKey): boolean => {
    // Accept both the lowercase JSON keys and the SCREAMING scope keys.
    const value = key in obj ? obj[key] : obj[key.toUpperCase()]
    const defaultValue = DEFAULT_OFF_KEYS.includes(key) ? false : true
    return value === undefined || value === null ? defaultValue : value === true
  }
  return {
    staff: read('staff'),
    products: read('products'),
    rooms: read('rooms'),
    woo: read('woo'),
    ivvy: read('ivvy'),
    swiftpos: read('swiftpos'),
    location: read('location'),
    ftp: read('ftp'),
  }
}

/** Write-path normaliser: same tolerant read, always a complete JSON object. */
export function normaliseSharingScopes(raw: unknown): SharingScopes {
  return resolveSharingScopes(raw)
}

export interface SharingVenueLike {
  sharingEnabled?: boolean | null
  isActive?: boolean | null
  deletedAt?: Date | string | null
  sharingScopes?: unknown
}

/** Is this (source) venue allowed to share the given scope right now? */
export function venueSharesScope(venue: SharingVenueLike | null | undefined, scope: ShareScope): boolean {
  if (!venue) return false
  if (venue.deletedAt) return false
  if (venue.isActive === false) return false
  if (venue.sharingEnabled !== true) return false
  return resolveSharingScopes(venue.sharingScopes)[SHARING_SCOPE_KEYS[scope]]
}

export type SharingVenueStatus = 'ACTIVE' | 'DISABLED' | 'INACTIVE' | 'DELETED'

/** A human status for the sharing page: why a share is or is not live. */
export function sharingVenueStatus(venue: SharingVenueLike | null | undefined): SharingVenueStatus {
  if (!venue) return 'DELETED'
  if (venue.deletedAt) return 'DELETED'
  if (venue.isActive === false) return 'INACTIVE'
  if (venue.sharingEnabled !== true) return 'DISABLED'
  return 'ACTIVE'
}

/**
 * The single effective product price (#320). A receiving venue's override wins;
 * no override uses the source product price. Kept pure so menus, orders, BEO
 * pricing and displays cannot disagree.
 */
export function effectiveMenuPrice(price: number | null | undefined, priceOverride: number | null | undefined): number {
  const base = Number(price)
  const override = priceOverride === null || priceOverride === undefined ? null : Number(priceOverride)
  if (override !== null && Number.isFinite(override)) return override
  return Number.isFinite(base) ? base : 0
}

/** One product share's live state, for labels and fail-closed reads. */
export function sourceShareStatus(args: {
  sourceVenue: SharingVenueLike | null | undefined
  linkActive?: boolean
}): 'ACTIVE' | 'MUTED' | 'SOURCE_DISABLED' | 'SOURCE_INACTIVE' {
  if (args.linkActive === false) return 'MUTED'
  const source = sharingVenueStatus(args.sourceVenue)
  if (source === 'DELETED' || source === 'INACTIVE') return 'SOURCE_INACTIVE'
  if (source === 'DISABLED') return 'SOURCE_DISABLED'
  return 'ACTIVE'
}

// ── Incoming-share oversight (#455) ──────────────────────────────────────

export interface IncomingShareRowLike {
  scope: ShareScope
  venueId: string
  venueName: string
  itemCount: number
  activeCount: number
  status: string
  lastAction: string | null
  lastActionAt: string | null
  lastActorName: string | null
}

export type IncomingShareGroupStatus = 'ACTIVE' | 'MUTED' | 'DISABLED'

export interface IncomingShareGroup {
  venueId: string
  venueName: string
  status: IncomingShareGroupStatus
  /** Every incoming row for this source venue (scope order preserved). */
  scopes: IncomingShareRowLike[]
  /** Live rows (`status === 'ACTIVE'`). */
  activeScopes: IncomingShareRowLike[]
  /** Muted / scope-off / disabled rows, kept visible as the secondary line. */
  inactiveScopes: IncomingShareRowLike[]
  /** Headline counts: live scopes only. */
  activeScopeCount: number
  activeItemCount: number
  lastAction: string | null
  lastActionAt: string | null
  lastActorName: string | null
}

function timeValue(value: string | null | undefined): number {
  if (!value) return Number.NEGATIVE_INFINITY
  const parsed = new Date(value).getTime()
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed
}

/**
 * Group incoming share rows by source venue for the SHARED WITH US panel
 * (#455). Headline counts cover live (ACTIVE) shares only; muted / scope-off /
 * disabled rows stay visible in `inactiveScopes` for the secondary line.
 * Groups sort live-first, then by venue name.
 */
export function groupIncomingShares(rows: readonly IncomingShareRowLike[]): IncomingShareGroup[] {
  const byVenue = new Map<string, IncomingShareRowLike[]>()
  for (const row of rows) {
    const list = byVenue.get(row.venueId) ?? []
    list.push(row)
    byVenue.set(row.venueId, list)
  }

  const groups: IncomingShareGroup[] = []
  for (const [venueId, scopes] of byVenue.entries()) {
    const activeScopes = scopes.filter((row) => row.status === 'ACTIVE')
    const inactiveScopes = scopes.filter((row) => row.status !== 'ACTIVE')
    const status: IncomingShareGroupStatus =
      activeScopes.length > 0
        ? 'ACTIVE'
        : scopes.some((row) => row.status === 'MUTED' || row.status === 'SCOPE_OFF')
          ? 'MUTED'
          : 'DISABLED'
    let latest: IncomingShareRowLike | null = null
    let latestTime = Number.NEGATIVE_INFINITY
    for (const row of scopes) {
      const t = timeValue(row.lastActionAt)
      if (latest === null || t > latestTime) {
        latest = row
        latestTime = t
      }
    }
    groups.push({
      venueId,
      venueName: scopes[0]?.venueName ?? venueId,
      status,
      scopes,
      activeScopes,
      inactiveScopes,
      activeScopeCount: activeScopes.length,
      activeItemCount: activeScopes.reduce((sum, row) => sum + Math.max(0, row.activeCount || 0), 0),
      lastAction: latest?.lastAction ?? null,
      lastActionAt: latest?.lastActionAt ?? null,
      lastActorName: latest?.lastActorName ?? null,
    })
  }

  const rank: Record<IncomingShareGroupStatus, number> = { ACTIVE: 0, MUTED: 1, DISABLED: 2 }
  return groups.sort((a, b) => rank[a.status] - rank[b.status] || a.venueName.localeCompare(b.venueName))
}

const COUNTED_GRANT_NOUNS: Partial<Record<ShareScope, [string, string]>> = {
  STAFF: ['STAFF MEMBER', 'STAFF MEMBERS'],
  PRODUCTS: ['PRODUCT', 'PRODUCTS'],
  ROOMS: ['ROOM', 'ROOMS'],
}

const SINGLE_GRANT_LABELS: Partial<Record<ShareScope, string>> = {
  WOO: 'WOOCOMMERCE CONNECTION',
  IVVY: 'IVVY CONNECTION',
  SWIFTPOS: 'SWIFTPOS CONNECTION',
  LOCATION: 'LOCATION DETAILS',
  FTP: 'FREE THE PARKING',
}

/**
 * Plain-English description of one incoming share grant (#455), e.g.
 * `TWO SHARED 3 PRODUCTS WITH YOU` or `TWO SHARED WOOCOMMERCE CONNECTION
 * WITH YOU`.
 */
export function describeShareGrant(args: {
  scope: ShareScope
  itemCount: number
  sourceVenueName: string
}): string {
  const source = (args.sourceVenueName ?? '').trim().toUpperCase() || 'ANOTHER VENUE'
  const counted = COUNTED_GRANT_NOUNS[args.scope]
  if (counted) {
    const count = Math.max(0, Math.trunc(Number(args.itemCount) || 0))
    return `${source} SHARED ${count} ${count === 1 ? counted[0] : counted[1]} WITH YOU`
  }
  const label = SINGLE_GRANT_LABELS[args.scope] ?? SHARE_SCOPE_LABELS[args.scope]
  return `${source} SHARED ${label} WITH YOU`
}

export interface ShareGrantEventLike {
  id: string
  sourceVenueId: string
  targetVenueId: string
  scope: string
  action: string
  itemCount: number
  actorName: string | null
  createdAt: Date | string
  sourceVenueName?: string | null
  sourceVenue?: { name?: string | null } | null
}

export interface IncomingShareGrant {
  id: string
  sourceVenueId: string
  sourceVenueName: string
  scope: ShareScope
  itemCount: number
  actorName: string | null
  createdAt: string
}

/**
 * Filter share audit events to incoming cross-venue GRANT events for a venue
 * (#455): outgoing grants, MUTE/UNMUTE/REVOKE and self-scoped MASTER/SCOPE
 * events are ignored. Newest first.
 */
export function incomingGrantEvents(
  events: readonly ShareGrantEventLike[],
  venueId: string,
): IncomingShareGrant[] {
  const shareScopes = SHARE_SCOPES as readonly string[]
  const grants: IncomingShareGrant[] = []
  for (const event of events) {
    if (event.targetVenueId !== venueId) continue
    if (event.sourceVenueId === venueId) continue
    if (event.action !== 'GRANT') continue
    if (!shareScopes.includes(event.scope)) continue
    const createdAt =
      event.createdAt instanceof Date ? event.createdAt.toISOString() : String(event.createdAt)
    grants.push({
      id: event.id,
      sourceVenueId: event.sourceVenueId,
      sourceVenueName: (event.sourceVenue?.name ?? event.sourceVenueName ?? '').trim(),
      scope: event.scope as ShareScope,
      itemCount: Math.max(0, Math.trunc(Number(event.itemCount) || 0)),
      actorName: event.actorName ?? null,
      createdAt,
    })
  }
  return grants.sort((a, b) => timeValue(b.createdAt) - timeValue(a.createdAt))
}
