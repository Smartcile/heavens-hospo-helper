import { describe, expect, it } from 'vitest'
import {
  COLLECTION_PICKUP_STATUSES,
  PICKUP_TRANSITIONS,
  canTransitionPickup,
  nextPickupStamps,
  parsePickupDate,
  parsePickupLines,
  resolvePartnerContact,
} from './collection-pickups'

describe('pickup transitions', () => {
  it('declares the allowed transitions and terminal statuses', () => {
    expect(COLLECTION_PICKUP_STATUSES).toEqual(['REQUESTED', 'BOOKED', 'COLLECTED', 'CANCELLED'])
    expect(PICKUP_TRANSITIONS).toEqual({
      REQUESTED: ['BOOKED', 'COLLECTED', 'CANCELLED'],
      BOOKED: ['COLLECTED', 'CANCELLED'],
      COLLECTED: [],
      CANCELLED: [],
    })
  })

  it('allows every legal move and blocks every illegal move', () => {
    const allowed: [string, string][] = [
      ['REQUESTED', 'BOOKED'],
      ['REQUESTED', 'COLLECTED'],
      ['REQUESTED', 'CANCELLED'],
      ['BOOKED', 'COLLECTED'],
      ['BOOKED', 'CANCELLED'],
    ]
    for (const [from, to] of allowed) {
      expect(canTransitionPickup(from, to), `${from} -> ${to}`).toBe(true)
    }
    const blocked: [string, string][] = [
      ['REQUESTED', 'REQUESTED'],
      ['BOOKED', 'REQUESTED'],
      ['BOOKED', 'BOOKED'],
      ['COLLECTED', 'REQUESTED'],
      ['COLLECTED', 'BOOKED'],
      ['COLLECTED', 'CANCELLED'],
      ['CANCELLED', 'REQUESTED'],
      ['CANCELLED', 'BOOKED'],
      ['CANCELLED', 'COLLECTED'],
      ['NOPE', 'BOOKED'],
      ['REQUESTED', 'NOPE'],
    ]
    for (const [from, to] of blocked) {
      expect(canTransitionPickup(from, to), `${from} -> ${to}`).toBe(false)
    }
  })

  it('stamps the timestamp for the target status only', () => {
    const now = new Date('2026-12-31T00:00:00.000Z')
    expect(nextPickupStamps('BOOKED', now)).toEqual({ bookedAt: now })
    expect(nextPickupStamps('COLLECTED', now)).toEqual({ collectedAt: now })
    expect(nextPickupStamps('CANCELLED', now)).toEqual({ cancelledAt: now })
    expect(nextPickupStamps('REQUESTED', now)).toEqual({})
  })
})

describe('parsePickupLines', () => {
  it('parses valid lines and dedupes repeated items by summing quantities', () => {
    const result = parsePickupLines([
      { inventoryItemId: ' i1 ', qty: 2, note: ' LEFT SIDE ' },
      { inventoryItemId: 'i2', qty: '3' },
      { inventoryItemId: 'i1', qty: 1, note: 'BACK' },
    ])

    expect(result).toEqual({
      ok: true,
      value: [
        { inventoryItemId: 'i1', qty: 3, note: 'LEFT SIDE; BACK' },
        { inventoryItemId: 'i2', qty: 3, note: null },
      ],
    })
  })

  it('rejects empty lists, non-lists, missing items and bad quantities', () => {
    expect(parsePickupLines([]).ok).toBe(false)
    expect(parsePickupLines(null).ok).toBe(false)
    expect(parsePickupLines({}).ok).toBe(false)
    expect(parsePickupLines([null]).ok).toBe(false)
    expect(parsePickupLines([{ inventoryItemId: '', qty: 1 }]).ok).toBe(false)
    for (const qty of [0, -1, 1.5, '1.5', 'abc', null, undefined, NaN]) {
      expect(parsePickupLines([{ inventoryItemId: 'i1', qty }]).ok, String(qty)).toBe(false)
    }
  })
})

describe('parsePickupDate', () => {
  it('treats blank values as null and parses real days at UTC midnight', () => {
    expect(parsePickupDate(null)).toEqual({ ok: true, value: null })
    expect(parsePickupDate('')).toEqual({ ok: true, value: null })
    const result = parsePickupDate('2026-12-31')
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value?.toISOString()).toBe('2026-12-31T00:00:00.000Z')
    }
  })

  it('rejects malformed or impossible dates', () => {
    for (const bad of ['31-12-2026', '2026-02-30', '2026-13-01', 20261231, '2026-1-1']) {
      expect(parsePickupDate(bad).ok, String(bad)).toBe(false)
    }
  })
})

describe('resolvePartnerContact', () => {
  it('prefers the partner email, then supplier rep email, then supplier email', () => {
    expect(
      resolvePartnerContact(
        { email: ' partner@example.com ', portalUrl: ' https://portal.example.com ' },
        { repEmail: 'rep@example.com', email: 'supplier@example.com' },
      ),
    ).toEqual({ email: 'partner@example.com', portalUrl: 'https://portal.example.com' })

    expect(
      resolvePartnerContact(
        { email: '  ' },
        { repEmail: ' rep@example.com ', email: 'supplier@example.com' },
      ),
    ).toEqual({ email: 'rep@example.com', portalUrl: null })

    expect(
      resolvePartnerContact({}, { repEmail: null, email: 'supplier@example.com' }),
    ).toEqual({ email: 'supplier@example.com', portalUrl: null })

    expect(resolvePartnerContact(null, null)).toEqual({ email: null, portalUrl: null })
  })
})
