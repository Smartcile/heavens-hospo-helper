import { describe, it, expect } from 'vitest'
import type { SetupItemInput } from '@hospo-ops/types'
import { cloneSetupItems, selectedSetupItems } from './floorplan-edit'

function item(id: string, over: Partial<SetupItemInput> = {}): SetupItemInput {
  return {
    id,
    furnitureItemId: 'f1',
    x: 0,
    y: 0,
    rotation: 0,
    width: 80,
    depth: 80,
    label: id,
    assignedNumber: null,
    chairs: null,
    ...over,
  }
}

describe('cloneSetupItems', () => {
  it('gives every duplicate a fresh id and a grid offset', () => {
    const existing = [item('a', { x: 10, y: 20 })]
    const clones = cloneSetupItems(existing, existing, {
      makeId: (i) => `new_setup_${i + 1}`,
      offsetX: 50,
      offsetY: 50,
    })
    expect(clones).toHaveLength(1)
    expect(clones[0].id).toBe('new_setup_1')
    expect(clones[0].x).toBe(60)
    expect(clones[0].y).toBe(70)
  })

  it('allocates fresh table numbers and labels from the pool', () => {
    const existing = [
      item('a', { assignedNumber: '1', label: '1' }),
      item('b', { assignedNumber: '2', label: '2' }),
    ]
    const pool = ['1', '2', '3']
    const clones = cloneSetupItems(existing, existing, {
      makeId: (i) => `new_setup_${i + 1}`,
      nextNumber: (_src, all) => {
        const used = new Set(all.map((i) => i.assignedNumber).filter(Boolean))
        return pool.find((n) => !used.has(n)) ?? null
      },
    })
    expect(clones.map((c) => c.id)).toEqual(['new_setup_1', 'new_setup_2'])
    expect(clones.map((c) => c.assignedNumber)).toEqual(['3', null])
    expect(clones.map((c) => c.label)).toEqual(['3', null])
  })

  it('keeps the original number when nextNumber returns undefined (no pool)', () => {
    const existing = [item('a', { assignedNumber: '7', label: '7' })]
    const clones = cloneSetupItems(existing, existing, {
      makeId: () => 'new_setup_1',
      nextNumber: () => undefined,
    })
    expect(clones[0].assignedNumber).toBe('7')
    expect(clones[0].label).toBe('7')
  })

  it('clears or remaps a copied table group so copies do not join the original', () => {
    const existing = [
      item('a', { tableGroupId: 'g1' }),
      item('b', { tableGroupId: 'g1' }),
    ]
    const cleared = cloneSetupItems(existing, existing, { makeId: (i) => `c${i}` })
    expect(cleared.every((c) => c.tableGroupId === null)).toBe(true)

    let n = 0
    const remapped = cloneSetupItems(existing, existing, {
      makeId: (i) => `c${i}`,
      remapGroupId: () => `new_group_${++n}`,
    })
    expect(remapped[0].tableGroupId).toMatch(/^new_group_/)
    expect(remapped[0].tableGroupId).toBe(remapped[1].tableGroupId)
  })

  it('deep-clones chairs and clamps the copy inside the room', () => {
    const existing = [item('a', { x: 150, y: 100, chairs: [{ id: 'c0', t: 0.5 }] })]
    const clones = cloneSetupItems(existing, existing, {
      makeId: () => 'n1',
      offsetX: 100,
      offsetY: 100,
      roomWidth: 200,
      roomDepth: 150,
    })
    expect(clones[0].x).toBe(120)
    expect(clones[0].y).toBe(70)
    clones[0].chairs![0].t = 0.9
    expect(existing[0].chairs![0].t).toBe(0.5)
  })

  it('returns nothing when the source is empty', () => {
    expect(cloneSetupItems([], [item('a')], { makeId: () => 'x' })).toEqual([])
  })
})

describe('selectedSetupItems', () => {
  it('snapshots only the selected placements as independent copies', () => {
    const items = [item('a'), item('b')]
    const clip = selectedSetupItems(items, ['b'])
    expect(clip.map((i) => i.id)).toEqual(['b'])
    clip[0].x = 99
    expect(items[1].x).toBe(0)
  })
})
