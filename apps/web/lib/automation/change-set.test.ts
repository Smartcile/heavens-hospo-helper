import { describe, expect, it } from 'vitest'
import {
  approvableChangeIds,
  canTransitionChange,
  canTransitionChangeSet,
  changeActionLabel,
  defaultApprovalSelection,
  deriveApprovalStatus,
  diffChange,
  formatDiffValue,
  groupChangesForReview,
  planChangeApproval,
  summariseChangeSet,
  targetKindLabel,
  type StatusLike,
} from './change-set'

function change(overrides: Partial<StatusLike> & { id: string }): StatusLike {
  return { status: 'PENDING', parentChangeId: null, exceptionCode: null, ...overrides }
}

describe('automation change-set transitions', () => {
  it('allows the documented change-set path and rejects skipping approval', () => {
    expect(canTransitionChangeSet('DRAFT', 'PENDING_APPROVAL')).toBe(true)
    expect(canTransitionChangeSet('PENDING_APPROVAL', 'APPROVED')).toBe(true)
    expect(canTransitionChangeSet('PENDING_APPROVAL', 'PARTIALLY_APPROVED')).toBe(true)
    expect(canTransitionChangeSet('PENDING_APPROVAL', 'REJECTED')).toBe(true)
    expect(canTransitionChangeSet('APPROVED', 'APPLIED')).toBe(true)
    expect(canTransitionChangeSet('DRAFT', 'APPLIED')).toBe(false)
    expect(canTransitionChangeSet('REJECTED', 'APPROVED')).toBe(false)
    expect(canTransitionChangeSet('APPLIED', 'FAILED')).toBe(false)
  })

  it('allows a change to be approved/rejected and later applied or failed', () => {
    expect(canTransitionChange('PENDING', 'APPROVED')).toBe(true)
    expect(canTransitionChange('PENDING', 'REJECTED')).toBe(true)
    expect(canTransitionChange('APPROVED', 'APPLIED')).toBe(true)
    expect(canTransitionChange('APPROVED', 'REJECTED')).toBe(true)
    expect(canTransitionChange('REJECTED', 'APPROVED')).toBe(false)
    expect(canTransitionChange('APPLIED', 'FAILED')).toBe(false)
  })
})

describe('automation change-set diffs', () => {
  it('returns no rows for equal payloads', () => {
    expect(diffChange({ number: 'INV-1', total: 10 }, { total: 10, number: 'INV-1' })).toEqual([])
    expect(diffChange(null, null)).toEqual([])
  })

  it('diffs only the changed top-level fields', () => {
    const diff = diffChange(
      { number: 'INV-1', total: 10, lines: [{ qty: 1 }] },
      { number: 'INV-2', total: 10, lines: [{ qty: 1 }] },
    )
    expect(diff).toEqual([{ field: 'number', before: 'INV-1', after: 'INV-2' }])
  })

  it('reports added and removed keys', () => {
    const diff = diffChange({ a: 1 }, { b: 2 })
    expect(diff).toEqual([
      { field: 'a', before: 1, after: undefined },
      { field: 'b', before: undefined, after: 2 },
    ])
  })

  it('compares nested objects as whole values', () => {
    const diff = diffChange({ header: { total: 10 } }, { header: { total: 12 } })
    expect(diff).toEqual([{ field: 'header', before: { total: 10 }, after: { total: 12 } }])
  })

  it('falls back to a value row for scalar payloads and formats values', () => {
    expect(diffChange('OLD', 'NEW')).toEqual([{ field: 'value', before: 'OLD', after: 'NEW' }])
    expect(formatDiffValue(null)).toBe('—')
    expect(formatDiffValue('TEXT')).toBe('TEXT')
    expect(formatDiffValue(12)).toBe('12')
    expect(formatDiffValue({ a: 1 })).toBe('{"a":1}')
  })
})

describe('automation change-set grouping and summary', () => {
  const parent = change({ id: 'p', status: 'PENDING' })
  const childA = change({ id: 'c1', parentChangeId: 'p', status: 'PENDING' })
  const childB = change({ id: 'c2', parentChangeId: 'p', status: 'APPROVED' })
  const orphan = change({ id: 'o', parentChangeId: 'missing', status: 'PENDING' })
  const exception = change({ id: 'x', status: 'PENDING', exceptionCode: 'AMBIGUOUS_ITEM' })

  it('groups children under their parent and surfaces orphans', () => {
    const { groups, orphans } = groupChangesForReview([childA, parent, childB, orphan])
    expect(groups).toHaveLength(1)
    expect(groups[0].change.id).toBe('p')
    expect(groups[0].children.map((c) => c.change.id)).toEqual(['c1', 'c2'])
    expect(groups[0].children.every((c) => c.depth === 1)).toBe(true)
    expect(orphans.map((c) => c.id)).toEqual(['o'])
  })

  it('sorts roots and children by sortOrder', () => {
    const { groups } = groupChangesForReview([
      { ...childB, sortOrder: 2 },
      { ...childA, sortOrder: 1 },
      { ...parent, sortOrder: 5 },
      { ...change({ id: 'z' }), sortOrder: 1 },
    ])
    expect(groups.map((g) => g.change.id)).toEqual(['z', 'p'])
    expect(groups[1].children.map((c) => c.change.id)).toEqual(['c1', 'c2'])
  })

  it('flattens depth-2+ descendants into the nearest root group with a depth marker', () => {
    const deep = change({ id: 'deep', parentChangeId: 'c1' })
    const deeper = change({ id: 'deeper', parentChangeId: 'deep' })
    const { groups, orphans } = groupChangesForReview([parent, childA, deep, deeper])
    expect(orphans).toEqual([])
    expect(groups).toHaveLength(1)
    expect(groups[0].children.map((c) => [c.change.id, c.depth])).toEqual([
      ['c1', 1],
      ['deep', 2],
      ['deeper', 3],
    ])
  })

  it('never hides a change: every input id appears exactly once in groups or orphans', () => {
    const deep = change({ id: 'deep', parentChangeId: 'c1' })
    const cyclicA = change({ id: 'ca', parentChangeId: 'cb' })
    const cyclicB = change({ id: 'cb', parentChangeId: 'ca' })
    const orphanDeep = change({ id: 'od', parentChangeId: 'orphan' })
    const input = [parent, childA, childB, orphan, deep, cyclicA, cyclicB, orphanDeep]
    const { groups, orphans } = groupChangesForReview(input)
    const seen = [
      ...groups.map((g) => g.change.id),
      ...groups.flatMap((g) => g.children.map((c) => c.change.id)),
      ...orphans.map((c) => c.id),
    ]
    expect(seen.sort()).toEqual(input.map((c) => c.id).sort())
    expect(new Set(seen).size).toBe(seen.length)
    expect(orphans.map((c) => c.id).sort()).toEqual(['ca', 'cb', 'o', 'od'])
  })

  it('counts statuses, roots/children, exceptions and approvable changes', () => {
    const summary = summariseChangeSet([parent, childA, childB, orphan, exception])
    expect(summary).toMatchObject({
      total: 5,
      roots: 2,
      children: 3,
      pending: 4,
      approved: 1,
      rejected: 0,
      exceptions: 1,
      approvable: 3,
    })
    expect(approvableChangeIds([parent, exception, childB])).toEqual(['p'])
  })
})

describe('automation default approval selection', () => {
  it('preselects a parent with its approvable children', () => {
    const parent = change({ id: 'p' })
    const child = change({ id: 'c', parentChangeId: 'p' })
    expect(defaultApprovalSelection([parent, child])).toEqual(['p', 'c'])
  })

  it('leaves an exception row and its children out of the batch', () => {
    const exception = change({ id: 'x', exceptionCode: 'AMBIGUOUS_ITEM' })
    const child = change({ id: 'c', parentChangeId: 'x' })
    expect(defaultApprovalSelection([exception, child])).toEqual([])
  })

  it('allows a child of an already-approved parent', () => {
    const parent = change({ id: 'p', status: 'APPROVED' })
    const child = change({ id: 'c', parentChangeId: 'p' })
    expect(defaultApprovalSelection([parent, child])).toEqual(['c'])
  })

  it('drops settled rows and unknown parents', () => {
    const settled = change({ id: 's', status: 'REJECTED' })
    const orphan = change({ id: 'o', parentChangeId: 'missing' })
    expect(defaultApprovalSelection([settled, orphan])).toEqual([])
  })
})

describe('automation change-set approval planning', () => {
  const parent = change({ id: 'p' })
  const child = change({ id: 'c', parentChangeId: 'p' })
  const child2 = change({ id: 'c2', parentChangeId: 'p' })
  const exception = change({ id: 'x', exceptionCode: 'AMBIGUOUS_ITEM' })

  it('approves a parent with its children and yields APPROVED', () => {
    const plan = planChangeApproval([parent, child, child2], { approve: ['p', 'c', 'c2'] })
    expect(plan.ok).toBe(true)
    expect(plan.approved.sort()).toEqual(['c', 'c2', 'p'])
    expect(plan.status).toBe('APPROVED')
  })

  it('refuses a child without its parent', () => {
    const plan = planChangeApproval([parent, child], { approve: ['c'] })
    expect(plan.ok).toBe(false)
    expect(plan.errors).toEqual(['CHANGE c NEEDS ITS PARENT APPROVED FIRST'])
    expect(plan.status).toBe('PENDING_APPROVAL')
  })

  it('refuses a child whose parent is present but blocked by an exception', () => {
    const blockedParent = change({ id: 'p', exceptionCode: 'SUPPLIER_UNCONFIRMED' })
    const plan = planChangeApproval([blockedParent, child], { approve: ['p', 'c'] })
    expect(plan.ok).toBe(false)
    expect(plan.errors).toContain('CHANGE p HAS AN EXCEPTION')
    expect(plan.errors).toContain('CHANGE c NEEDS ITS PARENT APPROVED FIRST')
    expect(plan.approved).toEqual([])
  })

  it('refuses a child whose parent is present but not PENDING', () => {
    const settledParent = change({ id: 'p', status: 'REJECTED' })
    const plan = planChangeApproval([settledParent, child], { approve: ['p', 'c'] })
    expect(plan.ok).toBe(false)
    expect(plan.errors).toContain('CHANGE p IS NOT PENDING')
    expect(plan.errors).toContain('CHANGE c NEEDS ITS PARENT APPROVED FIRST')
    expect(plan.approved).toEqual([])
  })

  it('refuses a grandchild when its parent chain is not effectively approvable', () => {
    const deep = change({ id: 'deep', parentChangeId: 'c' })
    const plan = planChangeApproval([parent, child, deep], { approve: ['c', 'deep'] })
    expect(plan.ok).toBe(false)
    expect(plan.errors).toContain('CHANGE c NEEDS ITS PARENT APPROVED FIRST')
    expect(plan.errors).toContain('CHANGE deep NEEDS ITS PARENT APPROVED FIRST')
    expect(plan.approved).toEqual([])
  })

  it('never puts an overlapping approve/reject id in both results', () => {
    const plan = planChangeApproval([parent], { approve: ['p'], reject: ['p'] })
    expect(plan.ok).toBe(false)
    expect(plan.errors).toContain('CHANGE p CANNOT BE APPROVED AND REJECTED')
    expect(plan.approved).toEqual([])
    expect(plan.rejected).toEqual(['p'])
  })

  it('keeps an approved parent and rejected child disjoint', () => {
    const plan = planChangeApproval([parent, child], { approve: ['p'], reject: ['c'] })
    expect(plan.ok).toBe(true)
    expect(plan.approved).toEqual(['p'])
    expect(plan.rejected).toEqual(['c'])
    expect(plan.status).toBe('PARTIALLY_APPROVED')
  })

  it('rejects a parent and auto-rejects its children', () => {
    const plan = planChangeApproval([parent, child, child2], { reject: ['p'] })
    expect(plan.ok).toBe(true)
    expect(plan.rejected.sort()).toEqual(['c', 'c2', 'p'])
    expect(plan.approved).toEqual([])
    expect(plan.status).toBe('REJECTED')
  })

  it('never approves an exception change', () => {
    const plan = planChangeApproval([parent, exception], { approve: ['p', 'x'] })
    expect(plan.ok).toBe(false)
    expect(plan.errors).toEqual(['CHANGE x HAS AN EXCEPTION'])
    expect(plan.status).toBe('PARTIALLY_APPROVED')
  })

  it('produces PARTIALLY_APPROVED when only some records are decided', () => {
    const plan = planChangeApproval([parent, child], { approve: ['p'], reject: ['c'] })
    expect(plan.ok).toBe(true)
    expect(plan.status).toBe('PARTIALLY_APPROVED')
  })

  it('reports unknown ids and settle changes that cannot be decided', () => {
    const applied = change({ id: 'a', status: 'APPLIED' })
    const plan = planChangeApproval([parent, applied], { approve: ['nope'], reject: ['a'] })
    expect(plan.ok).toBe(false)
    expect(plan.errors).toContain('UNKNOWN CHANGE nope')
    expect(plan.errors).toContain('CHANGE a IS ALREADY SETTLED')
  })

  it('derives the approval status across a change list', () => {
    expect(deriveApprovalStatus([])).toBe('PENDING_APPROVAL')
    expect(deriveApprovalStatus([{ status: 'PENDING' }])).toBe('PENDING_APPROVAL')
    expect(deriveApprovalStatus([{ status: 'APPROVED' }, { status: 'REJECTED' }])).toBe('PARTIALLY_APPROVED')
    expect(deriveApprovalStatus([{ status: 'APPROVED' }])).toBe('APPROVED')
    expect(deriveApprovalStatus([{ status: 'REJECTED' }])).toBe('REJECTED')
  })

  it('labels target kinds and actions for the review UI', () => {
    expect(targetKindLabel('SUPPLIER_INVOICE')).toBe('INVOICE')
    expect(targetKindLabel('INVENTORY_STOCK')).toBe('STOCK ADJUSTMENT')
    expect(targetKindLabel('SOMETHING_ELSE')).toBe('SOMETHING_ELSE')
    expect(changeActionLabel('ADJUST')).toBe('ADJUST')
  })
})
