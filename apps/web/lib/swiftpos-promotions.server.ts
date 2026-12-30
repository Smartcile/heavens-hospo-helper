// Server half of SwiftPOS promotion / discount / happy-hour definitions (#671).
//
// `syncVenuePromotions` resolves the effective SwiftPOS source, proves the
// vendor identity, claims the per-venue sync lock (GiftCardPosSyncState claim
// pattern), fetches `GET /api/promotions` (contract §5.13), plans the diff with
// the pure `planPromotionSync` and persists everything in one transaction
// (create / update / revive soft-deleted in place / soft delete only on a
// complete clean fetch). Nothing is written to SwiftPOS.
//
// Prisma/network — never import from a client component.

import { randomUUID } from 'crypto'
import { Prisma, prisma } from '@hospo-ops/db'
import { venueLocalClock } from '@/lib/swiftpos-trading-day'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'
import {
  SwiftPosHttpError,
  fetchPromotions,
  isSwiftPosAuthFailure,
} from '@/lib/swiftpos.server'
import { SWIFTPOS_AUTH_FAILED_MESSAGE } from '@/lib/swiftpos-connection'
import {
  SWIFTPOS_PROMOTIONS_BUSY_MESSAGE,
  SWIFTPOS_PROMOTIONS_NOT_CONNECTED_MESSAGE,
  SWIFTPOS_PROMOTIONS_UNAVAILABLE_MESSAGE,
  SWIFTPOS_PROMOTIONS_UNEXPECTED_RESPONSE,
  SWIFTPOS_PROMOTION_SECTIONS,
  planPromotionSync,
  promotionClock,
  promotionLifecycle,
  type ParsedSwiftPosPromotions,
  type PromotionSyncExistingRow,
  type SwiftPosPromotionDefinition,
  type SwiftPosPromotionLifecycle,
  type SwiftPosPromotionSection,
} from '@/lib/swiftpos-promotions'

export const SWIFTPOS_PROMOTION_SYNC_STALE_MINUTES = 30

export type SwiftPosPromotionSyncTrigger = 'MANUAL' | 'CRON'

export type SwiftPosPromotionSyncState = 'OK' | 'NOT_AVAILABLE' | 'AUTH_FAILED' | 'FAILED' | 'BUSY'

export interface VenuePromotionSyncStateView {
  lastAttemptAt: string | null
  lastSuccessAt: string | null
  lastStatus: string | null
  lastError: string | null
  lastTrigger: string | null
  definitionCount: number
  sectionCounts: Record<SwiftPosPromotionSection, number> | null
  running: boolean
}

export interface VenuePromotionDefinitionView {
  id: string
  section: SwiftPosPromotionSection
  externalId: string
  name: string
  kind: string | null
  active: boolean | null
  startsOn: string | null
  endsOn: string | null
  daysOfWeek: number | null
  startTime: string | null
  endTime: string | null
  locations: string | null
  priceLevels: string | null
  familyId: string | null
  detail: Record<string, unknown>
  lastSyncedAt: string
  lifecycle: SwiftPosPromotionLifecycle
}

export interface VenuePromotionStateView {
  definitions: VenuePromotionDefinitionView[]
  counts: Record<SwiftPosPromotionSection, number>
  syncState: VenuePromotionSyncStateView | null
}

export interface SwiftPosPromotionSyncCounts {
  create: number
  update: number
  unchanged: number
  deactivate: number
  total: number
}

export interface SyncVenuePromotionsResult {
  state: SwiftPosPromotionSyncState
  error: string | null
  authFailed: boolean
  counts: SwiftPosPromotionSyncCounts | null
  sectionCounts: Record<SwiftPosPromotionSection, number> | null
  truncated: boolean
  syncState: VenuePromotionSyncStateView | null
}

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null
}

function normaliseSectionCounts(
  raw: unknown,
): Record<SwiftPosPromotionSection, number> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const out = {} as Record<SwiftPosPromotionSection, number>
  for (const section of SWIFTPOS_PROMOTION_SECTIONS) {
    const value = Number(o[section])
    out[section] = Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
  }
  return out
}

function emptyCounts(): Record<SwiftPosPromotionSection, number> {
  const out = {} as Record<SwiftPosPromotionSection, number>
  for (const section of SWIFTPOS_PROMOTION_SECTIONS) out[section] = 0
  return out
}

interface SyncStateRow {
  lastAttemptAt: Date | null
  lastSuccessAt: Date | null
  lastStatus: string | null
  lastError: string | null
  lastTrigger: string | null
  definitionCount: number
  sectionCounts: unknown
  runningSince: Date | null
}

export function promotionSyncStateView(
  state: SyncStateRow | null,
  now: Date,
): VenuePromotionSyncStateView | null {
  if (!state) return null
  const running =
    state.runningSince !== null &&
    now.getTime() - state.runningSince.getTime() < SWIFTPOS_PROMOTION_SYNC_STALE_MINUTES * 60_000
  return {
    lastAttemptAt: iso(state.lastAttemptAt),
    lastSuccessAt: iso(state.lastSuccessAt),
    lastStatus: state.lastStatus ?? null,
    lastError: state.lastError ?? null,
    lastTrigger: state.lastTrigger ?? null,
    definitionCount: state.definitionCount ?? 0,
    sectionCounts: normaliseSectionCounts(state.sectionCounts),
    running,
  }
}

function detailObject(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return raw as Record<string, unknown>
}

/**
 * Local DB read for the GET route / panel: live definitions (with lifecycle
 * computed from the venue-local wall clock) + the persisted sync state. Never
 * calls SwiftDOSnet.
 */
export async function loadVenuePromotionState(input: {
  venueId: string
  timezone: string
  now?: Date
}): Promise<VenuePromotionStateView> {
  const now = input.now ?? new Date()
  const [rows, state] = await Promise.all([
    prisma.swiftPosPromotion.findMany({
      where: { venueId: input.venueId, deletedAt: null },
      select: {
        id: true,
        section: true,
        externalId: true,
        name: true,
        kind: true,
        active: true,
        startsOn: true,
        endsOn: true,
        daysOfWeek: true,
        startTime: true,
        endTime: true,
        locations: true,
        priceLevels: true,
        familyId: true,
        detail: true,
        lastSyncedAt: true,
      },
    }),
    prisma.swiftPosPromotionSyncState.findUnique({ where: { venueId: input.venueId } }),
  ])

  const local = venueLocalClock(now, input.timezone)
  const clock = promotionClock(local.dateKey, local.hour, local.minute)
  const counts = emptyCounts()

  const definitions: VenuePromotionDefinitionView[] = rows
    .map((row) => {
      const section = row.section as SwiftPosPromotionSection
      counts[section] = (counts[section] ?? 0) + 1
      const lifecycle = promotionLifecycle(
        {
          startsOn: row.startsOn ?? null,
          endsOn: row.endsOn ?? null,
          daysOfWeek: row.daysOfWeek ?? null,
          startTime: row.startTime ?? null,
          endTime: row.endTime ?? null,
        },
        clock,
      )
      return {
        id: row.id,
        section,
        externalId: row.externalId,
        name: row.name,
        kind: row.kind ?? null,
        active: row.active ?? null,
        startsOn: row.startsOn ?? null,
        endsOn: row.endsOn ?? null,
        daysOfWeek: row.daysOfWeek ?? null,
        startTime: row.startTime ?? null,
        endTime: row.endTime ?? null,
        locations: row.locations ?? null,
        priceLevels: row.priceLevels ?? null,
        familyId: row.familyId ?? null,
        detail: detailObject(row.detail),
        lastSyncedAt: row.lastSyncedAt.toISOString(),
        lifecycle,
      }
    })
    .sort((a, b) => {
      const sectionDiff =
        SWIFTPOS_PROMOTION_SECTIONS.indexOf(a.section) -
        SWIFTPOS_PROMOTION_SECTIONS.indexOf(b.section)
      if (sectionDiff !== 0) return sectionDiff
      const nameDiff = a.name.localeCompare(b.name)
      if (nameDiff !== 0) return nameDiff
      return a.externalId.localeCompare(b.externalId)
    })

  return {
    definitions,
    counts,
    syncState: promotionSyncStateView(state, now),
  }
}

// ── Lock (mirrors GiftCardPosSyncState's claim pattern) ──────────────────────

function isUniqueViolation(error: unknown): boolean {
  return Boolean(
    error && typeof error === 'object' && (error as { code?: unknown }).code === 'P2002',
  )
}

function staleCutoff(now: Date): Date {
  return new Date(now.getTime() - SWIFTPOS_PROMOTION_SYNC_STALE_MINUTES * 60_000)
}

async function claimSyncLock(
  venueId: string,
  trigger: SwiftPosPromotionSyncTrigger,
  now: Date,
): Promise<{ ok: true; token: string } | { ok: false }> {
  try {
    await prisma.swiftPosPromotionSyncState.create({
      data: { venueId },
      select: { id: true },
    })
  } catch (error) {
    if (!isUniqueViolation(error)) throw error
  }
  const token = randomUUID()
  const claimed = await prisma.swiftPosPromotionSyncState.updateMany({
    where: {
      venueId,
      OR: [{ runningSince: null }, { runningSince: { lt: staleCutoff(now) } }],
    },
    data: {
      runningSince: now,
      runningToken: token,
      runningTrigger: trigger,
      lastAttemptAt: now,
      lastTrigger: trigger,
    },
  })
  if (claimed.count !== 1) return { ok: false }
  return { ok: true, token }
}

async function releaseSyncLock(venueId: string, token: string): Promise<void> {
  try {
    await prisma.swiftPosPromotionSyncState.updateMany({
      where: { venueId, runningToken: token },
      data: { runningSince: null, runningToken: null, runningTrigger: null },
    })
  } catch (error) {
    console.error('swiftpos promotion sync lock release failed (non-blocking):', error)
  }
}

async function persistState(
  venueId: string,
  token: string,
  data: Record<string, unknown>,
): Promise<void> {
  try {
    await prisma.swiftPosPromotionSyncState.updateMany({
      where: { venueId, runningToken: token },
      data,
    })
  } catch (error) {
    console.error('swiftpos promotion sync state update failed (non-blocking):', error)
  }
}

async function readStateView(
  venueId: string,
  now: Date,
): Promise<VenuePromotionSyncStateView | null> {
  try {
    const row = await prisma.swiftPosPromotionSyncState.findUnique({ where: { venueId } })
    return promotionSyncStateView(row, now)
  } catch {
    return null
  }
}

function definitionData(def: SwiftPosPromotionDefinition) {
  return {
    section: def.section,
    externalId: def.externalId,
    name: def.name,
    kind: def.kind,
    active: def.active,
    startsOn: def.startsOn,
    endsOn: def.endsOn,
    daysOfWeek: def.daysOfWeek,
    startTime: def.startTime,
    endTime: def.endTime,
    locations: def.locations,
    priceLevels: def.priceLevels,
    familyId: def.familyId,
    detail: def.detail as Prisma.InputJsonValue,
    raw: def.raw as Prisma.InputJsonValue,
  }
}

function failure(
  state: Exclude<SwiftPosPromotionSyncState, 'OK'>,
  error: string,
  syncState: VenuePromotionSyncStateView | null,
  options: { authFailed?: boolean; truncated?: boolean } = {},
): SyncVenuePromotionsResult {
  return {
    state,
    error,
    authFailed: options.authFailed === true,
    counts: null,
    sectionCounts: null,
    truncated: options.truncated === true,
    syncState,
  }
}

/**
 * Sync one consumer venue's promotion definitions from SwiftDOSnet
 * `GET /api/promotions`. Read-only against SwiftPOS; local writes happen in
 * one transaction. Returns an honest state (never throws a vendor error):
 * `OK | NOT_AVAILABLE | AUTH_FAILED | FAILED | BUSY`.
 */
export async function syncVenuePromotions(input: {
  venueId: string
  trigger?: SwiftPosPromotionSyncTrigger
  now?: Date
}): Promise<SyncVenuePromotionsResult> {
  const now = input.now ?? new Date()
  const trigger = input.trigger ?? 'MANUAL'

  const venue = await prisma.venue.findUnique({
    where: { id: input.venueId },
    select: SWIFTPOS_CONSUMER_SELECT,
  })
  if (!venue) return failure('FAILED', 'VENUE NOT FOUND', null)

  const resolved = await resolveSwiftPosVenue(input.venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  if (!resolved.ok) return failure('FAILED', resolved.error, null)
  if (!resolved.context.connection || !resolved.context.baseUrl) {
    return failure('FAILED', SWIFTPOS_PROMOTIONS_NOT_CONNECTED_MESSAGE, null)
  }
  const connection = resolved.context.connection

  const identity = await resolveSwiftPosIdentity(connection)
  if (!identity.canProceed) {
    if (identity.status === 'AUTH_REQUIRED') {
      return failure('AUTH_FAILED', identity.message, null, { authFailed: true })
    }
    return failure('FAILED', identity.message, null)
  }

  let claim: { ok: true; token: string } | { ok: false }
  try {
    claim = await claimSyncLock(input.venueId, trigger, now)
  } catch {
    return failure('FAILED', 'COULD NOT START SWIFT POS PROMOTIONS SYNC', null)
  }
  if (!claim.ok) {
    return failure('BUSY', SWIFTPOS_PROMOTIONS_BUSY_MESSAGE, await readStateView(input.venueId, now))
  }
  const token = claim.token

  try {
    let parsed: ParsedSwiftPosPromotions
    try {
      parsed = await fetchPromotions(connection)
    } catch (error) {
      if (isSwiftPosAuthFailure(error)) {
        await persistState(input.venueId, token, {
          lastAttemptAt: now,
          lastStatus: 'AUTH_FAILED',
          lastError: SWIFTPOS_AUTH_FAILED_MESSAGE,
          lastTrigger: trigger,
        })
        return failure('AUTH_FAILED', SWIFTPOS_AUTH_FAILED_MESSAGE, await readStateView(input.venueId, now), {
          authFailed: true,
        })
      }
      if (error instanceof SwiftPosHttpError && error.status === 404) {
        await persistState(input.venueId, token, {
          lastAttemptAt: now,
          lastStatus: 'NOT_AVAILABLE',
          lastError: SWIFTPOS_PROMOTIONS_UNAVAILABLE_MESSAGE,
          lastTrigger: trigger,
        })
        return failure(
          'NOT_AVAILABLE',
          SWIFTPOS_PROMOTIONS_UNAVAILABLE_MESSAGE,
          await readStateView(input.venueId, now),
        )
      }
      const message = `COULD NOT REACH SWIFTDOSNET: ${
        error instanceof Error ? error.message : String(error)
      }`
      await persistState(input.venueId, token, {
        lastAttemptAt: now,
        lastStatus: 'FAILED',
        lastError: message,
        lastTrigger: trigger,
      })
      return failure('FAILED', message, await readStateView(input.venueId, now))
    }

    if (!parsed.valid) {
      const message = parsed.error ?? SWIFTPOS_PROMOTIONS_UNEXPECTED_RESPONSE
      await persistState(input.venueId, token, {
        lastAttemptAt: now,
        lastStatus: 'FAILED',
        lastError: message,
        lastTrigger: trigger,
      })
      return failure('FAILED', message, await readStateView(input.venueId, now))
    }

    let existing: PromotionSyncExistingRow[]
    try {
      const rows = await prisma.swiftPosPromotion.findMany({
        where: { venueId: input.venueId },
        select: {
          id: true,
          section: true,
          externalId: true,
          name: true,
          kind: true,
          active: true,
          startsOn: true,
          endsOn: true,
          daysOfWeek: true,
          startTime: true,
          endTime: true,
          locations: true,
          priceLevels: true,
          familyId: true,
          detail: true,
          raw: true,
          deletedAt: true,
        },
      })
      existing = rows.map((row) => ({
        ...row,
        section: row.section as SwiftPosPromotionSection,
      }))
    } catch {
      const message = 'COULD NOT LOAD SWIFT POS PROMOTIONS'
      await persistState(input.venueId, token, {
        lastAttemptAt: now,
        lastStatus: 'FAILED',
        lastError: message,
        lastTrigger: trigger,
      })
      return failure('FAILED', message, await readStateView(input.venueId, now))
    }

    const plan = planPromotionSync(existing, parsed)
    const sectionCounts = parsed.counts
    const total = parsed.total

    try {
      await prisma.$transaction(async (tx) => {
        for (const def of plan.create) {
          await tx.swiftPosPromotion.create({
            data: {
              venueId: input.venueId,
              ...definitionData(def),
              lastSyncedAt: now,
            },
          })
        }
        for (const entry of plan.update) {
          await tx.swiftPosPromotion.update({
            where: { id: entry.id },
            data: {
              ...definitionData(entry.definition),
              lastSyncedAt: now,
              deletedAt: null,
            },
          })
        }
        if (plan.deactivateIds.length > 0) {
          await tx.swiftPosPromotion.updateMany({
            where: { venueId: input.venueId, id: { in: plan.deactivateIds } },
            data: { deletedAt: now },
          })
        }
        // Every live row was verified by this sync (unchanged rows included).
        await tx.swiftPosPromotion.updateMany({
          where: { venueId: input.venueId, deletedAt: null },
          data: { lastSyncedAt: now },
        })
        await tx.swiftPosPromotionSyncState.updateMany({
          where: { venueId: input.venueId, runningToken: token },
          data: {
            lastAttemptAt: now,
            lastSuccessAt: now,
            lastStatus: 'OK',
            lastError: null,
            lastTrigger: trigger,
            definitionCount: total,
            sectionCounts: sectionCounts as unknown as Prisma.InputJsonValue,
          },
        })
      })
    } catch (error) {
      console.error('swiftpos promotion sync persist failed:', error)
      const message = 'COULD NOT SAVE SWIFT POS PROMOTIONS'
      await persistState(input.venueId, token, {
        lastAttemptAt: now,
        lastStatus: 'FAILED',
        lastError: message,
        lastTrigger: trigger,
      })
      return failure('FAILED', message, await readStateView(input.venueId, now))
    }

    return {
      state: 'OK',
      error: null,
      authFailed: false,
      counts: { ...plan.counts, total },
      sectionCounts,
      truncated: parsed.truncated,
      syncState: await readStateView(input.venueId, now),
    }
  } finally {
    await releaseSyncLock(input.venueId, token)
  }
}
