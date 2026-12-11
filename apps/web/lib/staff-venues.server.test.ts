import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    venue: { findMany: vi.fn(), findFirst: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import { validateStaffVenueAssignments } from './staff-venues.server'

const session = {
  user: { role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2', 'v3'] },
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.venue.findMany.mockResolvedValue([
    { id: 'v2', name: 'TWO', sharingEnabled: true },
  ])
  prisma.venue.findFirst.mockResolvedValue({ id: 'v1', name: 'ONE', sharingEnabled: true })
})

describe('validateStaffVenueAssignments', () => {
  it('accepts an empty list (clears shared venues)', async () => {
    await expect(
      validateStaffVenueAssignments({ session, requestedVenueIds: [], homeVenueId: 'v1' }),
    ).resolves.toEqual({ ok: true, venueIds: [] })
    expect(prisma.venue.findMany).not.toHaveBeenCalled()
  })

  it('normalises and deduplicates venue ids', async () => {
    prisma.venue.findMany.mockResolvedValue([
      { id: 'v2', name: 'TWO', sharingEnabled: true },
      { id: 'v3', name: 'THREE', sharingEnabled: true },
    ])
    await expect(
      validateStaffVenueAssignments({
        session,
        requestedVenueIds: [' v2 ', 'v2', 'v3'],
        homeVenueId: 'v1',
      }),
    ).resolves.toEqual({ ok: true, venueIds: ['v2', 'v3'] })
  })

  it('refuses a venue the session cannot access', async () => {
    const manager = { user: { role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }
    await expect(
      validateStaffVenueAssignments({ session: manager, requestedVenueIds: ['v2'], homeVenueId: 'v1' }),
    ).resolves.toEqual({ ok: false, status: 403, error: 'VENUE NOT AVAILABLE TO THIS SESSION' })
  })

  it('refuses unknown, inactive or soft-deleted venues', async () => {
    prisma.venue.findMany.mockResolvedValue([{ id: 'v2', name: 'TWO', sharingEnabled: true }])
    await expect(
      validateStaffVenueAssignments({ session, requestedVenueIds: ['v2', 'v3'], homeVenueId: 'v1' }),
    ).resolves.toEqual({ ok: false, status: 422, error: 'ONE OR MORE VENUES ARE UNKNOWN OR INACTIVE' })
  })

  it('refuses sharing when the staff home venue has sharing disabled', async () => {
    prisma.venue.findFirst.mockResolvedValue({ id: 'v1', name: 'ONE', sharingEnabled: false })
    await expect(
      validateStaffVenueAssignments({ session, requestedVenueIds: ['v2'], homeVenueId: 'v1' }),
    ).resolves.toEqual({
      ok: false,
      status: 422,
      error: 'VENUE SHARING IS DISABLED FOR ONE — ENABLE IT IN SETTINGS FIRST',
    })
  })

  it('does not require sharing when only the home venue is listed', async () => {
    prisma.venue.findMany.mockResolvedValue([{ id: 'v1', name: 'ONE', sharingEnabled: false }])
    await expect(
      validateStaffVenueAssignments({ session, requestedVenueIds: ['v1'], homeVenueId: 'v1' }),
    ).resolves.toEqual({ ok: true, venueIds: ['v1'] })
    expect(prisma.venue.findFirst).not.toHaveBeenCalled()
  })

  it('refuses without a session', async () => {
    await expect(
      validateStaffVenueAssignments({ session: null, requestedVenueIds: ['v2'], homeVenueId: 'v1' }),
    ).resolves.toEqual({ ok: false, status: 401, error: 'Unauthorized' })
  })
})
