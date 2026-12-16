import { describe, expect, it } from 'vitest'
import {
  PENDING_RESERVE_MINUTES,
  activeSlotSessions,
  claimSlotState,
  normaliseSlotLimit,
} from './parking-capacity'

const NOW = new Date('2026-11-29T10:00:00.000Z')
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000)

function claim(minutes: number, status?: string) {
  return { createdAt: minutesAgo(minutes), status }
}

describe('normaliseSlotLimit', () => {
  it('treats blank as no app limit', () => {
    expect(normaliseSlotLimit(null)).toBeNull()
    expect(normaliseSlotLimit(undefined)).toBeNull()
    expect(normaliseSlotLimit('')).toBeNull()
  })

  it('clamps a number into 1-9999', () => {
    expect(normaliseSlotLimit('0')).toBe(1)
    expect(normaliseSlotLimit('50')).toBe(50)
    expect(normaliseSlotLimit(99999)).toBe(9999)
    expect(normaliseSlotLimit('abc')).toBeNull()
  })
})

describe('claimSlotState', () => {
  it('counts confirmed and manual claims inside the rolling window', () => {
    const state = claimSlotState({
      claims: [claim(30, 'CONFIRMED'), claim(120, 'MANUAL_CONFIRMED'), claim(300, 'CONFIRMED')],
      durationMinutes: 240,
      limit: 5,
      now: NOW,
    })
    expect(state.used).toBe(2)
    expect(state.limit).toBe(5)
    expect(state.remaining).toBe(3)
    expect(state.full).toBe(false)
    expect(state.nextFreeAt).toBeNull()
  })

  it('counts a fresh PENDING row as an in-flight reservation', () => {
    const state = claimSlotState({
      claims: [claim(2, 'PENDING'), claim(60, 'CONFIRMED')],
      durationMinutes: 240,
      limit: 4,
      now: NOW,
    })
    expect(state.used).toBe(2)
    expect(state.remaining).toBe(2)
  })

  it('frees a stale PENDING slot', () => {
    const state = claimSlotState({
      claims: [claim(PENDING_RESERVE_MINUTES + 5, 'PENDING')],
      durationMinutes: 240,
      limit: 1,
      now: NOW,
    })
    expect(state.used).toBe(0)
    expect(state.full).toBe(false)
  })

  it('never counts a failed, already-claimed, exhausted or soft-limit row', () => {
    const state = claimSlotState({
      claims: [
        claim(10, 'FAILED'),
        claim(10, 'ALREADY_CLAIMED'),
        claim(10, 'EXHAUSTED'),
        claim(10, 'SLOT_LIMIT'),
        claim(10, 'CAPTCHA_BLOCKED'),
        claim(10, 'MANUAL_UNCONFIRMED'),
      ],
      durationMinutes: 240,
      limit: 1,
      now: NOW,
    })
    expect(state.used).toBe(0)
    expect(state.full).toBe(false)
  })

  it('has no limit when the type sets none', () => {
    const state = claimSlotState({
      claims: [claim(10, 'CONFIRMED'), claim(20, 'CONFIRMED')],
      durationMinutes: 240,
      limit: null,
      now: NOW,
    })
    expect(state.used).toBe(2)
    expect(state.limit).toBeNull()
    expect(state.remaining).toBeNull()
    expect(state.full).toBe(false)
  })

  it('is full at the limit and reports when the oldest slot frees', () => {
    const state = claimSlotState({
      claims: [claim(60, 'CONFIRMED'), claim(2, 'PENDING')],
      durationMinutes: 240,
      limit: 2,
      now: NOW,
    })
    expect(state.full).toBe(true)
    expect(state.remaining).toBe(0)
    expect(state.nextFreeAt?.toISOString()).toBe(
      new Date(NOW.getTime() + 180 * 60_000).toISOString(),
    )
  })

  it('reports the session that actually frees a slot when used is over the limit', () => {
    // A manager lowering the limit below the current count leaves the type
    // over-full: several sessions must expire before a new car fits.
    const state = claimSlotState({
      claims: [10, 20, 30, 40, 50, 60, 70].map((minutes) =>
        claim(minutes, 'CONFIRMED'),
      ),
      durationMinutes: 240,
      limit: 5,
      now: NOW,
    })
    expect(state.used).toBe(7)
    expect(state.remaining).toBe(0)
    expect(state.full).toBe(true)
    // 7 -> 4 needs three expiries; the third oldest is 50 minutes old.
    expect(state.nextFreeAt?.toISOString()).toBe(
      new Date(NOW.getTime() + 190 * 60_000).toISOString(),
    )
  })

  it('counts every credential kind in the one shared pool', () => {
    // The counter deliberately has no credentialKind filter: member, EVENT_PIN,
    // ADMIN_PIN and GUEST claims all occupy the same slots.
    const state = claimSlotState({
      claims: [
        { createdAt: minutesAgo(5), status: 'CONFIRMED', credentialKind: 'MEMBER' },
        { createdAt: minutesAgo(10), status: 'CONFIRMED', credentialKind: 'EVENT_PIN' },
        { createdAt: minutesAgo(15), status: 'CONFIRMED', credentialKind: 'ADMIN_PIN' },
        { createdAt: minutesAgo(20), status: 'MANUAL_CONFIRMED', credentialKind: 'GUEST' },
      ],
      durationMinutes: 240,
      limit: 5,
      now: NOW,
    })
    expect(state.used).toBe(4)
    expect(state.remaining).toBe(1)
  })

  it('falls back to the default duration for a bad type value', () => {
    const state = claimSlotState({
      claims: [claim(100, 'CONFIRMED')],
      durationMinutes: null,
      limit: 1,
      now: NOW,
    })
    expect(state.used).toBe(1)
  })
})

describe('activeSlotSessions', () => {
  it('marks a pending session and gives every expiry', () => {
    const sessions = activeSlotSessions({
      claims: [claim(60, 'CONFIRMED'), claim(5, 'PENDING'), claim(300, 'CONFIRMED')],
      durationMinutes: 240,
      now: NOW,
    })
    expect(sessions).toHaveLength(2)
    expect(sessions[0].pending).toBe(false)
    expect(sessions[0].expiresAt.toISOString()).toBe(
      new Date(NOW.getTime() + 180 * 60_000).toISOString(),
    )
    expect(sessions[1].pending).toBe(true)
  })

  it('keeps the original claim row for the live board', () => {
    const sessions = activeSlotSessions({
      claims: [{ id: 'c1', createdAt: minutesAgo(30), status: 'CONFIRMED', licensePlate: 'ABC123' }],
      durationMinutes: 240,
      now: NOW,
    })
    expect(sessions[0].claim.id).toBe('c1')
    expect(sessions[0].claim.licensePlate).toBe('ABC123')
  })

  it('ignores a future-dated row, matching claimSlotState', () => {
    const future = new Date(NOW.getTime() + 5 * 60_000)
    const sessions = activeSlotSessions({
      claims: [{ createdAt: future, status: 'CONFIRMED' }],
      durationMinutes: 240,
      now: NOW,
    })
    expect(sessions).toEqual([])
  })
})
