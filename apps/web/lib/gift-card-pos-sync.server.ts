// SwiftPOS gift-card activity sync engine (#568 Phase 3, #595).
//
// Reads SwiftDOSnet's read-only `GET /api/gift-card-activity` feed (contract
// §5.11), classifies raw receipts with the pure planner
// (`lib/gift-card-pos-activity.ts`) and writes the result into the HHH
// gift-card ledger (GiftCardPosEvent), card balances/history and run audit.
// Nothing is ever written to SwiftPOS/WooCommerce (GET-only vendor calls).
//
// Idempotency: `@@unique([venueId, externalKey])` on the ledger plus an
// optimistic conditional card update (`status`/`amount`/`redeemedAmount`)
// inside the same transaction as the ledger row and history append — replays
// skip, a racing manual redemption / second instance becomes CONFLICT instead
// of double-applying.
//
// Concurrency: one per-venue claim in `GiftCardPosSyncState` (conditional
// `updateMany` on `runningSince` null/stale, mirroring SwiftPosSalesRun),
// released in `finally`. Cursors advance only after a stream pages cleanly;
// page cap persists the cursor so the next run continues. A 48 h overlapping
// `from` window catches backdated inserts that a pure cursor would miss.
//
// Prisma/network — never import from a client component.

import { randomUUID } from 'node:crypto'
import { prisma, Prisma } from '@hospo-ops/db'
import {
  SwiftPosHttpError,
  fetchGiftCardActivity,
  fetchProducts,
  isSwiftPosAuthFailure,
  type GiftCardActivityQuery,
} from '@/lib/swiftpos.server'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import { SWIFTPOS_AUTH_FAILED_MESSAGE, type SwiftPosConnection } from '@/lib/swiftpos-connection'
import {
  GIFT_CARD_MAPPING_SELECT,
  fetchSwiftPosMembers,
  giftCardPosLinkMapping,
} from '@/lib/swiftpos-members.server'
import { GIFT_CARD_GROUP_SLUG } from '@/lib/customer-groups'
import { isGiftCardMember } from '@/lib/swiftpos-members'
import { resolveSwiftPosSalesPullTime } from '@/lib/swiftpos-trading-day'
import {
  normaliseSwiftPosGiftCardConfig,
  type SwiftPosGiftCardConfig,
} from '@/lib/swiftpos-gift-cards'
import { appendHistoryEvent, type GiftCardHistoryEvent } from '@/lib/gift-card-history'
import { syncGiftCardMembership } from '@/lib/customer-memberships.server'
import { codeKey } from '@/lib/swiftpos-products'
import {
  GIFT_CARD_ACTIVITY_PAGE_CAP,
  GIFT_CARD_ACTIVITY_PAGE_SIZE,
  activityLocalDateKey,
  activityWallClockToUtc,
  classifyGiftCardActivityRow,
  planGiftCardPosEvents,
  resolveGiftCardActivityWindow,
  type ClassifiedGiftCardPosEvent,
  type GiftCardActivityWindow,
  type GiftCardPosDriftRow,
  type GiftCardPosEventView,
  type GiftCardPosPlan,
  type GiftCardPosPreview,
  type GiftCardPosPreviewSample,
  type GiftCardPosSyncRunStatus,
  type GiftCardPosSyncRunSummary,
  type GiftCardPosSyncRunView,
  type GiftCardPosSyncStatus,
  type GiftCardPosUnmappedFinaliser,
  type RawGiftCardActivityRow,
} from '@/lib/gift-card-pos-activity'

export type {
  GiftCardPosEventView,
  GiftCardPosPreview,
  GiftCardPosPreviewSample,
  GiftCardPosSyncRunStatus,
  GiftCardPosSyncRunSummary,
  GiftCardPosSyncRunView,
  GiftCardPosSyncStatus,
} from '@/lib/gift-card-pos-activity'

// ── Constants & types ────────────────────────────────────────────────────

export const GIFT_CARD_POS_SYNC_STALE_MINUTES = 30
export const GIFT_CARD_POS_SYNC_RECENT_RUNS = 10
export const GIFT_CARD_POS_SYNC_RECENT_EVENTS = 50
export const GIFT_CARD_POS_PREVIEW_SAMPLE = 25

export type GiftCardPosSyncTrigger = 'MANUAL' | 'CRON'

const SYNC_VENUE_SELECT = {
  ...SWIFTPOS_CONSUMER_SELECT,
  swiftPosGiftCardConfig: true,
  swiftPosLocationIds: true,
} as const

const RUN_SELECT = {
  id: true,
  venueId: true,
  trigger: true,
  status: true,
  fetchedRows: true,
  eventsTotal: true,
  applied: true,
  skipped: true,
  conflicts: true,
  unmapped: true,
  pages: true,
  calls: true,
  windowFrom: true,
  windowTo: true,
  purchaseCursorBefore: true,
  purchaseCursorAfter: true,
  redemptionCursorBefore: true,
  redemptionCursorAfter: true,
  error: true,
  triggeredById: true,
  triggeredByName: true,
  summary: true,
  durationMs: true,
  startedAt: true,
  finishedAt: true,
  createdAt: true,
} as const

const CARD_SELECT = {
  id: true,
  number: true,
  status: true,
  amount: true,
  redeemedAmount: true,
  redeemedAt: true,
  issuedAt: true,
  expiresAt: true,
  swiftPosMemberNumber: true,
  swiftPosReconciledAt: true,
  swiftPosPointsBalance: true,
  swiftPosBalanceSyncedAt: true,
  wooOrderId: true,
  history: true,
} as const

interface RunRowLike {
  id: string
  venueId: string
  trigger: string
  status: string
  fetchedRows?: number | null
  eventsTotal?: number | null
  applied?: number | null
  skipped?: number | null
  conflicts?: number | null
  unmapped?: number | null
  pages?: number | null
  calls?: number | null
  windowFrom?: Date | null
  windowTo?: Date | null
  purchaseCursorBefore?: string | null
  purchaseCursorAfter?: string | null
  redemptionCursorBefore?: string | null
  redemptionCursorAfter?: string | null
  error?: string | null
  triggeredById?: string | null
  triggeredByName?: string | null
  summary?: unknown
  durationMs?: number | null
  startedAt: Date
  finishedAt?: Date | null
}

function isEmptySummary(value: unknown): boolean {
  return !value || typeof value !== 'object' || Array.isArray(value)
}

function parseRunSummary(value: unknown): GiftCardPosSyncRunSummary | null {
  if (isEmptySummary(value)) return null
  const o = value as Record<string, unknown>
  return {
    unmapped: Array.isArray(o.unmapped) ? (o.unmapped as GiftCardPosUnmappedFinaliser[]) : [],
    drift: Array.isArray(o.drift) ? (o.drift as GiftCardPosDriftRow[]) : [],
    warnings: Array.isArray(o.warnings) ? (o.warnings as string[]) : [],
    duplicates: typeof o.duplicates === 'number' ? o.duplicates : 0,
    membersWarning: typeof o.membersWarning === 'string' ? o.membersWarning : null,
    streamErrors: Array.isArray(o.streamErrors) ? (o.streamErrors as string[]) : [],
    purchasePages: typeof o.purchasePages === 'number' ? o.purchasePages : 0,
    purchaseCalls: typeof o.purchaseCalls === 'number' ? o.purchaseCalls : 0,
    purchaseCapReached: o.purchaseCapReached === true,
    redemptionPages: typeof o.redemptionPages === 'number' ? o.redemptionPages : 0,
    redemptionCalls: typeof o.redemptionCalls === 'number' ? o.redemptionCalls : 0,
    redemptionCapReached: o.redemptionCapReached === true,
  }
}

export function giftCardPosRunView(row: RunRowLike): GiftCardPosSyncRunView {
  return {
    id: row.id,
    venueId: row.venueId,
    trigger: row.trigger,
    status: row.status as GiftCardPosSyncRunStatus,
    fetchedRows: row.fetchedRows ?? 0,
    eventsTotal: row.eventsTotal ?? 0,
    applied: row.applied ?? 0,
    skipped: row.skipped ?? 0,
    conflicts: row.conflicts ?? 0,
    unmapped: row.unmapped ?? 0,
    pages: row.pages ?? 0,
    calls: row.calls ?? 0,
    windowFrom: row.windowFrom ? row.windowFrom.toISOString() : null,
    windowTo: row.windowTo ? row.windowTo.toISOString() : null,
    purchaseCursorBefore: row.purchaseCursorBefore ?? null,
    purchaseCursorAfter: row.purchaseCursorAfter ?? null,
    redemptionCursorBefore: row.redemptionCursorBefore ?? null,
    redemptionCursorAfter: row.redemptionCursorAfter ?? null,
    error: row.error ?? null,
    triggeredById: row.triggeredById ?? null,
    triggeredByName: row.triggeredByName ?? null,
    summary: parseRunSummary(row.summary),
    durationMs: row.durationMs ?? null,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
  }
}

export interface GiftCardPosConfigReadiness {
  enabled: boolean
  hasPurchase: boolean
  hasRedemption: boolean
  ready: boolean
  reason: string | null
  state: 'DISABLED' | 'CONFIG_INCOMPLETE' | 'READY'
}

/** Whether the venue mapping is complete enough to run a sync. */
export function giftCardPosConfigReadiness(
  config: SwiftPosGiftCardConfig,
): GiftCardPosConfigReadiness {
  const enabled = config.enabled === true
  const hasPurchase =
    config.purchaseProductCodes.length > 0 || config.purchaseMasterGroups.length > 0
  const hasRedemption = config.redemptionMediaIds.length > 0
  if (!enabled) {
    return {
      enabled,
      hasPurchase,
      hasRedemption,
      ready: false,
      state: 'DISABLED',
      reason: 'SWIFT POS GIFT-CARD ACTIVITY SYNC IS DISABLED — ENABLE IT IN SETTINGS → SWIFT POS → GIFT CARDS',
    }
  }
  if (!hasPurchase && !hasRedemption) {
    return {
      enabled,
      hasPurchase,
      hasRedemption,
      ready: false,
      state: 'CONFIG_INCOMPLETE',
      reason: 'GIFT-CARD MAPPING IS EMPTY — MAP PURCHASE PRODUCTS/GROUPS AND REDEMPTION FINALISERS IN SETTINGS → SWIFT POS → GIFT CARDS',
    }
  }
  if (!hasPurchase) {
    return {
      enabled,
      hasPurchase,
      hasRedemption,
      ready: false,
      state: 'CONFIG_INCOMPLETE',
      reason: 'NO GIFT-CARD PURCHASE PRODUCTS OR MASTER GROUPS MAPPED — COMPLETE SETTINGS → SWIFT POS → GIFT CARDS',
    }
  }
  if (!hasRedemption) {
    return {
      enabled,
      hasPurchase,
      hasRedemption,
      ready: false,
      state: 'CONFIG_INCOMPLETE',
      reason: 'NO REDEMPTION FINALISERS MAPPED — COMPLETE SETTINGS → SWIFT POS → GIFT CARDS',
    }
  }
  return { enabled, hasPurchase, hasRedemption, ready: true, state: 'READY', reason: null }
}

interface SyncContext {
  venueId: string
  venueName: string
  timezone: string
  config: SwiftPosGiftCardConfig
  connection: SwiftPosConnection
  fingerprint: string
  build: string | null
  locations: number[]
  /** Sales pull time used by the daily scheduler gate (resolved config). */
  salesPullTime: string
}

export interface SyncFailure {
  ok: false
  status: number
  state: string
  error: string
  authFailed?: boolean
  vendorCode?: string
  build?: string
  run?: GiftCardPosSyncRunView | null
}

type ContextResult = { ok: true; context: SyncContext } | SyncFailure

interface ErrorInfo {
  status: number
  state: string
  error: string
  authFailed?: boolean
  vendorCode?: string
  build?: string
}

function truncateError(value: string): string {
  const text = value
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return 'GIFT-CARD ACTIVITY SYNC FAILED'
  return text.length > 500 ? `${text.slice(0, 497).trimEnd()}...` : text
}

/** Map vendor/network failures to honest state + message (no vendor body). */
export function giftCardActivityError(
  error: unknown,
  build?: string | null,
): ErrorInfo {
  const buildSuffix = build ? ` — BUILD ${build}` : ''
  if (error instanceof SwiftPosHttpError) {
    if (error.status === 404) {
      return {
        status: 404,
        state: 'NOT_AVAILABLE',
        error: `SWIFT POS GIFT-CARD ACTIVITY IS NOT AVAILABLE ON THIS SWIFTDOSNET BUILD${buildSuffix} — UPDATE SWIFTDOSNET`,
        ...(build ? { build } : {}),
      }
    }
    if (isSwiftPosAuthFailure(error)) {
      return {
        status: 502,
        state: 'AUTH_FAILED',
        error: SWIFTPOS_AUTH_FAILED_MESSAGE,
        authFailed: true,
        ...(error.authCode ? { vendorCode: error.authCode } : {}),
      }
    }
    if (error.status === 500) {
      return {
        status: 502,
        state: 'STORE_FAILED',
        error: 'SWIFT POS STORE FAILED — CHECK SWIFTDOSNET /api/health',
      }
    }
    if (error.status === 400) {
      return {
        status: 502,
        state: 'BAD_REQUEST',
        error: 'SWIFT POS REJECTED THE GIFT-CARD ACTIVITY QUERY',
      }
    }
    return {
      status: 502,
      state: 'UNAVAILABLE',
      error: `SWIFTDOSNET RETURNED ${error.status}`,
    }
  }
  if (error instanceof SyntaxError) {
    return {
      status: 502,
      state: 'INVALID_RESPONSE',
      error: 'SWIFTDOSNET RETURNED AN INVALID GIFT-CARD ACTIVITY RESPONSE',
    }
  }
  return { status: 502, state: 'UNAVAILABLE', error: 'COULD NOT REACH SWIFTDOSNET' }
}

function isUniqueViolation(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: unknown }).code === 'P2002',
  )
}

function parseLocations(raw: unknown): number[] {
  if (!Array.isArray(raw)) return []
  const out: number[] = []
  for (const entry of raw) {
    const n = typeof entry === 'number' ? entry : Number(String(entry ?? '').trim())
    if (Number.isInteger(n) && n > 0 && !out.includes(n)) out.push(n)
  }
  return out
}

async function resolveSyncContext(venueId: string): Promise<ContextResult> {
  const venue = await prisma.venue.findFirst({
    where: { id: venueId, deletedAt: null },
    select: SYNC_VENUE_SELECT,
  })
  if (!venue) return { ok: false, status: 404, state: 'NOT_FOUND', error: 'Venue not found' }

  const config = normaliseSwiftPosGiftCardConfig(venue.swiftPosGiftCardConfig)
  const readiness = giftCardPosConfigReadiness(config)
  if (!readiness.ready) {
    return { ok: false, status: 409, state: readiness.state, error: readiness.reason ?? 'GIFT-CARD SYNC NOT READY' }
  }

  const resolved = await resolveSwiftPosVenue(venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  if (!resolved.ok) {
    return {
      ok: false,
      status: resolved.status === 404 ? 404 : 409,
      state: 'ERROR',
      error: resolved.error,
    }
  }
  const connection = resolved.context.connection
  if (!connection || !resolved.context.baseUrl) {
    return {
      ok: false,
      status: 409,
      state: 'NOT_CONNECTED',
      error: 'SWIFT POS NOT CONNECTED — SET THE SWIFTDOSNET URL IN SETTINGS → SWIFT POS',
    }
  }

  const identity = await resolveSwiftPosIdentity(connection)
  if (!identity.canProceed) {
    const authRequired = identity.status === 'AUTH_REQUIRED'
    return {
      ok: false,
      status: 409,
      state: authRequired ? 'AUTH_FAILED' : 'IDENTITY_BLOCKED',
      error: identity.message,
      ...(authRequired ? { authFailed: true } : {}),
      ...(identity.build ? { build: identity.build } : {}),
    }
  }

  return {
    ok: true,
    context: {
      venueId,
      venueName: venue.name ?? venueId,
      timezone: venue.timezone?.trim() || 'Pacific/Auckland',
      config,
      connection,
      fingerprint: resolved.context.fingerprint,
      build: identity.build ?? null,
      locations: parseLocations(venue.swiftPosLocationIds),
      salesPullTime: resolved.context.config.salesPullTime,
    },
  }
}

// ── Lock ─────────────────────────────────────────────────────────────────

function staleCutoff(now: Date): Date {
  return new Date(now.getTime() - GIFT_CARD_POS_SYNC_STALE_MINUTES * 60_000)
}

async function claimSyncLock(
  venueId: string,
  trigger: GiftCardPosSyncTrigger,
  now: Date,
): Promise<{ ok: true; token: string } | { ok: false; reason: string }> {
  try {
    await prisma.giftCardPosSyncState.create({ data: { venueId }, select: { id: true } })
  } catch (error) {
    if (!isUniqueViolation(error)) throw error
  }
  const token = randomUUID()
  const claimed = await prisma.giftCardPosSyncState.updateMany({
    where: {
      venueId,
      OR: [{ runningSince: null }, { runningSince: { lt: staleCutoff(now) } }],
    },
    data: { runningSince: now, runningToken: token, runningTrigger: trigger },
  })
  if (claimed.count !== 1) {
    return { ok: false, reason: 'GIFT-CARD ACTIVITY SYNC IS ALREADY RUNNING' }
  }
  return { ok: true, token }
}

async function releaseSyncLock(venueId: string, token: string): Promise<void> {
  try {
    await prisma.giftCardPosSyncState.updateMany({
      where: { venueId, runningToken: token },
      data: { runningSince: null, runningToken: null, runningTrigger: null },
    })
  } catch (error) {
    console.error('gift-card activity sync lock release failed (non-blocking):', error)
  }
}

async function persistState(
  venueId: string,
  token: string,
  data: Record<string, unknown>,
): Promise<void> {
  try {
    await prisma.giftCardPosSyncState.updateMany({
      where: { venueId, runningToken: token },
      data,
    })
  } catch (error) {
    console.error('gift-card activity sync state update failed (non-blocking):', error)
  }
}

// ── Stream fetch ─────────────────────────────────────────────────────────

interface PageLoopResult {
  rows: RawGiftCardActivityRow[]
  pages: number
  calls: number
  lastCursor: string | null
  capped: boolean
  error: ErrorInfo | null
}

function streamFilter(
  config: SwiftPosGiftCardConfig,
  stream: 'PURCHASE' | 'REDEMPTION',
  locations: readonly number[],
  productCodes: readonly string[] | null = null,
): Partial<GiftCardActivityQuery> {
  const filter: Partial<GiftCardActivityQuery> = {}
  if (locations.length === 1) filter.location = locations[0]
  if (stream === 'PURCHASE') {
    // Contract §5.11 filters are receipt-level AND: a receipt only needs to
    // contain each filtered value somewhere, so `product` and `masterGroup`
    // must never be combined. When product codes are mapped we send the exact
    // InventoryCode casing resolved from /api/products only if master groups
    // are NOT also mapped; when both sides are mapped (or a code cannot be
    // resolved) the narrow filter is omitted and the local classifier still
    // applies the OR rules. A single numeric master group is the fallback
    // filter only when no product codes are configured.
    if (config.purchaseProductCodes.length > 0) {
      if (
        config.purchaseMasterGroups.length === 0 &&
        productCodes !== null &&
        productCodes.length > 0
      ) {
        filter.product = productCodes
      }
    } else if (
      config.purchaseMasterGroups.length === 1 &&
      /^\d+$/.test(config.purchaseMasterGroups[0])
    ) {
      filter.masterGroup = config.purchaseMasterGroups[0]
    }
  } else if (config.redemptionMediaIds.length > 0) {
    filter.media = config.redemptionMediaIds
  }
  return filter
}

interface ResolvedPurchaseProductFilter {
  /**
   * Exact InventoryCode casing from `/api/products` when safe to send as the
   * vendor `product` filter; null means omit that narrow filter.
   */
  productCodes: string[] | null
  warning: string | null
}

/**
 * Resolve the configured (uppercased by Phase 2 canonicalisation) purchase
 * product codes against the cached SwiftPOS product master so the vendor
 * `product` filter keeps the real InventoryCode casing (contract §5.11: the
 * `postgres` source matches `product` case-sensitively). If any code cannot be
 * resolved, or master groups are also mapped (receipt-level AND would exclude
 * master-group-only receipts), the filter is omitted safely and the local
 * classifier still filters. Read-only `GET /api/products`.
 */
async function resolvePurchaseProductCodes(
  context: SyncContext,
): Promise<ResolvedPurchaseProductFilter> {
  const configured = context.config.purchaseProductCodes
  if (configured.length === 0) return { productCodes: null, warning: null }
  if (context.config.purchaseMasterGroups.length > 0) {
    return {
      productCodes: null,
      warning:
        'PRODUCT FILTER OMITTED — MASTER GROUPS ALSO MAPPED (RECEIPT-LEVEL FILTERS ARE AND); LOCAL CLASSIFIER STILL FILTERS',
    }
  }
  try {
    const fetched = await fetchProducts(context.connection)
    const exactByKey = new Map<string, string>()
    for (const row of fetched.rows) {
      const raw = typeof row.inventoryCode === 'string' ? row.inventoryCode.trim() : ''
      if (!raw) continue
      const key = codeKey(raw)
      if (!exactByKey.has(key)) exactByKey.set(key, raw)
    }
    const exact: string[] = []
    const missing: string[] = []
    for (const code of configured) {
      const raw = exactByKey.get(codeKey(code))
      if (raw) {
        if (!exact.includes(raw)) exact.push(raw)
      } else {
        missing.push(code)
      }
    }
    if (exact.length === 0 || missing.length > 0) {
      return {
        productCodes: null,
        warning: `PRODUCT FILTER OMITTED — COULD NOT RESOLVE EXACT SWIFTPOS CODE CASING (${missing.join(', ') || configured.join(', ')})`,
      }
    }
    return { productCodes: exact, warning: null }
  } catch {
    return {
      productCodes: null,
      warning:
        'PRODUCT FILTER OMITTED — SWIFTPOS PRODUCT MASTER UNAVAILABLE; LOCAL CLASSIFIER STILL FILTERS',
    }
  }
}

interface StreamFetchResult {
  stream: 'PURCHASE' | 'REDEMPTION'
  rows: RawGiftCardActivityRow[]
  cursorBefore: string | null
  cursorAfter: string | null
  pages: number
  calls: number
  pageCapReached: boolean
  /** Forward pass completed cleanly (safe to persist cursorAfter). */
  forwardClean: boolean
  error: ErrorInfo | null
}

async function pageThrough(
  connection: SwiftPosConnection,
  baseFilter: Partial<GiftCardActivityQuery>,
  args: {
    startCursor: string | null
    from: string | null
    to: string | null
    maxPages: number
    build?: string | null
  },
): Promise<PageLoopResult> {
  const rows: RawGiftCardActivityRow[] = []
  let pages = 0
  let calls = 0
  let cursor = args.startCursor
  let lastCursor = args.startCursor
  let capped = false
  let error: ErrorInfo | null = null

  while (true) {
    const query: GiftCardActivityQuery = {
      ...baseFilter,
      limit: GIFT_CARD_ACTIVITY_PAGE_SIZE,
    }
    if (args.from) query.from = args.from
    if (args.to) query.to = args.to
    if (cursor) query.cursor = cursor
    let page
    try {
      page = await fetchGiftCardActivity(connection, query)
      calls += 1
    } catch (e) {
      calls += 1
      error = giftCardActivityError(e, args.build)
      break
    }
    pages += 1
    rows.push(...page.rows)
    const next = page.nextCursor
    if (page.hasMore) {
      if (!next || next === cursor || page.rows.length === 0) {
        // A stuck cursor / no-progress page must stop instead of looping or
        // looking like a clean completion (the stream is marked failed).
        error = {
          status: 502,
          state: 'STUCK_CURSOR',
          error: 'SWIFTDOSNET RETURNED A STUCK GIFT-CARD ACTIVITY CURSOR',
        }
        break
      }
      cursor = next
      lastCursor = next
      if (pages >= args.maxPages) {
        capped = true
        break
      }
      continue
    }
    // Only advance the cursor when the page succeeded and supplied nextCursor.
    if (next) lastCursor = next
    break
  }
  return { rows, pages, calls, lastCursor, capped, error }
}

async function fetchActivityStream(args: {
  connection: SwiftPosConnection
  config: SwiftPosGiftCardConfig
  locations: readonly number[]
  stream: 'PURCHASE' | 'REDEMPTION'
  cursor: string | null
  window: GiftCardActivityWindow
  build?: string | null
  productCodes?: readonly string[] | null
}): Promise<StreamFetchResult> {
  const baseFilter = streamFilter(
    args.config,
    args.stream,
    args.locations,
    args.productCodes ?? null,
  )
  const forward = await pageThrough(args.connection, baseFilter, {
    startCursor: args.cursor,
    from: args.cursor ? null : args.window.initialFrom,
    to: args.cursor ? null : args.window.to,
    maxPages: GIFT_CARD_ACTIVITY_PAGE_CAP,
    build: args.build ?? null,
  })
  const rows = [...forward.rows]
  let pages = forward.pages
  let calls = forward.calls
  let pageCapReached = forward.capped
  let error = forward.error
  const forwardClean = forward.error === null
  // A mid-stream failure keeps the persisted cursor; a clean page cap advances
  // it to the last fetched page so the next run resumes from there.
  const cursorAfter = forwardClean ? (forward.lastCursor ?? args.cursor) : args.cursor

  // Overlap pass catches backdated inserts below the cursor. Only after a
  // prior cursor exists (the initial pass already covers the whole floor
  // window); a forward page cap stops here — next run continues from cursor.
  if (
    forwardClean &&
    !forward.capped &&
    args.cursor &&
    args.window.overlapFrom &&
    pages < GIFT_CARD_ACTIVITY_PAGE_CAP
  ) {
    const overlap = await pageThrough(args.connection, baseFilter, {
      startCursor: null,
      from: args.window.overlapFrom,
      to: args.window.to,
      maxPages: GIFT_CARD_ACTIVITY_PAGE_CAP - pages,
      build: args.build ?? null,
    })
    rows.push(...overlap.rows)
    pages += overlap.pages
    calls += overlap.calls
    if (overlap.capped) pageCapReached = true
    if (overlap.error && !error) error = overlap.error
  }

  return {
    stream: args.stream,
    rows,
    cursorBefore: args.cursor,
    cursorAfter,
    pages,
    calls,
    pageCapReached,
    forwardClean,
    error,
  }
}

function rowAllowedByLocations(row: RawGiftCardActivityRow, locations: readonly number[]): boolean {
  if (locations.length === 0) return true
  if (row.locationNumber === null) return false
  return locations.includes(row.locationNumber)
}

function classifyRows(
  rows: readonly RawGiftCardActivityRow[],
  config: SwiftPosGiftCardConfig,
  timezone: string,
  locations: readonly number[],
): { events: ClassifiedGiftCardPosEvent[]; fetchedRows: number } {
  const events: ClassifiedGiftCardPosEvent[] = []
  const seenKeys = new Set<string>()
  let fetchedRows = 0
  for (const row of rows) {
    if (!rowAllowedByLocations(row, locations)) continue
    fetchedRows += 1
    for (const event of classifyGiftCardActivityRow(row, config, { timezone })) {
      if (seenKeys.has(event.externalKey)) continue
      seenKeys.add(event.externalKey)
      events.push(event)
    }
  }
  return { events, fetchedRows }
}

type LoadMemberScopeResult =
  | {
      ok: true
      balances: Record<string, number | null>
      /** String(memberNumber) of POS members inside the GIFT CARDS mapping scope. */
      giftCardMemberNumbers: Set<string>
      warning: string | null
    }
  | { ok: false; failure: SyncFailure }

/**
 * One cached `GET /api/members` read + the venue's GIFT CARDS `CustomerGroup`
 * mapping resolves both POS balance snapshots (all members) and the scoped
 * gift-card member numbers (#603). A member read failure fails closed — the
 * sync cannot verify membership scope and must not apply unscoped.
 */
async function loadMemberScope(context: SyncContext): Promise<LoadMemberScopeResult> {
  try {
    const [group, read] = await Promise.all([
      prisma.customerGroup.findFirst({
        where: {
          venueId: context.venueId,
          slug: GIFT_CARD_GROUP_SLUG,
          deletedAt: null,
        },
        select: GIFT_CARD_MAPPING_SELECT,
      }),
      fetchSwiftPosMembers({
        venueId: context.venueId,
        connection: context.connection,
        fingerprint: context.fingerprint,
        force: true,
      }),
    ])
    const mapping = giftCardPosLinkMapping(group)
    const balances: Record<string, number | null> = {}
    const giftCardMemberNumbers = new Set<string>()
    for (const member of read.members) {
      if (!Number.isFinite(member.memberNumber)) continue
      const key = String(member.memberNumber)
      const points = member.pointsBalance
      balances[key] =
        typeof points === 'number' && Number.isFinite(points) ? points : null
      if (isGiftCardMember(member, mapping)) giftCardMemberNumbers.add(key)
    }
    const warning =
      read.fields.pointsBalance === false
        ? 'POS POINTS BALANCE NOT PROVIDED BY THIS SWIFTDOSNET BUILD — DRIFT NOT CHECKED'
        : null
    return { ok: true, balances, giftCardMemberNumbers, warning }
  } catch (error) {
    const authFailed = isSwiftPosAuthFailure(error)
    return {
      ok: false,
      failure: {
        ok: false,
        status: 502,
        state: 'MEMBERS_UNAVAILABLE',
        error: authFailed
          ? 'SWIFT POS MEMBERS AUTH FAILED — CANNOT VERIFY GIFT-CARD MEMBERSHIP; NOTHING APPLIED'
          : 'SWIFT POS MEMBERS UNAVAILABLE — CANNOT VERIFY GIFT-CARD MEMBERSHIP; NOTHING APPLIED',
        ...(authFailed ? { authFailed: true } : {}),
      },
    }
  }
}

interface LoadedCardsResult {
  cards: GiftCardPosCardInputRow[]
  historyById: Map<string, GiftCardHistoryEvent[]>
}

interface GiftCardPosCardInputRow {
  id: string
  number: string
  status: string
  amount: number
  redeemedAmount: number
  redeemedAt: Date | null
  issuedAt: Date | null
  expiresAt: Date | null
  swiftPosMemberNumber: number | null
  swiftPosReconciledAt: Date | null
  swiftPosPointsBalance: number | null
  swiftPosBalanceSyncedAt: Date | null
  wooOrderId: string | null
  history: unknown
}

async function loadVenueCards(venueId: string): Promise<LoadedCardsResult> {
  const rows = (await prisma.giftCard.findMany({
    where: { venueId, deletedAt: null },
    select: CARD_SELECT,
  })) as GiftCardPosCardInputRow[]
  const historyById = new Map<string, GiftCardHistoryEvent[]>()
  for (const row of rows) {
    historyById.set(
      row.id,
      Array.isArray(row.history) ? (row.history as GiftCardHistoryEvent[]) : [],
    )
  }
  return { cards: rows, historyById }
}

async function loadWooOrdersIfNeeded(
  venueId: string,
  events: readonly ClassifiedGiftCardPosEvent[],
) {
  if (!events.some((event) => event.fundingSource === 'WOOCOMMERCE')) return []
  try {
    return await prisma.wooOrder.findMany({
      where: { venueId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 1000,
      select: {
        id: true,
        orderNumber: true,
        totalAmount: true,
        serviceDate: true,
        createdAt: true,
      },
    })
  } catch {
    return []
  }
}

// ── Event application ───────────────────────────────────────────────────

class CardConflictError extends Error {
  constructor() {
    super('CARD CHANGED CONCURRENTLY')
    this.name = 'CardConflictError'
  }
}

interface ApplyEventArgs {
  venueId: string
  runId: string
  planEvent: PlannedGiftCardPosEventLike
  now: Date
  pendingIds: Map<string, string>
  historyById: Map<string, GiftCardHistoryEvent[]>
}

type PlannedGiftCardPosEventLike = GiftCardPosPlan['events'][number]

type ApplyOutcome =
  | { outcome: 'APPLIED'; giftCardId: string | null; historyNote: string | null; historyType: string | null }
  | { outcome: 'SKIPPED' | 'CONFLICT'; reason: string }
  | { outcome: 'DUPLICATE' }

function resolvePlanCardId(
  planCardId: string | null,
  pendingIds: Map<string, string>,
): string | null {
  if (!planCardId) return null
  if (planCardId.startsWith('pending:')) {
    const key = planCardId.slice('pending:'.length)
    return pendingIds.get(key) ?? null
  }
  return planCardId
}

function ledgerBase(args: {
  venueId: string
  runId: string
  planEvent: PlannedGiftCardPosEventLike
}) {
  const event = args.planEvent.event
  return {
    venueId: args.venueId,
    runId: args.runId,
    externalKey: event.externalKey,
    kind: event.kind,
    occurredAt: event.occurredAt,
    occurredAtLocal: event.occurredAtLocal,
    transactionNumber: event.transactionNumber,
    receiptNumber: event.receiptNumber,
    lineCounter: event.lineCounter,
    tenderId: event.tenderId,
    locationNumber: event.locationNumber,
    memberNumber: event.memberNumber,
    cardNumber: args.planEvent.cardNumber,
    amount: event.amount,
    productCode: event.productCode,
    productDescription: event.productDescription,
    masterGroup: event.masterGroup,
    mediaType: event.mediaType,
    mediaDescription: event.mediaDescription,
    fundingSource: event.fundingSource,
    fundingLabel: args.planEvent.fundingLabel,
    wooOrderId: args.planEvent.wooOrderId,
    detail: JSON.parse(
      JSON.stringify({
        ...args.planEvent.detail,
        ...(args.planEvent.warning ? { warning: args.planEvent.warning } : {}),
        drift: args.planEvent.drift,
        reversalOf: event.reversalOf,
      }),
    ) as Prisma.InputJsonValue,
  }
}

async function applyPlannedEvent(args: ApplyEventArgs): Promise<ApplyOutcome> {
  const { planEvent, pendingIds, historyById, venueId, runId, now } = args
  const event = planEvent.event
  const base = ledgerBase({ venueId, runId, planEvent })
  const planCardId = resolvePlanCardId(planEvent.cardId, pendingIds)

  if (planEvent.status !== 'APPLIED' || !planEvent.cardAction) {
    if (planEvent.status === 'APPLIED') {
      // An APPLIED event without a card action should not happen; record it
      // honestly as skipped rather than silently claiming a card write.
      return recordLedgerOnlyWithRun({
        venueId,
        runId,
        planEvent,
        status: 'SKIPPED',
        reason: planEvent.reason ?? 'NO_CARD_ACTION',
        giftCardId: planCardId,
      })
    }
    return recordLedgerOnlyWithRun({
      venueId,
      runId,
      planEvent,
      status: planEvent.status,
      reason: planEvent.reason,
      giftCardId: planCardId,
    })
  }

  const action = planEvent.cardAction
  const historyType = planEvent.history?.type ?? 'POS_PURCHASE'
  const historyNote = planEvent.history?.note ?? 'SWIFT POS ACTIVITY'
  const actionHistory =
    action.type === 'CREATE'
      ? appendHistoryEvent([], historyType, historyNote, now)
      : appendHistoryEvent(
          planCardId ? historyById.get(planCardId) ?? [] : [],
          historyType,
          historyNote,
          now,
        )

  let appliedGiftCardId: string | null = planCardId
  let appliedHistoryNote: string | null = historyNote
  let appliedHistoryType: string | null = historyType

  try {
    await prisma.$transaction(async (tx) => {
      const ledger = await tx.giftCardPosEvent.create({
        data: {
          ...base,
          status: 'APPLIED',
          reason: planEvent.reason,
          giftCardId: planCardId,
          appliedAt: now,
        },
        select: { id: true },
      })

      if (action.type === 'CREATE') {
        const created = await tx.giftCard.create({
          data: {
            venueId,
            number: action.data.number,
            status: action.data.status as never,
            amount: action.data.amount,
            redeemedAmount: action.data.redeemedAmount,
            redeemedAt: action.data.redeemedAt,
            issuedAt: action.data.issuedAt,
            pdfPath: null,
            swiftPosReconciledAt: action.data.swiftPosReconciledAt,
            swiftPosReconciledSource: action.data.swiftPosReconciledSource,
            swiftPosReconciledBy: action.data.swiftPosReconciledBy,
            swiftPosPointsBalance: action.data.swiftPosPointsBalance,
            swiftPosBalanceSyncedAt: action.data.swiftPosBalanceSyncedAt,
            wooOrderId: action.data.wooOrderId,
            history: JSON.parse(JSON.stringify(actionHistory)),
          },
          select: { id: true },
        })
        pendingIds.set(action.data.number, created.id)
        appliedGiftCardId = created.id
        historyById.set(created.id, actionHistory)
        await tx.giftCardPosEvent.update({
          where: { id: ledger.id },
          data: { giftCardId: created.id },
        })
        return
      }

      if (!planCardId) throw new CardConflictError()
      const where: Record<string, unknown> = {
        id: planCardId,
        venueId,
        deletedAt: null,
      }
      if (planEvent.expected) {
        where.status = planEvent.expected.status
        where.amount = planEvent.expected.amount
        where.redeemedAmount = planEvent.expected.redeemedAmount
      }
      const data: Record<string, unknown> = {
        ...action.data,
        history: JSON.parse(JSON.stringify(actionHistory)),
      }
      const updated = await tx.giftCard.updateMany({ where, data })
      if (updated.count !== 1) throw new CardConflictError()
      historyById.set(planCardId, actionHistory)
      appliedGiftCardId = planCardId
    })
    return {
      outcome: 'APPLIED',
      giftCardId: appliedGiftCardId,
      historyNote: appliedHistoryNote,
      historyType: appliedHistoryType,
    }
  } catch (error) {
    if (error instanceof CardConflictError) {
      const conflict = await recordLedgerOnlyWithRun({
        venueId,
        runId,
        planEvent,
        status: 'CONFLICT',
        reason: 'CARD_CHANGED_CONCURRENTLY',
        giftCardId: planCardId,
        detailExtra: { conflict: 'CONDITIONAL_UPDATE_FAILED' },
      })
      return conflict
    }
    if (isUniqueViolation(error)) {
      // Distinguish a ledger replay (P2002 on venueId+externalKey) from a
      // missing-card create racing another card number (P2002 on giftCard).
      const existing = await prisma.giftCardPosEvent
        .findUnique({
          where: {
            venueId_externalKey: { venueId, externalKey: event.externalKey },
          },
          select: { id: true },
        })
        .catch(() => null)
      if (existing) return { outcome: 'DUPLICATE' }
      if (action.type === 'CREATE') {
        return recordLedgerOnlyWithRun({
          venueId,
          runId,
          planEvent,
          status: 'CONFLICT',
          reason: 'CARD_NUMBER_COLLISION',
          giftCardId: planCardId,
        })
      }
      return { outcome: 'DUPLICATE' }
    }
    throw error
  }
}

async function recordLedgerOnlyWithRun(args: {
  venueId: string
  runId: string
  planEvent: PlannedGiftCardPosEventLike
  status: 'SKIPPED' | 'CONFLICT'
  reason: string | null
  giftCardId: string | null
  detailExtra?: Record<string, unknown>
}): Promise<ApplyOutcome> {
  const base = ledgerBase({
    venueId: args.venueId,
    runId: args.runId,
    planEvent: args.planEvent,
  })
  try {
    await prisma.giftCardPosEvent.create({
      data: {
        ...base,
        status: args.status,
        reason: args.reason,
        giftCardId: args.giftCardId,
        detail: JSON.parse(
          JSON.stringify({
            ...(base.detail as Record<string, unknown>),
            ...(args.detailExtra ?? {}),
            ...(args.reason ? { conflictReason: args.reason } : {}),
          }),
        ) as Prisma.InputJsonValue,
      },
      select: { id: true },
    })
  } catch (error) {
    if (isUniqueViolation(error)) return { outcome: 'DUPLICATE' }
    throw error
  }
  return {
    outcome: args.status,
    reason: args.reason ?? '',
  }
}

// ── Preview (read-only) ──────────────────────────────────────────────────

export type GiftCardPosPreviewOutcome =
  | { ok: true; preview: GiftCardPosPreview }
  | SyncFailure

export interface RunPlanInput {
  context: SyncContext
  window: GiftCardActivityWindow
  now: Date
  actor: string | null
  streams: { purchase: StreamFetchResult; redemption: StreamFetchResult }
  events: ClassifiedGiftCardPosEvent[]
  fetchedRows: number
  membersWarning: string | null
  plan: GiftCardPosPlan
}

function runMeta(streams: { purchase: StreamFetchResult; redemption: StreamFetchResult }) {
  return {
    pages: streams.purchase.pages + streams.redemption.pages,
    calls: streams.purchase.calls + streams.redemption.calls,
    pageCapReached: streams.purchase.pageCapReached || streams.redemption.pageCapReached,
  }
}

type BuildPlanResult =
  | {
      ok: true
      plan: GiftCardPosPlan
      fetchedRows: number
      eventsCount: number
      duplicates: number
      membersWarning: string | null
      cards: LoadedCardsResult
    }
  | { ok: false; failure: SyncFailure }

async function buildPlanForContext(input: {
  context: SyncContext
  now: Date
  actor: string | null
  streams: { purchase: StreamFetchResult; redemption: StreamFetchResult }
  window: GiftCardActivityWindow
}): Promise<BuildPlanResult> {
  const { context, now, streams } = input
  const allRows = [...streams.purchase.rows, ...streams.redemption.rows]
  const classified = classifyRows(allRows, context.config, context.timezone, context.locations)
  const events = classified.events
  const fetchedRows = classified.fetchedRows

  // Resolve candidate externalKeys against the existing ledger BEFORE planning:
  // replay/overlap events must not mutate the simulated card state (a replayed
  // redemption/purchase followed by a new event would otherwise plan against
  // the wrong expected state and conflict permanently). Already-recorded rows
  // are counted as duplicates separately.
  const existingKeys = new Set<string>()
  if (events.length > 0) {
    const existing = await prisma.giftCardPosEvent.findMany({
      where: {
        venueId: context.venueId,
        externalKey: { in: events.map((event) => event.externalKey) },
      },
      select: { externalKey: true },
    })
    for (const row of existing) existingKeys.add(row.externalKey)
  }
  const newEvents = events.filter((event) => !existingKeys.has(event.externalKey))
  const duplicates = events.length - newEvents.length

  const [scope, cards] = await Promise.all([
    loadMemberScope(context),
    loadVenueCards(context.venueId),
  ])
  if (!scope.ok) return { ok: false, failure: scope.failure }
  const wooOrders = await loadWooOrdersIfNeeded(context.venueId, newEvents)
  const plan = planGiftCardPosEvents(newEvents, cards.cards, {
    now,
    actor: input.actor,
    memberBalances: scope.balances,
    giftCardMemberNumbers: scope.giftCardMemberNumbers,
    wooOrders,
  })
  return {
    ok: true,
    plan,
    fetchedRows,
    eventsCount: newEvents.length,
    duplicates,
    membersWarning: scope.warning,
    cards,
  }
}

function streamFailureOutcome(args: {
  purchase: StreamFetchResult
  redemption: StreamFetchResult
}): SyncFailure | null {
  const failed = [args.purchase, args.redemption].filter((s) => s.error !== null)
  if (failed.length === 0) return null
  const first = failed[0].error!
  return {
    ok: false,
    status: first.status,
    state: first.state,
    error: first.error,
    ...(first.authFailed ? { authFailed: true } : {}),
    ...(first.vendorCode ? { vendorCode: first.vendorCode } : {}),
    ...(first.build ? { build: first.build } : {}),
  }
}

/**
 * Read-only preview: performs the same vendor GETs + pure classification and
 * planning as an apply run, but writes nothing (no ledger, no card, no state,
 * no run row). Refuses with 409 while another sync holds the lock.
 */
export async function previewGiftCardPosSync(input: {
  venueId: string
  actor?: string | null
  now?: Date
}): Promise<GiftCardPosPreviewOutcome> {
  const now = input.now ?? new Date()
  const ctx = await resolveSyncContext(input.venueId)
  if (!ctx.ok) return ctx
  const context = ctx.context

  const state = await prisma.giftCardPosSyncState.findUnique({
    where: { venueId: input.venueId },
    select: { runningSince: true },
  })
  if (state?.runningSince && state.runningSince.getTime() > staleCutoff(now).getTime()) {
    return {
      ok: false,
      status: 409,
      state: 'BUSY',
      error: 'GIFT-CARD ACTIVITY SYNC IS ALREADY RUNNING',
    }
  }

  const prior = await prisma.giftCardPosSyncState.findUnique({
    where: { venueId: input.venueId },
    select: { purchaseCursor: true, redemptionCursor: true, lastSuccessAt: true },
  })
  const window = resolveGiftCardActivityWindow({
    now,
    timezone: context.timezone,
    syncStartDate: context.config.syncStartDate,
    lastSuccessAt: prior?.lastSuccessAt ?? null,
  })
  const purchaseFilter = await resolvePurchaseProductCodes(context)
  const [purchase, redemption] = await Promise.all([
    fetchActivityStream({
      connection: context.connection,
      config: context.config,
      locations: context.locations,
      stream: 'PURCHASE',
      cursor: prior?.purchaseCursor ?? null,
      window,
      build: context.build,
      productCodes: purchaseFilter.productCodes,
    }),
    fetchActivityStream({
      connection: context.connection,
      config: context.config,
      locations: context.locations,
      stream: 'REDEMPTION',
      cursor: prior?.redemptionCursor ?? null,
      window,
      build: context.build,
    }),
  ])

  const failure = streamFailureOutcome({ purchase, redemption })
  if (failure) return failure

  const built = await buildPlanForContext({
    context,
    now,
    actor: input.actor?.trim() || null,
    streams: { purchase, redemption },
    window,
  })
  if (!built.ok) return built.failure
  const meta = runMeta({ purchase, redemption })
  const warnings = [
    ...(purchaseFilter.warning ? [purchaseFilter.warning] : []),
    ...(built.membersWarning ? [built.membersWarning] : []),
    ...built.plan.warnings,
  ]
  const preview: GiftCardPosPreview = {
    state: 'OK',
    venueId: context.venueId,
    venueName: context.venueName,
    generatedAt: now.toISOString(),
    windowFrom: activityWallClockToUtc(window.initialFrom, context.timezone)?.toISOString() ?? now.toISOString(),
    windowTo: now.toISOString(),
    fetch: {
      fetchedRows: built.fetchedRows,
      eventsTotal: built.eventsCount,
      duplicates: built.duplicates,
      applied: built.plan.counts.applied,
      skipped: built.plan.counts.skipped,
      conflicts: built.plan.counts.conflicts,
      unmapped: built.plan.counts.unmapped,
      pages: meta.pages,
      calls: meta.calls,
      pageCapReached: meta.pageCapReached,
    },
    unmapped: built.plan.unmapped,
    drift: built.plan.drift,
    warnings,
    sample: built.plan.events.slice(0, GIFT_CARD_POS_PREVIEW_SAMPLE).map((planned) => ({
      externalKey: planned.event.externalKey,
      kind: planned.event.kind,
      status: planned.status,
      reason: planned.reason,
      occurredAt: planned.event.occurredAt.toISOString(),
      transactionNumber: planned.event.transactionNumber,
      receiptNumber: planned.event.receiptNumber,
      cardNumber: planned.cardNumber,
      amount: planned.event.amount,
      productCode: planned.event.productCode,
      mediaType: planned.event.mediaType,
      fundingSource: planned.event.fundingSource,
      fundingLabel: planned.fundingLabel,
      wooOrderId: planned.wooOrderId,
      warning: planned.warning,
    })),
  }
  return { ok: true, preview }
}

// ── Apply ────────────────────────────────────────────────────────────────

export interface GiftCardPosApplyInput {
  venueId: string
  trigger: GiftCardPosSyncTrigger
  actorId?: string | null
  actorName?: string | null
  now?: Date
}

export type GiftCardPosApplyOutcome =
  | {
      ok: true
      run: GiftCardPosSyncRunView
    }
  | SyncFailure

/**
 * Apply one venue's gift-card activity. Acquires the per-venue claim, records
 * a run row, fetches both streams + the cached member balances, plans and
 * applies each event fail-soft, persists cursors/state and releases the lock
 * in `finally`. Nothing is written to SwiftPOS.
 */
export async function applyGiftCardPosSync(
  input: GiftCardPosApplyInput,
): Promise<GiftCardPosApplyOutcome> {
  const now = input.now ?? new Date()
  const ctx = await resolveSyncContext(input.venueId)
  if (!ctx.ok) return ctx
  const context = ctx.context

  const claim = await claimSyncLock(input.venueId, input.trigger, now)
  if (!claim.ok) {
    return { ok: false, status: 409, state: 'BUSY', error: claim.reason }
  }
  const token = claim.token
  const actor = input.actorName?.trim() || input.actorId?.trim() || null

  let runId: string | null = null
  const startedMs = Date.now()

  try {
    const stateBefore = await prisma.giftCardPosSyncState.findUnique({
      where: { venueId: input.venueId },
      select: {
        purchaseCursor: true,
        redemptionCursor: true,
        lastSuccessAt: true,
      },
    })
    const purchaseCursorBefore = stateBefore?.purchaseCursor ?? null
    const redemptionCursorBefore = stateBefore?.redemptionCursor ?? null

    const run = await prisma.giftCardPosSyncRun.create({
      data: {
        venueId: input.venueId,
        trigger: input.trigger,
        status: 'RUNNING',
        startedAt: now,
        triggeredById: input.actorId?.trim() || null,
        triggeredByName: input.actorName?.trim() || null,
        purchaseCursorBefore,
        redemptionCursorBefore,
      },
      select: { id: true },
    })
    runId = run.id

    const window = resolveGiftCardActivityWindow({
      now,
      timezone: context.timezone,
      syncStartDate: context.config.syncStartDate,
      lastSuccessAt: stateBefore?.lastSuccessAt ?? null,
    })
    const purchaseFilter = await resolvePurchaseProductCodes(context)
    const [purchase, redemption] = await Promise.all([
      fetchActivityStream({
        connection: context.connection,
        config: context.config,
        locations: context.locations,
        stream: 'PURCHASE',
        cursor: purchaseCursorBefore,
        window,
        build: context.build,
        productCodes: purchaseFilter.productCodes,
      }),
      fetchActivityStream({
        connection: context.connection,
        config: context.config,
        locations: context.locations,
        stream: 'REDEMPTION',
        cursor: redemptionCursorBefore,
        window,
        build: context.build,
      }),
    ])
    const meta = runMeta({ purchase, redemption })
    const streamErrors = [purchase.error, redemption.error].filter(
      (e): e is ErrorInfo => e !== null,
    )
    const bothFailed = purchase.error !== null && redemption.error !== null

    if (bothFailed) {
      const first = purchase.error!
      const error = truncateError(first.error)
      const finishedAt = new Date()
      const updated = await prisma.giftCardPosSyncRun.update({
        where: { id: run.id },
        data: {
          status: 'FAILED',
          finishedAt,
          durationMs: Math.max(0, Date.now() - startedMs),
          pages: meta.pages,
          calls: meta.calls,
          windowFrom: activityWallClockToUtc(window.initialFrom, context.timezone),
          windowTo: now,
          error,
          summary: JSON.parse(
            JSON.stringify({
              unmapped: [],
              drift: [],
              warnings: [],
              duplicates: 0,
              membersWarning: null,
              streamErrors: streamErrors.map((e) => e.error),
              purchasePages: purchase.pages,
              purchaseCalls: purchase.calls,
              purchaseCapReached: purchase.pageCapReached,
              redemptionPages: redemption.pages,
              redemptionCalls: redemption.calls,
              redemptionCapReached: redemption.pageCapReached,
            }),
          ) as Prisma.InputJsonValue,
        },
        select: RUN_SELECT,
      })
      await persistState(input.venueId, token, {
        lastAttemptAt: now,
        lastStatus: 'FAILED',
        lastError: error,
      })
      return {
        ok: false,
        status: first.status,
        state: first.state,
        error,
        ...(first.authFailed ? { authFailed: true } : {}),
        ...(first.vendorCode ? { vendorCode: first.vendorCode } : {}),
        ...(first.build ? { build: first.build } : {}),
        run: giftCardPosRunView(updated as RunRowLike),
      }
    }

    const built = await buildPlanForContext({
      context,
      now,
      actor,
      streams: { purchase, redemption },
      window,
    })
    if (!built.ok) {
      const failure = built.failure
      const error = truncateError(failure.error)
      const finishedAt = new Date()
      const updated = await prisma.giftCardPosSyncRun.update({
        where: { id: run.id },
        data: {
          status: 'FAILED',
          finishedAt,
          durationMs: Math.max(0, Date.now() - startedMs),
          pages: meta.pages,
          calls: meta.calls,
          windowFrom: activityWallClockToUtc(window.initialFrom, context.timezone),
          windowTo: now,
          error,
          summary: JSON.parse(
            JSON.stringify({
              unmapped: [],
              drift: [],
              warnings: [],
              duplicates: 0,
              membersWarning: null,
              streamErrors: streamErrors.map((e) => e.error),
              purchasePages: purchase.pages,
              purchaseCalls: purchase.calls,
              purchaseCapReached: purchase.pageCapReached,
              redemptionPages: redemption.pages,
              redemptionCalls: redemption.calls,
              redemptionCapReached: redemption.pageCapReached,
            }),
          ) as Prisma.InputJsonValue,
        },
        select: RUN_SELECT,
      })
      await persistState(input.venueId, token, {
        lastAttemptAt: now,
        lastStatus: 'FAILED',
        lastError: error,
      })
      return {
        ok: false,
        status: failure.status,
        state: failure.state,
        error,
        ...(failure.authFailed ? { authFailed: true } : {}),
        ...(failure.vendorCode ? { vendorCode: failure.vendorCode } : {}),
        ...(failure.build ? { build: failure.build } : {}),
        run: giftCardPosRunView(updated as RunRowLike),
      }
    }
    const plan = built.plan
    const pendingIds = new Map<string, string>()
    const historyById = new Map(built.cards.historyById)

    let applied = 0
    let skipped = 0
    let conflicts = 0
    // Pre-existing ledger keys excluded before planning, plus any P2002 race
    // during apply (both are duplicates — never planned/mutated twice).
    let duplicates = built.duplicates
    const eventWarnings: string[] = []
    const createdCardIds: string[] = []

    for (const planEvent of plan.events) {
      try {
        const outcome = await applyPlannedEvent({
          venueId: input.venueId,
          runId: run.id,
          planEvent,
          now,
          pendingIds,
          historyById,
        })
        if (outcome.outcome === 'APPLIED') {
          applied += 1
          if (planEvent.cardAction?.type === 'CREATE' && outcome.giftCardId) {
            createdCardIds.push(outcome.giftCardId)
          }
        } else if (outcome.outcome === 'SKIPPED') skipped += 1
        else if (outcome.outcome === 'CONFLICT') {
          conflicts += 1
          if (outcome.reason) {
            eventWarnings.push(`EVENT ${planEvent.event.externalKey} CONFLICT: ${outcome.reason}`)
          }
        } else {
          duplicates += 1
        }
      } catch (error) {
        // Fail-soft per event: one bad row never aborts the run.
        conflicts += 1
        eventWarnings.push(
          `EVENT ${planEvent.event.externalKey} FAILED: ${
            error instanceof Error ? error.message : 'UNKNOWN ERROR'
          }`.slice(0, 200),
        )
      }
    }

    // Mirror Phase 4 missing-card creation: newly created sync cards get the
    // venue's GIFT CARDS membership best-effort after the run (never fatal).
    for (const cardId of createdCardIds) {
      try {
        await syncGiftCardMembership(cardId)
      } catch (error) {
        console.error('gift card membership sync failed (non-blocking):', error)
      }
    }

    const failedStream = purchase.error ?? redemption.error
    const status: GiftCardPosSyncRunStatus =
      failedStream !== null || meta.pageCapReached || applied < plan.counts.applied
        ? 'PARTIAL'
        : 'COMPLETE'
    const error = failedStream ? truncateError(failedStream.error) : null
    const allWarnings = [
      ...(purchaseFilter.warning ? [purchaseFilter.warning] : []),
      ...(built.membersWarning ? [built.membersWarning] : []),
      ...plan.warnings,
      ...eventWarnings,
    ]
    const summary: GiftCardPosSyncRunSummary = {
      unmapped: plan.unmapped,
      drift: plan.drift,
      warnings: allWarnings,
      duplicates,
      membersWarning: built.membersWarning,
      streamErrors: streamErrors.map((e) => e.error),
      purchasePages: purchase.pages,
      purchaseCalls: purchase.calls,
      purchaseCapReached: purchase.pageCapReached,
      redemptionPages: redemption.pages,
      redemptionCalls: redemption.calls,
      redemptionCapReached: redemption.pageCapReached,
    }

    const purchaseCursorAfter = purchase.forwardClean
      ? purchase.cursorAfter
      : purchaseCursorBefore
    const redemptionCursorAfter = redemption.forwardClean
      ? redemption.cursorAfter
      : redemptionCursorBefore

    const finishedAt = new Date()
    const updated = await prisma.giftCardPosSyncRun.update({
      where: { id: run.id },
      data: {
        status,
        finishedAt,
        durationMs: Math.max(0, Date.now() - startedMs),
        fetchedRows: built.fetchedRows,
        eventsTotal: built.eventsCount,
        applied,
        skipped: skipped + duplicates,
        conflicts,
        unmapped: plan.counts.unmapped,
        pages: meta.pages,
        calls: meta.calls,
        windowFrom: activityWallClockToUtc(window.initialFrom, context.timezone),
        windowTo: now,
        purchaseCursorAfter,
        redemptionCursorAfter,
        error,
        summary: JSON.parse(JSON.stringify(summary)) as Prisma.InputJsonValue,
      },
      select: RUN_SELECT,
    })

    const stateData: Record<string, unknown> = {
      lastAttemptAt: now,
      lastStatus: status,
      lastError: error,
    }
    if (purchase.forwardClean) stateData.purchaseCursor = purchaseCursorAfter
    if (redemption.forwardClean) stateData.redemptionCursor = redemptionCursorAfter
    if (purchase.forwardClean || redemption.forwardClean) {
      stateData.cursorUpdatedAt = now
      stateData.lastSuccessAt = now
    }
    await persistState(input.venueId, token, stateData)

    return { ok: true, run: giftCardPosRunView(updated as RunRowLike) }
  } catch (error) {
    // Never echo raw DB/vendor internals (could include connection strings).
    console.error('gift-card activity sync apply failed:', error)
    const message = 'GIFT-CARD ACTIVITY SYNC FAILED — TRY AGAIN'
    if (runId) {
      try {
        await prisma.giftCardPosSyncRun.update({
          where: { id: runId },
          data: {
            status: 'FAILED',
            finishedAt: new Date(),
            durationMs: Math.max(0, Date.now() - startedMs),
            error: message,
          },
          select: { id: true },
        })
      } catch {
        // non-blocking
      }
    }
    await persistState(input.venueId, token, {
      lastAttemptAt: now,
      lastStatus: 'FAILED',
      lastError: message,
    })
    return { ok: false, status: 500, state: 'FAILED', error: message }
  } finally {
    await releaseSyncLock(input.venueId, token)
  }
}

// ── Scheduled runner (cron + internal-cron) ──────────────────────────────

export interface ScheduledGiftCardPosSyncRow {
  venueId: string
  status: 'COMPLETE' | 'PARTIAL' | 'FAILED' | 'SKIPPED' | 'ERROR'
  reason?: string
  error?: string
  run?: GiftCardPosSyncRunView | null
}

function minutesFromTime(value: string): number {
  const [h, m] = value.split(':').map(Number)
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0
  return Math.min(23, Math.max(0, h)) * 60 + Math.min(59, Math.max(0, m))
}

function venueLocalMinute(now: Date, timezone: string): { dateKey: string; minutes: number } {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone || 'Pacific/Auckland',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
  const parts = fmt.formatToParts(now)
  const get = (type: string) => parseInt(parts.find((p) => p.type === type)?.value ?? '0', 10)
  const hour = get('hour') % 24
  const minute = get('minute')
  return {
    dateKey: `${get('year')}-${String(get('month')).padStart(2, '0')}-${String(get('day')).padStart(2, '0')}`,
    minutes: hour * 60 + minute,
  }
}

/**
 * Daily scheduler: one run per venue-local day after the venue's sales pull
 * time (self-gated from the persisted state/runs so restarts and second
 * instances never double-run; `force` bypasses the time/day gate but never the
 * lock). One venue failing never stops the rest. No network calls when no
 * venue is configured/enabled.
 */
export async function runScheduledGiftCardActivitySync(
  args: { now?: Date; force?: boolean } = {},
): Promise<ScheduledGiftCardPosSyncRow[]> {
  const now = args.now ?? new Date()
  const venues = await prisma.venue.findMany({
    where: { isActive: true, isDemo: false, deletedAt: null },
    select: {
      ...SYNC_VENUE_SELECT,
      swiftPosSalesPullTime: true,
    },
  })
  const configured = venues.filter((venue) => {
    const config = normaliseSwiftPosGiftCardConfig(venue.swiftPosGiftCardConfig)
    return giftCardPosConfigReadiness(config).ready
  })
  if (configured.length === 0) return []

  const rows: ScheduledGiftCardPosSyncRow[] = []
  for (const venue of configured) {
    try {
      const timezone = venue.timezone?.trim() || 'Pacific/Auckland'
      const resolved = await resolveSwiftPosVenue(venue.id, {
        venue: venue as unknown as SwiftPosConsumerVenueRow,
      })
      const pullTime = resolved.ok
        ? resolved.context.config.salesPullTime
        : resolveSwiftPosSalesPullTime(venue.swiftPosSalesPullTime)
      const local = venueLocalMinute(now, timezone)
      if (!args.force && local.minutes < minutesFromTime(pullTime)) {
        rows.push({
          venueId: venue.id,
          status: 'SKIPPED',
          reason: `NOT DUE YET — AFTER ${pullTime} VENUE TIME`,
        })
        continue
      }
      const state = await prisma.giftCardPosSyncState.findUnique({
        where: { venueId: venue.id },
        select: {
          lastAttemptAt: true,
          runningSince: true,
        },
      })
      if (
        !args.force &&
        state?.lastAttemptAt &&
        activityLocalDateKey(state.lastAttemptAt, timezone) === local.dateKey
      ) {
        rows.push({ venueId: venue.id, status: 'SKIPPED', reason: 'ALREADY RUN TODAY' })
        continue
      }

      const outcome = await applyGiftCardPosSync({
        venueId: venue.id,
        trigger: 'CRON',
        now,
      })
      if (outcome.ok) {
        rows.push({ venueId: venue.id, status: outcome.run.status === 'PARTIAL' ? 'PARTIAL' : 'COMPLETE', run: outcome.run })
      } else if (
        outcome.state === 'BUSY' ||
        outcome.state === 'DISABLED' ||
        outcome.state === 'CONFIG_INCOMPLETE' ||
        outcome.state === 'NOT_CONNECTED'
      ) {
        rows.push({
          venueId: venue.id,
          status: 'SKIPPED',
          reason: outcome.error,
        })
      } else {
        rows.push({
          venueId: venue.id,
          status: 'FAILED',
          error: outcome.error,
          ...(outcome.run ? { run: outcome.run } : {}),
        })
      }
    } catch (error) {
      rows.push({
        venueId: venue.id,
        status: 'ERROR',
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return rows
}

// ── Admin status payload (DB only) ───────────────────────────────────────

const EVENT_VIEW_SELECT = {
  id: true,
  externalKey: true,
  kind: true,
  status: true,
  reason: true,
  occurredAt: true,
  transactionNumber: true,
  receiptNumber: true,
  cardNumber: true,
  giftCardId: true,
  amount: true,
  fundingSource: true,
  fundingLabel: true,
  mediaType: true,
  mediaDescription: true,
  productCode: true,
  productDescription: true,
  createdAt: true,
} as const

/** DB-only admin panel status (no vendor call, no writes). */
export async function loadGiftCardPosSyncStatus(
  venueId: string,
): Promise<GiftCardPosSyncStatus | null> {
  const venue = await prisma.venue.findFirst({
    where: { id: venueId, deletedAt: null },
    select: SYNC_VENUE_SELECT,
  })
  if (!venue) return null
  const config = normaliseSwiftPosGiftCardConfig(venue.swiftPosGiftCardConfig)
  const readiness = giftCardPosConfigReadiness(config)

  const [resolved, state, runRows, eventRows] = await Promise.all([
    resolveSwiftPosVenue(venueId, { venue: venue as unknown as SwiftPosConsumerVenueRow }),
    prisma.giftCardPosSyncState.findUnique({ where: { venueId } }),
    prisma.giftCardPosSyncRun.findMany({
      where: { venueId, deletedAt: null },
      orderBy: [{ startedAt: 'desc' }, { createdAt: 'desc' }],
      take: GIFT_CARD_POS_SYNC_RECENT_RUNS,
      select: RUN_SELECT,
    }),
    prisma.giftCardPosEvent.findMany({
      where: { venueId, deletedAt: null },
      orderBy: [{ occurredAt: 'desc' }, { createdAt: 'desc' }],
      take: GIFT_CARD_POS_SYNC_RECENT_EVENTS,
      select: EVENT_VIEW_SELECT,
    }),
  ])

  const connected =
    resolved.ok && Boolean(resolved.context.connection) && Boolean(resolved.context.baseUrl)
  const running =
    Boolean(state?.runningSince) &&
    state!.runningSince!.getTime() > staleCutoff(new Date()).getTime()

  let stateValue = 'READY'
  let stateMessage: string | null = null
  if (!resolved.ok) {
    stateValue = 'ERROR'
    stateMessage = resolved.error
  } else if (!readiness.ready) {
    stateValue = readiness.state
    stateMessage = readiness.reason
  } else if (!connected) {
    stateValue = 'NOT_CONNECTED'
    stateMessage = 'SWIFT POS NOT CONNECTED — SET THE SWIFTDOSNET URL IN SETTINGS → SWIFT POS'
  } else if (running) {
    stateValue = 'RUNNING'
    stateMessage = 'GIFT-CARD ACTIVITY SYNC IS RUNNING'
  } else if (state?.lastStatus === 'FAILED') {
    stateValue = 'LAST_FAILED'
    stateMessage = state.lastError ?? 'LAST SYNC FAILED'
  }

  const runs = runRows.map((row) => giftCardPosRunView(row as RunRowLike))
  const lastRun = runs[0] ?? null
  const summary = lastRun?.summary ?? null
  const events: GiftCardPosEventView[] = eventRows.map((row) => ({
    id: row.id,
    externalKey: row.externalKey,
    kind: row.kind,
    status: row.status,
    reason: row.reason ?? null,
    occurredAt: row.occurredAt.toISOString(),
    transactionNumber: row.transactionNumber,
    receiptNumber: row.receiptNumber ?? null,
    cardNumber: row.cardNumber ?? null,
    giftCardId: row.giftCardId ?? null,
    amount: row.amount,
    fundingSource: row.fundingSource ?? null,
    fundingLabel: row.fundingLabel ?? null,
    mediaType: row.mediaType ?? null,
    mediaDescription: row.mediaDescription ?? null,
    productCode: row.productCode ?? null,
    productDescription: row.productDescription ?? null,
    createdAt: row.createdAt.toISOString(),
  }))

  const unmapped: GiftCardPosUnmappedFinaliser[] =
    summary?.unmapped ??
    (() => {
      // Derive a light unmapped summary from recent ledger rows when an older
      // run summary is absent.
      const byMedia = new Map<string, GiftCardPosUnmappedFinaliser>()
      for (const event of events) {
        if (event.kind !== 'REDEMPTION' && event.kind !== 'REVERSAL') continue
        if (event.fundingSource !== 'UNMAPPED' || !event.mediaType) continue
        const existing = byMedia.get(event.mediaType)
        if (existing) {
          existing.events += 1
          existing.amount = Math.round((existing.amount + event.amount) * 100) / 100
        } else {
          byMedia.set(event.mediaType, {
            mediaType: event.mediaType,
            mediaDescription: event.mediaDescription,
            events: 1,
            amount: event.amount,
            sampleTransactions: [event.transactionNumber],
          })
        }
      }
      return [...byMedia.values()]
    })()

  return {
    venueId,
    venueName: venue.name ?? venueId,
    state: stateValue,
    stateMessage,
    connected,
    config: {
      enabled: readiness.enabled,
      hasPurchase: readiness.hasPurchase,
      hasRedemption: readiness.hasRedemption,
      ready: readiness.ready,
      syncStartDate: config.syncStartDate,
      purchaseProducts: config.purchaseProductCodes.length,
      purchaseMasterGroups: config.purchaseMasterGroups.length,
      redemptionMedia: config.redemptionMediaIds.length,
      mappedMedia: config.media.length,
    },
    persistence: {
      purchaseCursor: state?.purchaseCursor ?? null,
      redemptionCursor: state?.redemptionCursor ?? null,
      cursorUpdatedAt: state?.cursorUpdatedAt ? state.cursorUpdatedAt.toISOString() : null,
      lastAttemptAt: state?.lastAttemptAt ? state.lastAttemptAt.toISOString() : null,
      lastSuccessAt: state?.lastSuccessAt ? state.lastSuccessAt.toISOString() : null,
      lastStatus: state?.lastStatus ?? null,
      lastError: state?.lastError ?? null,
      running,
      runningSince: state?.runningSince ? state.runningSince.toISOString() : null,
      runningTrigger: state?.runningTrigger ?? null,
    },
    lastRun,
    recentRuns: runs,
    recentEvents: events,
    unmapped,
    drift: summary?.drift ?? [],
    warnings: summary?.warnings ?? [],
  }
}
