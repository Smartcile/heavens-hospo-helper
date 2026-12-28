import { describe, it, expect } from 'vitest'
import { emptyHistory, pushHistory, undoHistory, redoHistory, remapHistoryIds, HISTORY_LIMIT } from './floorplan-history'

interface Snapshot {
  elements: { id: string; x: number }[]
  setupItems: { id: string; rotation: number }[]
  zones: { id: string; width: number }[]
}

const base: Snapshot = {
  elements: [{ id: 'e1', x: 0 }],
  setupItems: [{ id: 's1', rotation: 0 }],
  zones: [{ id: 'z1', width: 100 }],
}

describe('floorplan history', () => {
  it('starts empty', () => {
    const h = emptyHistory<Snapshot>()
    expect(h.past).toHaveLength(0)
    expect(h.future).toHaveLength(0)
  })

  it('undoes a move, a resize, a rotate and a delete in order', () => {
    const h = emptyHistory<Snapshot>()
    const states: Snapshot[] = [
      base,
      { ...base, elements: [{ id: 'e1', x: 50 }] },            // move
      { ...base, elements: [{ id: 'e1', x: 50 }], zones: [{ id: 'z1', width: 200 }] }, // resize
      { ...base, elements: [{ id: 'e1', x: 50 }], zones: [{ id: 'z1', width: 200 }], setupItems: [{ id: 's1', rotation: 90 }] }, // rotate
      { ...base, elements: [], zones: [{ id: 'z1', width: 200 }], setupItems: [{ id: 's1', rotation: 90 }] }, // delete
    ]
    // push the state *before* each mutation, as the editor does
    for (let i = 0; i < states.length - 1; i++) pushHistory(h, states[i])

    let current = states[states.length - 1]
    const visited: Snapshot[] = []
    for (let i = states.length - 2; i >= 0; i--) {
      const prev = undoHistory(h, current)
      expect(prev).not.toBeNull()
      current = prev as Snapshot
      visited.push(current)
    }
    expect(visited).toEqual([states[3], states[2], states[1], states[0]])
    expect(current.elements).toEqual([{ id: 'e1', x: 0 }])
    expect(current.setupItems).toEqual([{ id: 's1', rotation: 0 }])
    expect(undoHistory(h, current)).toBeNull()
  })

  it('redo replays what undo took away', () => {
    const h = emptyHistory<Snapshot>()
    const moved: Snapshot = { ...base, elements: [{ id: 'e1', x: 50 }] }
    pushHistory(h, base)
    const undone = undoHistory(h, moved)
    expect(undone).toEqual(base)
    const redone = redoHistory(h, base)
    expect(redone).toEqual(moved)
    expect(redoHistory(h, moved)).toBeNull()
  })

  it('a new mutation after undo forks history (drops redo)', () => {
    const h = emptyHistory<Snapshot>()
    pushHistory(h, base)
    undoHistory(h, { ...base, elements: [{ id: 'e1', x: 50 }] })
    expect(h.future).toHaveLength(1)
    pushHistory(h, base)
    expect(h.future).toHaveLength(0)
  })

  it('caps the stack', () => {
    const h = emptyHistory<Snapshot>()
    for (let i = 0; i < HISTORY_LIMIT + 20; i++) pushHistory(h, base)
    expect(h.past).toHaveLength(HISTORY_LIMIT)
  })
})

describe('remapHistoryIds', () => {
  interface IdSnapshot {
    elements: { id?: string; _clientId?: string; x: number }[]
    setupItems: { id: string; tableGroupId?: string | null }[]
    zones: { id: string }[]
  }

  it('rewrites temp element, setup item and group ids in past and future snapshots', () => {
    const before: IdSnapshot = {
      elements: [{ id: 'new_1', _clientId: 'new_1', x: 0 }],
      setupItems: [{ id: 'new_setup_1', tableGroupId: 'new_group_1' }],
      zones: [{ id: 'z1' }],
    }
    const after: IdSnapshot = {
      elements: [{ id: 'new_1', x: 10 }],
      setupItems: [{ id: 'new_setup_2', tableGroupId: 'g1' }],
      zones: [{ id: 'z1' }],
    }
    const h = emptyHistory<IdSnapshot>()
    pushHistory(h, before)
    pushHistory(h, after)
    // Undo moves the most recent snapshot (after) into the future branch,
    // leaving `before` in past, so both stacks are exercised.
    undoHistory(h, { ...after })
    expect(h.past).toHaveLength(1)
    expect(h.future).toHaveLength(1)

    remapHistoryIds(h, new Map([
      ['new_1', 'db-el-1'],
      ['new_setup_1', 'db-s1'],
      ['new_setup_2', 'db-s2'],
      ['new_group_1', 'db-g1'],
    ]))

    expect(h.past[0].elements[0].id).toBe('db-el-1')
    expect(h.past[0].elements[0]._clientId).toBeUndefined()
    expect(h.past[0].setupItems[0]).toEqual({ id: 'db-s1', tableGroupId: 'db-g1' })
    // Future snapshot remapped too, so redo cannot resurrect a temp id.
    expect(h.future[0].elements[0].id).toBe('db-el-1')
    expect(h.future[0].setupItems[0]).toEqual({ id: 'db-s2', tableGroupId: 'g1' })
  })

  it('leaves real ids untouched and is a no-op for an empty map', () => {
    const h = emptyHistory<IdSnapshot>()
    const s: IdSnapshot = {
      elements: [{ id: 'el-1', x: 0 }],
      setupItems: [{ id: 'item-1', tableGroupId: 'g-real' }],
      zones: [],
    }
    pushHistory(h, s)
    remapHistoryIds(h, new Map())
    expect(h.past[0].setupItems[0].id).toBe('item-1')
    remapHistoryIds(h, new Map([['other', 'x']]))
    expect(h.past[0].elements[0]).toEqual({ id: 'el-1', x: 0 })
  })
})
