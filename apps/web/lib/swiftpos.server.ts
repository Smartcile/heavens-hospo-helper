// Server half of the SwiftPOS feed: the HTTP call to SwiftDOSnet. The parsing +
// matching is pure (lib/swiftpos*.ts) so it unit-tests without a network.
// Prisma/network — never import from a client component.

import { parseSalesReportEnvelope, type SwiftPosSale } from '@/lib/swiftpos'
import { parseProducts, type SwiftPosProduct } from '@/lib/swiftpos-products'
import { parseKitchenDockets, type KitchenDocket } from '@/lib/swiftpos-dockets'
import type { SwiftPosProbeResponse } from '@/lib/swiftpos-connection'

const TIMEOUT_MS = 15000
/** Optional health/status probes must not stall the check. */
const PROBE_TIMEOUT_MS = 5000
export const PRODUCT_PAGE_SIZE = 100
export const PRODUCT_MAX_PAGES = 20

/**
 * A non-2xx SwiftDOSnet response. The status is kept so a 401/403 (auth) can be
 * told apart from a per-location failure: auth is global, so it aborts the whole
 * multi-location report instead of becoming another failed group.
 */
export class SwiftPosHttpError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'SwiftPosHttpError'
    this.status = status
  }
}

/** 401 / 403 from SwiftDOSnet — never specific to one location or terminal. */
export function isSwiftPosAuthFailure(error: unknown): boolean {
  return error instanceof SwiftPosHttpError && (error.status === 401 || error.status === 403)
}

/** SwiftDOSnet problem responses (RFC 7807) carry `title` / `detail`. */
async function problemDetail(res: Response): Promise<string> {
  const text = await res.text().catch(() => '')
  if (!text) return ''
  try {
    const body = JSON.parse(text) as Record<string, unknown>
    const detail = typeof body.detail === 'string' ? body.detail : ''
    const title = typeof body.title === 'string' ? body.title : ''
    return detail || title
  } catch {
    return text
  }
}

async function getJson(baseUrl: string, path: string): Promise<unknown> {
  const base = baseUrl.replace(/\/+$/, '')
  const res = await fetch(`${base}${path}`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: 'no-store',
  })
  if (!res.ok) {
    const detail = await problemDetail(res)
    throw new SwiftPosHttpError(
      res.status,
      `SwiftDOSnet returned ${res.status} ${res.statusText}${detail ? ` — ${detail}` : ''}`,
    )
  }
  return res.json()
}

/** SwiftDOSnet's lookup lists (locations/terminals/clerks/medias/print groups). */
export async function fetchLookups(baseUrl: string): Promise<unknown> {
  return getJson(baseUrl, '/api/lookups')
}

/**
 * Probe an optional endpoint (`/api/health`, `/api/status`) for the connection
 * check. Never throws: a 404, a non-JSON body or a dead socket means "this
 * endpoint is not available on this build", not "the connection failed" —
 * `/api/lookups` already proved reachability. Short timeout so a hanging
 * endpoint cannot stall the check.
 */
export async function fetchSwiftPosProbe(
  baseUrl: string,
  path: string,
): Promise<SwiftPosProbeResponse> {
  const base = baseUrl.replace(/\/+$/, '')
  try {
    const res = await fetch(`${base}${path}`, {
      headers: { Accept: 'application/json' },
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
  baseUrl: string,
  from: string,
  to: string,
  filter: SwiftPosSalesFilter = {},
): Promise<ProductSalesFetch> {
  const base = baseUrl.replace(/\/+$/, '')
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
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: 'no-store',
  })
  if (!res.ok) {
    const detail = await problemDetail(res)
    throw new SwiftPosHttpError(
      res.status,
      `SwiftDOSnet returned ${res.status} ${res.statusText}${detail ? ` — ${detail}` : ''}`,
    )
  }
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
export async function fetchProducts(baseUrl: string): Promise<ProductFetch> {
  const rows: SwiftPosProduct[] = []
  let total = 0
  let truncated = false

  for (let page = 1; page <= PRODUCT_MAX_PAGES; page++) {
    const parsed = parseProducts(
      await getJson(baseUrl, `/api/products?page=${page}&top=${PRODUCT_PAGE_SIZE}`),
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
  baseUrl: string,
  from: string | null,
  to: string,
): Promise<KitchenDocket[]> {
  const params = new URLSearchParams()
  if (from) params.set('from', from)
  if (to) params.set('to', to)
  const query = params.toString()
  const raw = await getJson(
    baseUrl,
    `/api/table-tracking/kitchen-dockets${query ? `?${query}` : ''}`,
  )
  return parseKitchenDockets(raw)
}
