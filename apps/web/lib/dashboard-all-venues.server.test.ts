import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from 'next-auth'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  prisma: {
    venue: { findMany: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))

import {
  isAllVenuesScope,
  loadAccessibleVenues,
  perVenueErrorMessage,
  runPerVenue,
} from './dashboard-all-venues.server'

function session(role: 'ADMIN' | 'MANAGER' | 'STAFF', availableVenueIds: string[] = ['A', 'B']): Session {
  return {
    user: {
      id: 'staff-1',
      role,
      venueId: 'A',
      availableVenueIds,
    },
  } as unknown as Session
}

function request(path: string, cookie?: string): NextRequest {
  return {
    nextUrl: new URL(`http://localhost${path}`),
    cookies: {
      get: (name: string) =>
        name === 'admin-active-venue' && cookie !== undefined ? { value: cookie } : undefined,
    },
  } as unknown as NextRequest
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.prisma.venue.findMany.mockResolvedValue([
    { id: 'A', name: 'VENUE A', timezone: 'Pacific/Auckland' },
    { id: 'B', name: 'VENUE B', timezone: 'Pacific/Auckland' },
  ])
})

describe('isAllVenuesScope', () => {
  it('is true only for an ADMIN with the all/empty cookie and no explicit venue', () => {
    expect(isAllVenuesScope(session('ADMIN'), request('/api/x', 'all'))).toBe(true)
    expect(isAllVenuesScope(session('ADMIN'), request('/api/x', ''))).toBe(true)
    expect(isAllVenuesScope(session('ADMIN'), request('/api/x?venueId=all', 'all'))).toBe(true)
    expect(isAllVenuesScope(session('ADMIN'), request('/api/x?venueId=', 'all'))).toBe(true)
  })

  it('is false for a venue cookie, missing cookie, explicit venue or single-venue session', () => {
    expect(isAllVenuesScope(session('ADMIN'), request('/api/x', 'B'))).toBe(false)
    expect(isAllVenuesScope(session('ADMIN'), request('/api/x'))).toBe(false)
    expect(isAllVenuesScope(session('ADMIN'), request('/api/x?venueId=B', 'all'))).toBe(false)
    expect(isAllVenuesScope(session('MANAGER', ['A']), request('/api/x', 'all'))).toBe(false)
    expect(isAllVenuesScope(session('STAFF', ['A']), request('/api/x', 'all'))).toBe(false)
    expect(isAllVenuesScope(null, request('/api/x', 'all'))).toBe(false)
    // #631: any multi-venue session may use ALL VENUES, not only ADMIN role.
    expect(isAllVenuesScope(session('MANAGER'), request('/api/x', 'all'))).toBe(true)
    expect(isAllVenuesScope(session('STAFF'), request('/api/x', 'all'))).toBe(true)
  })
})

describe('loadAccessibleVenues', () => {
  it('queries the switcher list — live, non-disabled-demo, accessible venues in creation order', async () => {
    const rows = await loadAccessibleVenues(session('ADMIN', ['A', 'B']))
    expect(rows).toHaveLength(2)
    expect(mocks.prisma.venue.findMany).toHaveBeenCalledWith({
      where: {
        deletedAt: null,
        NOT: { isDemo: true, isActive: false },
        id: { in: ['A', 'B'] },
      },
      orderBy: { createdAt: 'asc' },
      select: expect.objectContaining({
        id: true,
        name: true,
        timezone: true,
        sharedSwiftPosVenue: expect.anything(),
        swiftPosLastCheck: true,
        swiftPosLocationIds: true,
        swiftPosClerkGroupMap: true,
      }),
    })
  })

  it('returns an empty list without a session or accessible venue', async () => {
    expect(await loadAccessibleVenues(null)).toEqual([])
    expect(await loadAccessibleVenues(session('ADMIN', []))).toEqual([])
    expect(mocks.prisma.venue.findMany).not.toHaveBeenCalled()
  })
})

describe('runPerVenue', () => {
  it('isolates a throwing venue into its error row while the other venues succeed', async () => {
    const venues = ['A', 'B', 'C']
    type Row = { venueId: string; state: 'OK' | 'ERROR'; complete?: boolean; error?: string }
    const rows = await runPerVenue<string, Row>(
      venues,
      async (venue): Promise<Row> => {
        if (venue === 'B') throw new Error('vendor exploded')
        return { venueId: venue, state: 'OK', complete: true }
      },
      (venue, error): Row => ({
        venueId: venue,
        state: 'ERROR',
        error: perVenueErrorMessage(error, 'FALLBACK'),
      }),
    )
    expect(rows).toEqual([
      { venueId: 'A', state: 'OK', complete: true },
      { venueId: 'B', state: 'ERROR', error: 'vendor exploded' },
      { venueId: 'C', state: 'OK', complete: true },
    ])
  })

  it('uses the fallback message for non-Error throws', () => {
    expect(perVenueErrorMessage('nope', 'FALLBACK')).toBe('FALLBACK')
    expect(perVenueErrorMessage(new Error('  '), 'FALLBACK')).toBe('FALLBACK')
    expect(perVenueErrorMessage(new Error(' boom '), 'FALLBACK')).toBe('boom')
  })
})
