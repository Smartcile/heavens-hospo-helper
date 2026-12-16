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
