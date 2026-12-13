// Server half of combined rooms (#304). Loads the candidate rooms, validates
// them through the pure rules in `area-combinations.ts`, and owns the two
// writes every caller shares: replace a combination's component set and detach
// a deleted room's links. Routes call these so POST, PUT and both delete paths
// cannot drift.

import { prisma, type Prisma } from '@hospo-ops/db'
import { areaScopeWhereForVenue } from '@/lib/venue-sharing.server'
import {
  normaliseComponentAreaIds,
  validateCombinationComponents,
} from '@/lib/area-combinations'

export interface CombinationRoomRow {
  id: string
  name: string
  isActive: boolean
  components: Array<{ id: string }>
}

/** Live rooms the venue can see (owned + shared) with their live component count. */
export async function loadComponentRooms(
  venueId: string,
  ids: readonly string[],
): Promise<CombinationRoomRow[]> {
  if (ids.length === 0) return []
  return prisma.area.findMany({
    where: {
      id: { in: [...ids] },
      deletedAt: null,
      ...(await areaScopeWhereForVenue(venueId)),
    },
    select: {
      id: true,
      name: true,
      isActive: true,
      components: { where: { deletedAt: null }, select: { id: true } },
    },
  })
}

/** Live combinations a room is already a component of. */
export async function loadCombinationParents(
  areaId: string,
): Promise<Array<{ id: string; name: string }>> {
  const links = await prisma.areaCombinationItem.findMany({
    where: {
      componentAreaId: areaId,
      deletedAt: null,
      combinationArea: { deletedAt: null },
    },
    select: { combinationArea: { select: { id: true, name: true } } },
  })
  return links.map((link) => link.combinationArea)
}

/** Live component ids of a combination (used to spare a now-invisible link). */
export async function loadLiveComponentAreaIds(combinationAreaId: string): Promise<string[]> {
  const links = await prisma.areaCombinationItem.findMany({
    where: { combinationAreaId, deletedAt: null },
    select: { componentAreaId: true },
  })
  return links.map((link) => link.componentAreaId)
}

export type CombinationComponentsResult =
  | { ok: true; ids: string[] }
  | { ok: false; error: string }

/**
 * Normalise and validate a `componentAreaIds` payload for one venue. `[]` and
 * an omitted/null field both resolve to `[]` (the caller decides whether that
 * clears or is untouched); a non-empty set is validated against live, active,
 * venue-visible rooms. An existing live link that is resubmitted unchanged is
 * kept even when its room is no longer visible to this venue — otherwise a
 * stale component would make the combination permanently unsaveable.
 */
export async function resolveCombinationComponents(input: {
  venueId: string
  value: unknown
  selfId?: string | null
}): Promise<CombinationComponentsResult> {
  const ids = normaliseComponentAreaIds(input.value)
  if (ids.length === 0) return { ok: true, ids }

  const [rooms, selfUsedIn, existingComponentIds] = await Promise.all([
    loadComponentRooms(input.venueId, ids),
    input.selfId ? loadCombinationParents(input.selfId) : Promise.resolve([]),
    input.selfId ? loadLiveComponentAreaIds(input.selfId) : Promise.resolve([]),
  ])
  const error = validateCombinationComponents({
    selfId: input.selfId,
    componentIds: ids,
    rooms,
    selfUsedIn,
    existingComponentIds,
  })
  return error ? { ok: false, error } : { ok: true, ids }
}

/**
 * Replace a combination's live component set with exactly `componentIds`.
 * Removed links are soft-deleted; a re-added component revives its old row
 * (the `(combinationAreaId, componentAreaId)` unique key spans soft-deleted
 * rows, so a plain create would fail). `sortOrder` follows the submitted order.
 */
export async function applyAreaCombinationSet(
  tx: Prisma.TransactionClient,
  combinationAreaId: string,
  componentIds: readonly string[],
): Promise<void> {
  const ids = [...componentIds]
  await tx.areaCombinationItem.updateMany({
    where: {
      combinationAreaId,
      deletedAt: null,
      ...(ids.length > 0 ? { componentAreaId: { notIn: ids } } : {}),
    },
    data: { deletedAt: new Date() },
  })
  for (let index = 0; index < ids.length; index++) {
    await tx.areaCombinationItem.upsert({
      where: {
        combinationAreaId_componentAreaId: {
          combinationAreaId,
          componentAreaId: ids[index],
        },
      },
      update: { deletedAt: null, sortOrder: index },
      create: {
        combinationAreaId,
        componentAreaId: ids[index],
        sortOrder: index,
      },
    })
  }
}

export interface CombinationDetachResult {
  /** Other combinations that lost the deleted room as a component. */
  combinationsAffected: number
  /** Affected combinations left with exactly one component, by name. */
  incomplete: string[]
}

/**
 * Soft-delete every live link touching a room (as a combination and as a
 * component) and report which other combinations lost it. REHOME never moves
 * these links — a component link is not a feed/event — so every delete path
 * calls this inside its transaction.
 */
export async function detachAreaCombinationLinks(
  tx: Prisma.TransactionClient,
  areaId: string,
): Promise<CombinationDetachResult> {
  const links = await tx.areaCombinationItem.findMany({
    where: {
      deletedAt: null,
      OR: [{ combinationAreaId: areaId }, { componentAreaId: areaId }],
    },
    select: {
      combinationAreaId: true,
      componentAreaId: true,
      combinationArea: { select: { id: true, name: true } },
    },
  })
  if (links.length === 0) return { combinationsAffected: 0, incomplete: [] }

  await tx.areaCombinationItem.updateMany({
    where: {
      deletedAt: null,
      OR: [{ combinationAreaId: areaId }, { componentAreaId: areaId }],
    },
    data: { deletedAt: new Date() },
  })

  // Only combinations that lost this room as a component can become
  // incomplete; the deleted room's own links simply vanish with it.
  const affected = new Map<string, string>()
  for (const link of links) {
    if (link.componentAreaId !== areaId) continue
    if (link.combinationAreaId === areaId) continue
    affected.set(link.combinationAreaId, link.combinationArea.name)
  }
  const incomplete: string[] = []
  for (const [combinationId, name] of affected) {
    const remaining = await tx.areaCombinationItem.count({
      where: { combinationAreaId: combinationId, deletedAt: null },
    })
    if (remaining === 1) incomplete.push(name)
  }
  return { combinationsAffected: affected.size, incomplete }
}

/** Prisma include shared by the area read payloads (components + usedIn). */
export const areaCombinationInclude = {
  components: {
    where: { deletedAt: null, componentArea: { deletedAt: null } },
    orderBy: { sortOrder: 'asc' as const },
    select: {
      componentArea: { select: { id: true, name: true, colour: true, isActive: true } },
    },
  },
  partOfCombinations: {
    where: { deletedAt: null, combinationArea: { deletedAt: null } },
    select: { combinationArea: { select: { id: true, name: true } } },
  },
}

/** Map the raw include relations onto the API shape. */
export function mapAreaCombinationLinks(area: {
  components?: Array<{ componentArea: { id: string; name: string; colour: string | null; isActive: boolean } }>
  partOfCombinations?: Array<{ combinationArea: { id: string; name: string } }>
}): {
  components: Array<{ id: string; name: string; colour: string | null; isActive: boolean }>
  usedIn: Array<{ id: string; name: string }>
} {
  return {
    components: (area.components ?? []).map((link) => link.componentArea),
    usedIn: (area.partOfCombinations ?? []).map((link) => link.combinationArea),
  }
}
