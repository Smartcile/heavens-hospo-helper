// Server-side loader for the HHH-local KVS line states (#396).
//
// SwiftDOSnet has no KVS ticket data; per-dish COOK/READY/SERVED state lives
// in `SwiftPosDocketLineState`, keyed by venue + source + transaction id +
// line key. Reads are merged AFTER the ~4 s vendor cache in
// `lib/swiftpos-dockets.server.ts`, so a status change is visible on the next
// poll instead of waiting for the vendor cache to expire. Nothing is written
// back to SwiftPOS.
//
// Server-only: imports Prisma, never import from a client component.

import { prisma } from '@hospo-ops/db'
import { isKitchenStatus, type KitchenStatusValue } from '@/lib/kitchen-status'
import {
  DOCKET_LINE_STATE_RETENTION_DAYS,
  docketStateKey,
  type DocketSource,
} from '@/lib/swiftpos-dockets'

export interface DocketLineStateView {
  status: KitchenStatusValue
  /** ISO instant of the status change. */
  statusAt: string | null
  statusById: string | null
  statusByName: string | null
}

export interface DocketLineStateQuery {
  openTableTransactionIds: readonly string[]
  straightTransactionIds: readonly string[]
}

function isoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function uniqueIds(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))]
}

/**
 * Load the live (non-soft-deleted) line states for the tickets currently on
 * the board. Returns a `Map` keyed by `docketStateKey(source, txn, lineKey)`.
 * A separate batched staff lookup resolves the plain `statusById` attribution
 * into the `BY <name>` label.
 */
export async function loadDocketLineStates(
  venueId: string,
  query: DocketLineStateQuery,
): Promise<Map<string, DocketLineStateView>> {
  const openIds = uniqueIds(query.openTableTransactionIds)
  const straightIds = uniqueIds(query.straightTransactionIds)
  if (openIds.length === 0 && straightIds.length === 0) return new Map()

  const rows = await prisma.swiftPosDocketLineState.findMany({
    where: {
      venueId,
      deletedAt: null,
      OR: [
        ...(openIds.length > 0
          ? [{ source: 'OPEN_TABLE', transactionId: { in: openIds } }]
          : []),
        ...(straightIds.length > 0
          ? [{ source: 'STRAIGHT', transactionId: { in: straightIds } }]
          : []),
      ],
    },
    select: {
      source: true,
      transactionId: true,
      lineKey: true,
      status: true,
      statusAt: true,
      statusById: true,
    },
  })

  const staffIds = uniqueIds(
    rows
      .map((row) => row.statusById)
      .filter((id): id is string => typeof id === 'string'),
  )
  const staff = staffIds.length
    ? await prisma.staff.findMany({
        where: { id: { in: staffIds } },
        select: { id: true, firstName: true, lastName: true },
      })
    : []
  const nameById = new Map(
    staff.map((person) => [person.id, `${person.firstName} ${person.lastName}`.trim()]),
  )

  const map = new Map<string, DocketLineStateView>()
  for (const row of rows) {
    const source: DocketSource = row.source === 'STRAIGHT' ? 'STRAIGHT' : 'OPEN_TABLE'
    const status: KitchenStatusValue = isKitchenStatus(row.status) ? row.status : 'PENDING'
    if (status === 'PENDING') continue
    map.set(docketStateKey(source, row.transactionId, row.lineKey), {
      status,
      statusAt: isoOrNull(row.statusAt),
      statusById: row.statusById ?? null,
      statusByName:
        row.statusById && nameById.has(row.statusById)
          ? nameById.get(row.statusById) ?? null
          : null,
    })
  }
  return map
}

export interface DocketLineStatePruneResult {
  /** Live rows soft-deleted by this run. */
  pruned: number
  olderThanDays: number
  cutoff: Date
}

/**
 * Soft-delete stale `SwiftPosDocketLineState` rows (#415 item 4). The default
 * 7-day retention stays safely beyond the 24 h paid ALL-LINES cap, so a
 * completed straight ticket cannot resurface before its state is pruned.
 * Soft delete only — never a hard delete; the `(venueId, updatedAt)` index
 * covers the scan.
 */
export async function pruneDocketLineStates(
  options: { olderThanDays?: number; now?: Date } = {},
): Promise<DocketLineStatePruneResult> {
  const requested = options.olderThanDays ?? DOCKET_LINE_STATE_RETENTION_DAYS
  const olderThanDays = Number.isFinite(requested)
    ? Math.max(1, Math.trunc(requested))
    : DOCKET_LINE_STATE_RETENTION_DAYS
  const now = options.now ?? new Date()
  const cutoff = new Date(now.getTime() - olderThanDays * 24 * 60 * 60 * 1000)
  const result = await prisma.swiftPosDocketLineState.updateMany({
    where: { deletedAt: null, updatedAt: { lt: cutoff } },
    data: { deletedAt: now },
  })
  return { pruned: result.count, olderThanDays, cutoff }
}
