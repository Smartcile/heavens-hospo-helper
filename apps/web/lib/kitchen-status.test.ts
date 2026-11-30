import { describe, expect, it } from 'vitest'
import {
  COOKING_WAIT_MINUTES,
  KITCHEN_STATUSES,
  READY_WAIT_MINUTES,
  isKitchenStatus,
  isWaitingTooLong,
  kitchenCounts,
  kitchenStatusLabel,
  kitchenStatusTone,
  waitingMinutes,
} from '@/lib/kitchen-status'

describe('kitchen status guard', () => {
  it('accepts only the four kitchen statuses', () => {
    for (const status of KITCHEN_STATUSES) expect(isKitchenStatus(status)).toBe(true)
    expect(isKitchenStatus('DONE')).toBe(false)
    expect(isKitchenStatus('pending')).toBe(false)
    expect(isKitchenStatus(null)).toBe(false)
    expect(isKitchenStatus(undefined)).toBe(false)
    expect(isKitchenStatus(3)).toBe(false)
  })
})

describe('kitchenStatusLabel', () => {
  it('names every status in pass language', () => {
    expect(kitchenStatusLabel('PENDING')).toBe('TO COOK')
    expect(kitchenStatusLabel('COOKING')).toBe('COOKING')
    expect(kitchenStatusLabel('READY')).toBe('READY')
    expect(kitchenStatusLabel('SERVED')).toBe('SERVED')
  })

  it('falls back to TO COOK for an unknown value', () => {
    expect(kitchenStatusLabel('WHATEVER')).toBe('TO COOK')
  })
})

describe('kitchenStatusTone', () => {
  it('tints COOKING amber and READY green, everything else grey', () => {
    expect(kitchenStatusTone('PENDING')).toBe('grey')
    expect(kitchenStatusTone('COOKING')).toBe('warning')
    expect(kitchenStatusTone('READY')).toBe('success')
    expect(kitchenStatusTone('SERVED')).toBe('grey')
  })
})

describe('kitchenCounts', () => {
  it('is qty-weighted', () => {
    const counts = kitchenCounts([
      { id: 'l1', qty: 2, kitchenStatus: 'PENDING' },
      { id: 'l2', qty: 3, kitchenStatus: 'COOKING' },
      { id: 'l3', qty: 1, kitchenStatus: 'READY' },
      { id: 'l4', qty: 4, kitchenStatus: 'SERVED' },
    ])
    expect(counts).toEqual({ pending: 2, cooking: 3, ready: 1, served: 4, outstanding: 5 })
  })

  it('dedupes a line repeated across tables', () => {
    const line = { id: 'l1', qty: 2, kitchenStatus: 'READY' }
    const counts = kitchenCounts([line, line, line])
    expect(counts.ready).toBe(2)
    expect(counts.outstanding).toBe(0)
  })

  it('counts pending and cooking together as outstanding', () => {
    const counts = kitchenCounts([
      { id: 'a', qty: 1, kitchenStatus: 'PENDING' },
      { id: 'b', qty: 2, kitchenStatus: 'COOKING' },
    ])
    expect(counts.outstanding).toBe(3)
    expect(counts.ready).toBe(0)
    expect(counts.served).toBe(0)
  })

  it('treats an unknown status as pending', () => {
    const counts = kitchenCounts([{ id: 'x', qty: 5, kitchenStatus: 'SOMETHING' }])
    expect(counts.pending).toBe(5)
    expect(counts.outstanding).toBe(5)
  })

  it('handles an empty pass', () => {
    expect(kitchenCounts([])).toEqual({ pending: 0, cooking: 0, ready: 0, served: 0, outstanding: 0 })
  })
})

describe('waitingMinutes', () => {
  const at = new Date('2026-11-30T05:00:00.000Z')

  it('counts whole elapsed minutes', () => {
    expect(waitingMinutes(at, new Date('2026-11-30T05:07:42.000Z'))).toBe(7)
  })

  it('never goes negative and tolerates missing/invalid stamps', () => {
    expect(waitingMinutes(at, new Date('2026-11-30T04:59:00.000Z'))).toBe(0)
    expect(waitingMinutes(null)).toBeNull()
    expect(waitingMinutes('not a date')).toBeNull()
  })
})

describe('isWaitingTooLong', () => {
  const at = new Date('2026-11-30T05:00:00.000Z')

  it('flags a READY line only after the 5 minute threshold', () => {
    expect(isWaitingTooLong('READY', at, new Date(at.getTime() + READY_WAIT_MINUTES * 60_000))).toBe(false)
    expect(isWaitingTooLong('READY', at, new Date(at.getTime() + READY_WAIT_MINUTES * 60_000 + 1))).toBe(true)
  })

  it('flags a COOKING line only after the 20 minute threshold', () => {
    expect(isWaitingTooLong('COOKING', at, new Date(at.getTime() + COOKING_WAIT_MINUTES * 60_000))).toBe(false)
    expect(isWaitingTooLong('COOKING', at, new Date(at.getTime() + COOKING_WAIT_MINUTES * 60_000 + 1))).toBe(true)
  })

  it('never flags PENDING or SERVED', () => {
    const late = new Date(at.getTime() + 240 * 60_000)
    expect(isWaitingTooLong('PENDING', at, late)).toBe(false)
    expect(isWaitingTooLong('SERVED', at, late)).toBe(false)
  })

  it('cannot flag a line with no timestamp', () => {
    expect(isWaitingTooLong('READY', null)).toBe(false)
    expect(isWaitingTooLong('READY', undefined)).toBe(false)
    expect(isWaitingTooLong('READY', 'garbage')).toBe(false)
  })
})
