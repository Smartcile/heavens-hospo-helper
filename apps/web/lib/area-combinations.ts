// Combined rooms (#304) — pure, Prisma-free.
//
// A combined room is an ordinary `Area` whose live `AreaCombinationItem` rows
// name two or more component rooms. There is NO flag: "combined" is derived
// from the links, so the join and the label can never disagree.
//
// Rules (kept here so POST, PUT and the editors cannot drift):
// - at least two components (an incomplete pair reads as INCOMPLETE, not plain)
// - one level only — a room that already has components cannot be a component,
//   and a room that is a component cannot gain components
// - a component may belong to several combinations
// - a room cannot be combined with itself
//
// The server half (`area-combinations.server.ts`) loads the candidate rooms and
// performs the writes.

export interface CombinationRoomRef {
  id: string
  name: string
  colour?: string | null
  isActive?: boolean
}

export interface CombinationRoomLike {
  id: string
  name: string
  isActive?: boolean
  components?: Array<{ id: string; name?: string }>
  usedIn?: Array<{ id: string; name: string }>
}

export const COMBINATION_MIN_COMPONENTS = 2

/** Normalise a `componentAreaIds` payload: strings only, trimmed, de-duped. */
export function normaliseComponentAreaIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const ids: string[] = []
  for (const raw of value) {
    if (typeof raw !== 'string') continue
    const id = raw.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

/** A room with at least one live component is a combination (complete or not). */
export function isCombination(room: Pick<CombinationRoomLike, 'components'>): boolean {
  return (room.components?.length ?? 0) > 0
}

/** A complete combination: two or more live components. */
export function isCompleteCombination(room: Pick<CombinationRoomLike, 'components'>): boolean {
  return (room.components?.length ?? 0) >= COMBINATION_MIN_COMPONENTS
}

/** A combination that dropped to exactly one component after a room was removed. */
export function isIncompleteCombination(room: Pick<CombinationRoomLike, 'components'>): boolean {
  return (room.components?.length ?? 0) === 1
}

export interface CombinationValidationInput {
  /** The room being edited (PUT). Never a component of itself. */
  selfId?: string | null
  componentIds: string[]
  /** The selected ids resolved against the venue (live, visible rooms only). */
  rooms: Array<{ id: string; name: string; isActive: boolean; components?: Array<{ id: string }> }>
  /** Live combinations already containing the edited room (PUT only). */
  selfUsedIn?: Array<{ id: string; name: string }>
  /** Live component ids already linked to the edited room (PUT only). */
  existingComponentIds?: string[]
}

/**
 * Validate a non-empty component set. Returns an uppercase, user-facing error
 * or null when the set is acceptable. An empty set is always acceptable (it
 * clears the combination) and is handled by the caller.
 *
 * An existing live link resubmitted unchanged is kept even when its room is no
 * longer venue-visible: validation applies to new additions only, so a stale
 * component can never make a combination permanently unsaveable.
 */
export function validateCombinationComponents(input: CombinationValidationInput): string | null {
  const { selfId, componentIds, rooms, selfUsedIn, existingComponentIds } = input
  if (componentIds.length === 0) return null

  if (selfId && componentIds.includes(selfId)) {
    return 'A ROOM CANNOT BE COMBINED WITH ITSELF'
  }
  if (componentIds.length < COMBINATION_MIN_COMPONENTS) {
    return 'A COMBINATION NEEDS AT LEAST TWO ROOMS'
  }

  const existing = new Set(existingComponentIds ?? [])
  const byId = new Map(rooms.map((room) => [room.id, room]))
  for (const id of componentIds) {
    const room = byId.get(id)
    if (!room) {
      if (selfId && existing.has(id)) continue
      return 'ROOM NOT FOUND IN THIS VENUE'
    }
    if (!room.isActive) return 'ROOM INACTIVE — ACTIVATE IT FIRST'
    if ((room.components?.length ?? 0) > 0) {
      return 'ROOM IS ALREADY A COMBINATION — ONE LEVEL ONLY'
    }
  }

  if ((selfUsedIn?.length ?? 0) > 0) {
    return `THIS ROOM IS PART OF ${selfUsedIn![0].name} — A COMBINATION CANNOT BE A COMPONENT`
  }

  return null
}

/**
 * One-line label for a room picker. A plain room reads `NAME`; a combined room
 * names up to three components then a `+N` remainder, e.g.
 * `RESTAURANT (MAIN DINING + BAR + DECK +1)`.
 */
export function areaOptionLabel(
  room: { name: string; components?: Array<{ name: string }> | null },
  maxComponents = 3,
): string {
  const components = room.components ?? []
  if (components.length === 0) return room.name
  const shown = components.slice(0, Math.max(1, maxComponents)).map((c) => c.name)
  const extra = components.length - shown.length
  return `${room.name} (${shown.join(' + ')}${extra > 0 ? ` +${extra}` : ''})`
}

/** `A + B + C` under a room name, capped at three then `+N`. */
export function componentNamesLabel(
  components: Array<{ name: string }> | null | undefined,
  maxComponents = 3,
): string {
  const rows = components ?? []
  const shown = rows.slice(0, Math.max(1, maxComponents)).map((c) => c.name)
  const extra = rows.length - shown.length
  return `${shown.join(' + ')}${extra > 0 ? ` +${extra}` : ''}`
}

/**
 * Rooms a combination editor may offer as components: everything except the
 * room itself and rooms that are already a combination (one level only).
 */
export function componentPickerRooms<T extends CombinationRoomLike>(
  rooms: T[],
  selfId?: string | null,
): T[] {
  return rooms.filter((room) => room.id !== selfId && !isCombination(room))
}

export interface AreaLinkRow {
  id: string
  name: string
}

/**
 * The rooms a save in `area` occupies (#305): the room itself; its components
 * when it is a combined room; and the combinations it belongs to when it is a
 * component. Siblings never block. Deduped, self first.
 */
export function occupancyFamily(
  area: AreaLinkRow,
  components: AreaLinkRow[],
  parents: AreaLinkRow[],
): AreaLinkRow[] {
  const out: AreaLinkRow[] = [area]
  const seen = new Set([area.id])
  for (const row of [...components, ...parents]) {
    if (!row || seen.has(row.id)) continue
    seen.add(row.id)
    out.push(row)
  }
  return out
}
