// Server half of the SwiftPOS feed: the HTTP call to SwiftDOSnet. The parsing +
// matching is pure (lib/swiftpos*.ts) so it unit-tests without a network.
// Prisma/network — never import from a client component.

import {
  parseClerkSalesReport,
  parseSalesReportEnvelope,
  type SwiftPosClerkSale,
  type SwiftPosClerkSalesTotals,
  type SwiftPosSale,
} from '@/lib/swiftpos'
import { parseProducts, type SwiftPosProduct } from '@/lib/swiftpos-products'
import {
  PAID_DOCKETS_MAX_PAGES,
  PAID_DOCKETS_PAGE_SIZE,
  parseKitchenDockets,
  parsePaidDocketsPage,
  type KitchenDocket,
  type PaidDocketsPage,
} from '@/lib/swiftpos-dockets'
import {
  parseGroupedSales,
  type SwiftPosGroupedSalesReport,
} from '@/lib/swiftpos-grouped'
import {
  buildCoversQueryParams,
  parseCoversReport,
  type CoversQuery,
  type CoversReport,
} from '@/lib/swiftpos-covers'
import {
  parseTimeClockReport,
  type SwiftPosTimeClockReport,
} from '@/lib/swiftpos-timeclock'
import {
  parseSwiftPosMembersPayload,
  type ParsedSwiftPosMembers,
  type SwiftPosMember,
} from '@/lib/swiftpos-members'
import {
  parseSwiftPosMemberLookups,
  type SwiftPosMemberLookups,
} from '@/lib/swiftpos-member-lookups'
import {
  GIFT_CARD_ACTIVITY_DEFAULT_LIMIT,
  GIFT_CARD_ACTIVITY_LIMIT_MAX,
  parseGiftCardActivityPage,
  type GiftCardActivityPage,
} from '@/lib/gift-card-pos-activity'
import {
  parsePrintGroupsResponse,
  parseProductFilters,
  type SwiftPosPrintGroupDetails,
  type SwiftPosProductFilterLists,
} from '@/lib/swiftpos-print-groups'
import {
  parsePromotionsPayload,
  type ParsedSwiftPosPromotions,
} from '@/lib/swiftpos-promotions'
import {
  SWIFTPOS_AUTH_FAILED_MESSAGE,
  asSwiftPosConnection,
  parseSwiftPosAuthError,
  swiftPosAuthHeaders,
  type SwiftPosConnection,
  type SwiftPosProbeResponse,
  type SwiftPosVendorAuthCode,
} from '@/lib/swiftpos-connection'

const TIMEOUT_MS = 15000
/** Optional health/status probes must not stall the check. */
const PROBE_TIMEOUT_MS = 5000
export const PRODUCT_PAGE_SIZE = 100
export const PRODUCT_MAX_PAGES = 20

/**
 * A non-2xx SwiftDOSnet response. The status is kept so a 401/403 (auth) can be
 * told apart from a per-location failure: auth is global, so it aborts the whole
 * multi-location report instead of becoming another failed group. On an auth
 * failure `authCode` carries the vendor's v1 code (`AUTH_REQUIRED` /
 * `AUTH_INVALID` / `SCOPE_DENIED`) when the body provided one; the body itself
 * is never echoed — it could contain a secret.
 */
export class SwiftPosHttpError extends Error {
  readonly status: number
  readonly authCode: SwiftPosVendorAuthCode | null

  constructor(status: number, message: string, authCode: SwiftPosVendorAuthCode | null = null) {
    super(message)
    this.name = 'SwiftPosHttpError'
    this.status = status
    this.authCode = authCode
  }
}

/** 401 / 403 from SwiftDOSnet — never specific to one location or terminal. */
export function isSwiftPosAuthFailure(error: unknown): boolean {
  return error instanceof SwiftPosHttpError && (error.status === 401 || error.status === 403)
}

/**
 * The body every admin route returns for a failed vendor call. An auth failure
 * is named plainly (`AUTH FAILED — CHECK THE SWIFTPOS TOKEN`) and flagged so a
 * polling client (dockets) can stop until the operator retries; any other
 * failure keeps the reachability detail. The vendor body is never included.
 */
export function swiftPosFailureResponse(error: unknown): {
  status: number
  body: Record<string, unknown>
} {
  if (isSwiftPosAuthFailure(error)) {
    const authCode = error instanceof SwiftPosHttpError ? error.authCode : null
    return {
      status: 502,
      body: {
        error: SWIFTPOS_AUTH_FAILED_MESSAGE,
        authFailed: true,
        ...(authCode ? { vendorCode: authCode } : {}),
      },
    }
  }
  return {
    status: 502,
    body: {
      error: `COULD NOT REACH SWIFTDOSNET: ${error instanceof Error ? error.message : String(error)}`,
    },
  }
}

/**
 * SwiftDOSnet problem responses (RFC 7807) carry `title` / `detail`; endpoint
 * validation errors (e.g. the covers 400s) use `{ error }`. Auth 401/403 bodies
 * never come through here, so a vendor error body is still never echoed there.
 */
async function problemDetail(res: Response): Promise<string> {
  const text = await res.text().catch(() => '')
  if (!text) return ''
  try {
    const body = JSON.parse(text) as Record<string, unknown>
    const detail = typeof body.detail === 'string' ? body.detail : ''
    const title = typeof body.title === 'string' ? body.title : ''
    const error = typeof body.error === 'string' ? body.error : ''
    return detail || title || error
  } catch {
    return text
  }
}

/**
 * Throw the typed HTTP error. A 401/403 is read only for its v1 auth code — the
 * body is never echoed; any other status keeps the vendor's problem detail.
 */
async function throwHttpError(res: Response): Promise<never> {
  const statusText = `SwiftDOSnet returned ${res.status} ${res.statusText}`.trim()
  if (res.status === 401 || res.status === 403) {
    const body = await res.json().catch(() => null)
    throw new SwiftPosHttpError(res.status, statusText, parseSwiftPosAuthError(res.status, body))
  }
  const detail = await problemDetail(res)
  throw new SwiftPosHttpError(res.status, `${statusText}${detail ? ` — ${detail}` : ''}`)
}

/**
 * One GET with the connection's Bearer header. The token is never in the URL.
 * An optional caller signal (e.g. a paging deadline) is combined with the
 * per-request timeout so either can abort the fetch.
 */
async function getJson(
  value: SwiftPosConnection | string,
  path: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const connection = asSwiftPosConnection(value)
  const base = connection.baseUrl.replace(/\/+$/, '')
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  const res = await fetch(`${base}${path}`, {
    headers: { Accept: 'application/json', ...swiftPosAuthHeaders(connection) },
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    cache: 'no-store',
  })
  if (!res.ok) await throwHttpError(res)
  return res.json()
}

/** SwiftDOSnet's lookup lists (locations/terminals/clerks/medias/print groups). */
export async function fetchLookups(value: SwiftPosConnection | string): Promise<unknown> {
  return getJson(value, '/api/lookups')
}

/**
 * Probe an optional endpoint (`/api/health`, `/api/status`) for the connection
 * check. Never throws: a 404, a non-JSON body or a dead socket means "this
 * endpoint is not available on this build", not "the connection failed" —
 * `/api/lookups` already proved reachability. Short timeout so a hanging
 * endpoint cannot stall the check. A 401 is reported as such (the auth failure
 * still surfaces from `/api/lookups`).
 */
export async function fetchSwiftPosProbe(
  value: SwiftPosConnection | string,
  path: string,
): Promise<SwiftPosProbeResponse> {
  const connection = asSwiftPosConnection(value)
  const base = connection.baseUrl.replace(/\/+$/, '')
  try {
    const res = await fetch(`${base}${path}`, {
      headers: { Accept: 'application/json', ...swiftPosAuthHeaders(connection) },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      cache: 'no-store',
    })
    if (!res.ok) return { httpStatus: res.status, body: null }

    const text = await res.text().catch(() => '')
    if (!text) return { httpStatus: res.status, body: null }
    try {
      return { httpStatus: res.status, body: JSON.parse(text) as unknown }
    } catch {
      // A 200 with HTML (SPA/index fallback) is not a JSON endpoint.
      return { httpStatus: res.status, body: null }
    }
  } catch {
    return { httpStatus: null, body: null }
  }
}

/** The multi-location filter for one sales call (the vendor takes one of each). */
export interface SwiftPosSalesFilter {
  location?: number | null
  terminal?: number | null
  /** Future: repeatable `location` values on a single call. */
  locations?: number[] | null
}

export interface ProductSalesFetch {
  sales: SwiftPosSale[]
  /** The vendor's 1,000-row cap was reached (declared or inferred). */
  truncated: boolean
}

/**
 * Pull per-product sales for an inclusive date range from SwiftDOSnet:
 * GET {base}/api/analytics/sales?groupBy=product&from=&to=.
 * `from` / `to` are `YYYY-MM-DD` strings (SwiftDOSnet parses them local).
 *
 * `location` values are SwiftPOS `Location_Number`s and `terminal` an int; a
 * null/omitted value means ALL. A failed call throws `SwiftPosHttpError` so the
 * caller can tell a per-location failure from an auth failure.
 */
export async function fetchProductSales(
  value: SwiftPosConnection | string,
  from: string,
  to: string,
  filter: SwiftPosSalesFilter = {},
): Promise<ProductSalesFetch> {
  const connection = asSwiftPosConnection(value)
  const base = connection.baseUrl.replace(/\/+$/, '')
  const url = new URL(`${base}/api/analytics/sales`)
  url.searchParams.set('groupBy', 'product')
  url.searchParams.set('from', from)
  url.searchParams.set('to', to)
  if (filter.locations && filter.locations.length > 0) {
    for (const location of filter.locations) url.searchParams.append('location', String(location))
  } else if (filter.location != null) {
    url.searchParams.set('location', String(filter.location))
  }
  if (filter.terminal != null) url.searchParams.set('terminal', String(filter.terminal))

  const res = await fetch(url.toString(), {
    headers: { Accept: 'application/json', ...swiftPosAuthHeaders(connection) },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: 'no-store',
  })
  if (!res.ok) await throwHttpError(res)
  const parsed = parseSalesReportEnvelope(await res.json())
  return { sales: parsed.rows, truncated: parsed.truncated }
}

export interface ProductFetch {
  rows: SwiftPosProduct[]
  total: number
  /** True when the hard page cap was hit before `hasMore` went false. */
  truncated: boolean
}

/**
 * Pull the SwiftPOS product master. `/api/products` pages 100 at a time, so
 * loop while `hasMore` up to a hard cap (20 pages / 2,000 rows) and report
 * truncation rather than shipping an unbounded payload to the browser.
 */
export async function fetchProducts(value: SwiftPosConnection | string): Promise<ProductFetch> {
  const rows: SwiftPosProduct[] = []
  let total = 0
  let truncated = false

  for (let page = 1; page <= PRODUCT_MAX_PAGES; page++) {
    const parsed = parseProducts(
      await getJson(value, `/api/products?page=${page}&top=${PRODUCT_PAGE_SIZE}`),
    )
    rows.push(...parsed.rows)
    // Accumulate rather than take the last page's fallback (parseProducts falls
    // back to the page size when the server omits `total`).
    total = Math.max(total, parsed.total, rows.length)
    if (!parsed.hasMore) break
    if (parsed.rows.length === 0) break
    if (page === PRODUCT_MAX_PAGES) truncated = true
  }

  return { rows, total, truncated }
}

/**
 * Live kitchen dockets (open sales) from SwiftDOSnet. `from` / `to` are
 * unzoned venue-local `yyyy-MM-dd HH:mm` strings; omit `from` for every line.
 */
export async function fetchKitchenDockets(
  value: SwiftPosConnection | string,
  from: string | null,
  to: string,
): Promise<KitchenDocket[]> {
  const params = new URLSearchParams()
  if (from) params.set('from', from)
  if (to) params.set('to', to)
  const query = params.toString()
  const raw = await getJson(
    value,
    `/api/table-tracking/kitchen-dockets${query ? `?${query}` : ''}`,
  )
  return parseKitchenDockets(raw)
}

export interface PaidDocketsFetch {
  rows: KitchenDocket[]
  clearedBefore: string | null
  /** True when the page cap or deadline was hit before `hasMore` went false. */
  truncated: boolean
  pages: number
  total: number
}

export interface PaidDocketsFetchOptions {
  /** Overall paging deadline; on abort, collected rows are returned truncated. */
  signal?: AbortSignal
}

/**
 * Completed table-0 / straight sales from SwiftDOSnet's
 * `GET /api/table-tracking/paid-dockets` (#396). Read-only GET only — never
 * sends `includeCleared` and never calls `/clear` or `/restore`. Pages
 * 100/page up to a bounded cap, dedupes receipts by `transactionKey`, stops
 * paging when a page yields no new receipts (guards a vendor ignoring `page`),
 * and returns collected rows as `truncated` when the optional deadline signal
 * aborts rather than stalling. `from` / `to` are unzoned venue-local
 * `yyyy-MM-dd HH:mm` strings from `paidDocketWindow`.
 */
export async function fetchPaidDockets(
  value: SwiftPosConnection | string,
  from: string,
  to: string,
  options: PaidDocketsFetchOptions = {},
): Promise<PaidDocketsFetch> {
  const rows: KitchenDocket[] = []
  const seen = new Set<string>()
  let clearedBefore: string | null = null
  let truncated = false
  let total = 0
  let pages = 0

  for (let page = 1; page <= PAID_DOCKETS_MAX_PAGES; page++) {
    if (options.signal?.aborted) {
      truncated = true
      break
    }
    const params = new URLSearchParams()
    if (from) params.set('from', from)
    if (to) params.set('to', to)
    params.set('limit', String(PAID_DOCKETS_PAGE_SIZE))
    params.set('page', String(page))
    let parsed: PaidDocketsPage
    try {
      parsed = parsePaidDocketsPage(
        await getJson(
          value,
          `/api/table-tracking/paid-dockets?${params.toString()}`,
          options.signal,
        ),
      )
    } catch (error) {
      // The deadline is best-effort: return what we collected, flagged truncated.
      if (options.signal?.aborted) {
        truncated = true
        break
      }
      throw error
    }
    pages = page
    let newRows = 0
    for (const row of parsed.rows) {
      const key = row.transactionKey?.trim() || String(row.transactionId)
      if (seen.has(key)) continue
      seen.add(key)
      rows.push(row)
      newRows += 1
    }
    total = Math.max(total, parsed.total, rows.length)
    if (parsed.clearedBefore) clearedBefore = parsed.clearedBefore
    if (!parsed.hasMore) break
    if (newRows === 0) break
    if (page === PAID_DOCKETS_MAX_PAGES) truncated = true
  }

  return { rows, clearedBefore, truncated, pages, total }
}

export interface ClerkSalesFetch {
  rows: SwiftPosClerkSale[]
  /** Vendor full-set totals when present (never reconciled against capped rows). */
  totals: SwiftPosClerkSalesTotals | null
  /** The vendor's 1,000-row cap was reached (declared or inferred). */
  truncated: boolean
}

/**
 * Pull per-clerk sales for a date range from SwiftDOSnet (#369):
 * GET {base}/api/analytics/sales?groupBy=clerk&from=&to=.
 * Defaults to ALL locations/terminals; accepts the same filter shape as
 * `fetchProductSales` for later. Throws `SwiftPosHttpError` so auth (401/403)
 * stays distinguishable from an outage.
 */
export async function fetchClerkSales(
  value: SwiftPosConnection | string,
  from: string,
  to: string,
  filter: SwiftPosSalesFilter = {},
): Promise<ClerkSalesFetch> {
  const connection = asSwiftPosConnection(value)
  const params = new URLSearchParams()
  params.set('groupBy', 'clerk')
  params.set('from', from)
  params.set('to', to)
  if (filter.locations && filter.locations.length > 0) {
    for (const location of filter.locations) params.append('location', String(location))
  } else if (filter.location != null) {
    params.set('location', String(filter.location))
  }
  if (filter.terminal != null) params.set('terminal', String(filter.terminal))
  const raw = await getJson(connection, `/api/analytics/sales?${params.toString()}`)
  const parsed = parseClerkSalesReport(raw)
  return { rows: parsed.rows, totals: parsed.totals, truncated: parsed.truncated }
}

export interface GroupedSalesQuery {
  groupBy: string
  from: string
  to: string
  /** Optional single SwiftPOS `Location_Number` filter (#443). */
  location?: number | null
  /**
   * Optional caller-supplied master-group attributed-location map (#552,
   * SwiftDOSnet #92): `masterGroupId:locationNumber,...`. Omitted = unchanged
   * POS-location behaviour. The response echoes `attribution: "mastergroup"`
   * only when applied.
   */
  attribute?: string | null
  /** Opt-in applied-discount breakdown (`?discounts=true`, #671). */
  discounts?: boolean
}

/**
 * Pull a grouped sales report from SwiftDOSnet (#315 / #370):
 * GET {base}/api/analytics/sales?groupBy=<group>&from=&to=.
 * The parser is tolerant (camel/Pascal) and flags a response `groupBy` that
 * does not match the request; the vendor silently falls back to `day` for an
 * unknown group. Throws `SwiftPosHttpError` so auth (401/403) stays
 * distinguishable from an outage. Read-only: nothing is written to the vendor.
 */
export async function fetchGroupedSales(
  value: SwiftPosConnection | string,
  query: GroupedSalesQuery,
): Promise<SwiftPosGroupedSalesReport> {
  const connection = asSwiftPosConnection(value)
  const params = new URLSearchParams()
  params.set('groupBy', query.groupBy)
  params.set('from', query.from)
  params.set('to', query.to)
  if (query.location != null) params.set('location', String(query.location))
  const attribute = typeof query.attribute === 'string' ? query.attribute.trim() : ''
  if (attribute) params.set('attribute', attribute)
  if (query.discounts === true) params.set('discounts', 'true')
  const raw = await getJson(connection, `/api/analytics/sales?${params.toString()}`)
  return parseGroupedSales(raw, query.groupBy)
}

/**
 * Pull the guest covers report from SwiftDOSnet: GET {base}/api/analytics/covers.
 * `query` is already validated by `parseCoversQuery` / `coversQueryError`; the
 * shared builder emits only the scalar filters, groupBy and optional comparison
 * pair. A vendor 400 carries its `{ error }` detail on `SwiftPosHttpError`.
 */
export async function fetchCoversReport(
  value: SwiftPosConnection | string,
  query: CoversQuery,
): Promise<CoversReport> {
  const connection = asSwiftPosConnection(value)
  const base = connection.baseUrl.replace(/\/+$/, '')
  const params = buildCoversQueryParams(query)
  const res = await fetch(`${base}/api/analytics/covers?${params.toString()}`, {
    headers: { Accept: 'application/json', ...swiftPosAuthHeaders(connection) },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: 'no-store',
  })
  if (!res.ok) await throwHttpError(res)
  return parseCoversReport(await res.json())
}

/**
 * SwiftPOS staff time clocks (#397) from SwiftDOSnet's contract endpoint
 * `GET /api/timeclock?from=&to=` (Smartcile/SwiftDOSnet#64): live Touch open
 * clocks + committed main-DB rows in the inclusive `YYYY-MM-DD` range. The
 * parser is tolerant (camel/Pascal, missing fields); read-only GET. Throws
 * `SwiftPosHttpError` so a 401/403 stays distinguishable and a missing endpoint
 * (404 on an older build) fails soft at the route.
 */
export async function fetchTimeClock(
  value: SwiftPosConnection | string,
  from: string,
  to: string,
): Promise<SwiftPosTimeClockReport> {
  const connection = asSwiftPosConnection(value)
  const params = new URLSearchParams()
  if (from) params.set('from', from)
  if (to) params.set('to', to)
  const query = params.toString()
  const raw = await getJson(connection, `/api/timeclock${query ? `?${query}` : ''}`)
  return parseTimeClockReport(raw)
}

/**
 * Read-only SwiftPOS members (#540 Phase 1): `GET /api/members`. Follows the
 * shared connection/auth/timeout/getJson stack; the parser is tolerant
 * (camel/Pascal, optional fields) and strips PII. Throws `SwiftPosHttpError`
 * so auth (401/403) stays distinguishable from an outage/404, and
 * `SyntaxError` on an unrecognised 200 shape (never cached as empty). Nothing
 * is written to SwiftPOS.
 */
export async function fetchMembersPayload(
  value: SwiftPosConnection | string,
): Promise<ParsedSwiftPosMembers> {
  const raw = await getJson(value, '/api/members')
  return parseSwiftPosMembersPayload(raw)
}

/** Member rows only (see `fetchMembersPayload` for field-presence metadata). */
export async function fetchMembers(
  value: SwiftPosConnection | string,
): Promise<SwiftPosMember[]> {
  return (await fetchMembersPayload(value)).members
}

/**
 * SwiftPOS print-group details (#630, contract §5.12, SwiftDOSnet #103):
 * `GET /api/print-groups`. Read-only; tolerant parser. Throws
 * `SwiftPosHttpError` so a 404 on an older build can fall back to
 * lookups/products and auth failures stay distinguishable.
 */
export async function fetchPrintGroupDetails(
  value: SwiftPosConnection | string,
): Promise<SwiftPosPrintGroupDetails> {
  const raw = await getJson(value, '/api/print-groups')
  return parsePrintGroupsResponse(raw)
}

/**
 * SwiftPOS promotion / discount / happy-hour rule definitions (#671, contract
 * §5.13, SwiftDOSnet #107/#108/#110): `GET /api/promotions`. Live-only and
 * read-only; follows the shared connection/auth/timeout/getJson stack. Throws
 * `SwiftPosHttpError` so a 404 (older build) stays distinguishable from auth
 * (401/403) and a store failure (500). Nothing is written to SwiftPOS.
 */
export async function fetchPromotions(
  value: SwiftPosConnection | string,
): Promise<ParsedSwiftPosPromotions> {
  const raw = await getJson(value, '/api/promotions')
  return parsePromotionsPayload(raw)
}

/**
 * Product filter lists (#630 fallback): `GET /api/product-filters`. GUI
 * endpoint — may be missing on older builds; caller treats failures soft.
 */
export async function fetchProductFilters(
  value: SwiftPosConnection | string,
): Promise<SwiftPosProductFilterLists> {
  const raw = await getJson(value, '/api/product-filters')
  return parseProductFilters(raw)
}

/**
 * SwiftPOS member type/status lookup labels (#550, paired
 * Smartcile/SwiftDOSnet#90): `GET /api/members/types`. Follows the shared
 * connection/auth/timeout/getJson stack; the parser is tolerant and bounds
 * labels. Throws `SwiftPosHttpError` so a 404 (older build) stays
 * distinguishable from auth (401/403) and an outage. Nothing is written to
 * SwiftPOS.
 */
export async function fetchMemberTypes(
  value: SwiftPosConnection | string,
): Promise<SwiftPosMemberLookups> {
  const raw = await getJson(value, '/api/members/types')
  return parseSwiftPosMemberLookups(raw)
}

export interface GiftCardActivityQuery {
  /** Local wall-clock unqualified `YYYY-MM-DDTHH:mm:ss` (contract §9). */
  from?: string | null
  to?: string | null
  location?: number | null
  member?: number | null
  memberType?: number | null
  /** Exact InventoryCode list; never send an empty list (vendor 400). */
  product?: readonly string[] | null
  /** Single numeric master-group id (receipt-level AND with other filters). */
  masterGroup?: number | string | null
  /** MediaType list; never send an empty list (vendor 400). */
  media?: readonly (string | number)[] | null
  cursor?: string | null
  limit?: number | null
}

/**
 * Read-only SwiftPOS gift-card activity (#568 Phase 3, #595):
 * `GET /api/gift-card-activity` (contract §5.11). Sends only GETs — nothing is
 * ever written to SwiftDOSnet. `from`/`to` are unqualified venue-local
 * wall-clock values; `product`/`media` are omitted when empty (the vendor
 * rejects an empty entry with 400). The HTTP status is checked before parse;
 * 404 means an older build without the endpoint, 403 token scope, 401 auth and
 * 500 store failure all throw `SwiftPosHttpError`. Response bodies are never
 * logged or echoed.
 */
export async function fetchGiftCardActivity(
  value: SwiftPosConnection | string,
  query: GiftCardActivityQuery = {},
): Promise<GiftCardActivityPage> {
  const connection = asSwiftPosConnection(value)
  const params = new URLSearchParams()
  const from = typeof query.from === 'string' ? query.from.trim() : ''
  const to = typeof query.to === 'string' ? query.to.trim() : ''
  if (from) params.set('from', from)
  if (to) params.set('to', to)
  if (query.location !== undefined && query.location !== null && Number.isInteger(query.location)) {
    params.set('location', String(query.location))
  }
  if (query.member !== undefined && query.member !== null && Number.isInteger(query.member)) {
    params.set('member', String(query.member))
  }
  if (
    query.memberType !== undefined &&
    query.memberType !== null &&
    Number.isInteger(query.memberType)
  ) {
    params.set('memberType', String(query.memberType))
  }
  const product = (query.product ?? [])
    .map((code) => String(code ?? '').trim())
    .filter(Boolean)
  if (product.length > 0) params.set('product', product.join(','))
  const masterGroup =
    typeof query.masterGroup === 'number'
      ? Number.isInteger(query.masterGroup)
        ? String(query.masterGroup)
        : ''
      : typeof query.masterGroup === 'string'
        ? query.masterGroup.trim()
        : ''
  if (masterGroup && /^\d+$/.test(masterGroup)) params.set('masterGroup', masterGroup)
  const media = (query.media ?? [])
    .map((entry) => String(entry ?? '').trim())
    .filter(Boolean)
  if (media.length > 0) params.set('media', media.join(','))
  const cursor = typeof query.cursor === 'string' ? query.cursor.trim() : ''
  if (cursor) params.set('cursor', cursor)
  const rawLimit =
    typeof query.limit === 'number' && Number.isFinite(query.limit)
      ? Math.floor(query.limit)
      : GIFT_CARD_ACTIVITY_DEFAULT_LIMIT
  const limit = Math.min(
    GIFT_CARD_ACTIVITY_LIMIT_MAX,
    Math.max(1, rawLimit > 0 ? rawLimit : GIFT_CARD_ACTIVITY_DEFAULT_LIMIT),
  )
  params.set('limit', String(limit))
  const raw = await getJson(connection, `/api/gift-card-activity?${params.toString()}`)
  return parseGiftCardActivityPage(raw)
}
