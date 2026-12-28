/**
 * Pure copy/paste + duplicate helpers for floor-plan setup items (#635).
 *
 * Duplicates always get fresh client ids, optionally a fresh table number from
 * the furniture pool, a grid offset and (optionally) a fresh group id so a copy
 * never silently joins the original's table group.
 */

import type { SetupItemInput } from '@hospo-ops/types'
import { clampDragDelta, type Placement } from '@/lib/floorplan-pointer'

export interface CloneSetupOptions {
  makeId: (index: number) => string
  offsetX?: number
  offsetY?: number
  roomWidth?: number
  roomDepth?: number
  /**
   * Return the new assigned number for a clone. `undefined` keeps the original
   * number/label (furniture without a number pool); `null` clears it.
   */
  nextNumber?: (item: SetupItemInput, existing: SetupItemInput[]) => string | null | undefined
  /** Map a clone's old group id to a fresh temp group id; omit/null clears it. */
  remapGroupId?: (oldGroupId: string) => string | null
}

function cloneItem(item: SetupItemInput): SetupItemInput {
  return JSON.parse(JSON.stringify(item)) as SetupItemInput
}

/**
 * Clone `source` placements into the current layout. `existing` is the full
 * current item list (used for table-number allocation and room clamping).
 */
export function cloneSetupItems(
  source: SetupItemInput[],
  existing: SetupItemInput[],
  opts: CloneSetupOptions,
): SetupItemInput[] {
  if (source.length === 0) return []
  const ox = opts.offsetX ?? 0
  const oy = opts.offsetY ?? 0
  // `pool` grows as each clone claims a table number so two copies never pick
  // the same number.
  const pool: SetupItemInput[] = [...existing]
  const groupMap = new Map<string, string>()

  const clones = source.map((original, index) => {
    const clone = cloneItem(original)
    clone.id = opts.makeId(index)
    clone.x = original.x + ox
    clone.y = original.y + oy

    if (opts.nextNumber) {
      const next = opts.nextNumber(original, pool)
      if (next !== undefined) {
        clone.assignedNumber = next
        clone.label = next ?? null
      }
    }

    const oldGroup = clone.tableGroupId ?? null
    if (oldGroup) {
      if (opts.remapGroupId) {
        let mapped = groupMap.get(oldGroup)
        if (mapped === undefined) {
          const nextGroup = opts.remapGroupId(oldGroup)
          if (nextGroup) groupMap.set(oldGroup, nextGroup)
          mapped = nextGroup || undefined
        }
        clone.tableGroupId = mapped ?? null
      } else {
        clone.tableGroupId = null
      }
    }

    pool.push(clone)
    return clone
  })

  if (
    typeof opts.roomWidth === 'number' &&
    typeof opts.roomDepth === 'number' &&
    opts.roomWidth > 0 &&
    opts.roomDepth > 0
  ) {
    const placements: Placement[] = clones.map((c) => ({
      x: c.x, y: c.y, width: c.width, depth: c.depth, rotation: c.rotation ?? 0,
    }))
    const shift = clampDragDelta(placements, 0, 0, opts.roomWidth, opts.roomDepth)
    if (shift.x !== 0 || shift.y !== 0) {
      for (const c of clones) {
        c.x += shift.x
        c.y += shift.y
      }
    }
  }
  return clones
}

/** Snapshot the selected placements for the in-memory clipboard. */
export function selectedSetupItems(items: SetupItemInput[], selectedIds: Iterable<string>): SetupItemInput[] {
  const ids = new Set(selectedIds)
  return items.filter((i) => ids.has(i.id)).map(cloneItem)
}
