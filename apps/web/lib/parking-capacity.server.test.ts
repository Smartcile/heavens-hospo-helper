import { beforeEach, describe, expect, it, vi } from 'vitest'

const { findMany } = vi.hoisted(() => ({ findMany: vi.fn() }))

vi.mock('@hospo-ops/db', () => ({ prisma: { ftpClaim: { findMany } } }))

import { loadCapacityClaimsForTypes, slotStatesForTypes } from './parking-capacity.server'

const TYPE = { id: 't1', venueId: 'v1', durationMinutes: 240, slotLimit: 5 }

beforeEach(() => {
  vi.clearAllMocks()
  findMany.mockResolvedValue([])
})

describe('loadCapacityClaimsForTypes', () => {
  it('queries only slot-occupying statuses and never filters by credential kind', async () => {
    await loadCapacityClaimsForTypes([TYPE])

    const where = findMany.mock.calls[0][0].where
    // ONE pool per type: a member, EVENT_PIN, ADMIN_PIN or GUEST claim all
    // consume the same slots, so a credentialKind filter would be a bug.
    expect(where.status).toEqual({
      in: ['PENDING', 'CONFIRMED', 'MANUAL_CONFIRMED'],
    })
    expect(where.credentialKind).toBeUndefined()
    expect(where).toMatchObject({
      venueId: 'v1',
      typeId: { in: ['t1'] },
      deletedAt: null,
    })
    expect(where.createdAt.gte).toBeInstanceOf(Date)
  })

  it('returns no rows and does not query when there are no types', async () => {
    expect(await loadCapacityClaimsForTypes([])).toEqual(new Map())
    expect(findMany).not.toHaveBeenCalled()
  })

  it('groups rows per type and applies that type duration and limit', async () => {
    findMany.mockResolvedValue([
      { typeId: 't1', createdAt: new Date(Date.now() - 60_000), status: 'CONFIRMED' },
    ])

    const states = await slotStatesForTypes([TYPE])

    expect(states.get('t1')).toMatchObject({
      used: 1,
      limit: 5,
      remaining: 4,
      full: false,
    })
  })
})
