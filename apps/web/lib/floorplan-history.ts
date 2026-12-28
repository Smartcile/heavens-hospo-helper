/**
 * A tiny undo/redo stack for the floor-plan editor.
 *
 * The editor keeps one snapshot of `{ elements, setupItems, zones }` per
 * geometry mutation. Pulling the stack mechanics out of the component makes the
 * "every change can be undone" rule testable without rendering Pixi: the
 * component only has to call `pushHistory` **before** it mutates.
 *
 * Prisma-free and client-safe.
 */

export interface HistoryStack<T> {
  past: T[]
  future: T[]
}

/** Keep history bounded so a long editing session cannot grow without limit. */
export const HISTORY_LIMIT = 100

export function emptyHistory<T>(): HistoryStack<T> {
  return { past: [], future: [] }
}

/**
 * Record the state *before* a mutation and drop any redo branch. New work after
 * an undo forks history, which is the expected behaviour.
 */
export function pushHistory<T>(stack: HistoryStack<T>, snapshot: T): void {
  stack.past.push(snapshot)
  while (stack.past.length > HISTORY_LIMIT) stack.past.shift()
  stack.future = []
}

/** Pop the previous snapshot and stash `current` for redo. Null when empty. */
export function undoHistory<T>(stack: HistoryStack<T>, current: T): T | null {
  if (stack.past.length === 0) return null
  const previous = stack.past.pop() as T
  stack.future.push(current)
  return previous
}

/** Re-apply the next snapshot and stash `current` for undo. Null when empty. */
export function redoHistory<T>(stack: HistoryStack<T>, current: T): T | null {
  if (stack.future.length === 0) return null
  const next = stack.future.pop() as T
  stack.past.push(current)
  return next
}

/** The fields of a history snapshot that can carry client temp ids. */
export interface HistorySnapshotIds {
  elements?: { id?: string; _clientId?: string }[]
  setupItems?: { id: string; tableGroupId?: string | null }[]
  zones?: { id: string }[]
}

/**
 * Rewrite temp client ids (`new_*`, `new_setup_*`, `new_group_*`) to their
 * newly-saved DB ids across every past/future snapshot.
 *
 * SAVE remaps the live state from temp ids to real ids; without remapping the
 * stack too, undoing after a save would resurrect temp ids that no longer match
 * anything (and a second save would create duplicates). Mutates the snapshots
 * in place and returns the stack.
 */
export function remapHistoryIds<T extends HistorySnapshotIds>(
  stack: HistoryStack<T>,
  idMap: Map<string, string>,
): HistoryStack<T> {
  if (idMap.size === 0) return stack
  const remap = (snapshot: T) => {
    for (const el of snapshot.elements ?? []) {
      const key = el._clientId ?? el.id
      const mapped = (key && idMap.get(key)) || (el.id && idMap.get(el.id))
      if (mapped) {
        el.id = mapped
        delete el._clientId
      }
    }
    for (const item of snapshot.setupItems ?? []) {
      const mapped = idMap.get(item.id)
      if (mapped) item.id = mapped
      if (item.tableGroupId) {
        const mappedGroup = idMap.get(item.tableGroupId)
        if (mappedGroup) item.tableGroupId = mappedGroup
      }
    }
    for (const zone of snapshot.zones ?? []) {
      const mapped = idMap.get(zone.id)
      if (mapped) zone.id = mapped
    }
  }
  stack.past.forEach(remap)
  stack.future.forEach(remap)
  return stack
}
