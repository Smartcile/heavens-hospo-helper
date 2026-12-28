import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    venue: { findMany: vi.fn(), findFirst: vi.fn() },
    staff: { findUnique: vi.fn(), findFirst: vi.fn() },
    staffVenue: { findMany: vi.fn(), updateMany: vi.fn(), upsert: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import {
  liveSharedVenueIdsForStaff,
  staffShareSourceVenueIds,
  staffVenueAccessWhere,
  syncStaffVenueAssignments,
  validateStaffVenueAssignments,
} from './staff-venues.server'

const session = {
  user: { role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2', 'v3'] },
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.venue.findMany.mockResolvedValue([
    { id: 'v2', name: 'TWO', sharingEnabled: true },
  ])
  prisma.venue.findFirst.mockResolvedValue({ id: 'v1', name: 'ONE', sharingEnabled: true })
  prisma.staff.findFirst.mockResolvedValue({
    id: 's1',
    venueId: 'v1',
    venue: { id: 'v1', isActive: true, deletedAt: null, sharingEnabled: true, sharingScopes: null },
  })
  prisma.staffVenue.findMany.mockResolvedValue([])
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
      error: 'VENUE SHARING IS DISABLED FOR ONE — ENABLE IT IN SETTINGS → SHARING',
    })
  })

  it('refuses sharing when the STAFF scope is off', async () => {
    prisma.venue.findFirst.mockResolvedValue({
      id: 'v1',
      name: 'ONE',
      sharingEnabled: true,
      sharingScopes: { staff: false },
    })
    await expect(
      validateStaffVenueAssignments({ session, requestedVenueIds: ['v2'], homeVenueId: 'v1' }),
    ).resolves.toEqual({
      ok: false,
      status: 422,
      error: 'STAFF SHARING IS OFF FOR ONE — ENABLE IT IN SETTINGS → SHARING',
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

  it('ADMIN_ONLY bypasses the home-venue sharing gate but still requires live accessible target venues (#421)', async () => {
    prisma.venue.findFirst.mockResolvedValue({ id: 'v1', name: 'ONE', sharingEnabled: false })
    const allowed = await validateStaffVenueAssignments({
      session,
      requestedVenueIds: ['v2'],
      homeVenueId: 'v1',
      workProfile: 'ADMIN_ONLY',
    })
    expect(allowed).toEqual({ ok: true, venueIds: ['v2'] })
    // OPERATIONAL is unchanged: sharing disabled still fails.
    const blocked = await validateStaffVenueAssignments({
      session,
      requestedVenueIds: ['v2'],
      homeVenueId: 'v1',
      workProfile: 'OPERATIONAL',
    })
    expect(blocked.ok).toBe(false)
    // Unknown/inactive targets are still refused.
    prisma.venue.findMany.mockResolvedValue([])
    const unknown = await validateStaffVenueAssignments({
      session,
      requestedVenueIds: ['v2'],
      homeVenueId: 'v1',
      workProfile: 'ADMIN_ONLY',
    })
    expect(unknown).toEqual({ ok: false, status: 422, error: 'ONE OR MORE VENUES ARE UNKNOWN OR INACTIVE' })
  })
})

describe('staff share read helpers (#322 B1)', () => {
  it('builds a fail-closed access fragment (live link + HOME shares STAFF)', () => {
    expect(staffVenueAccessWhere(['v2'], ['v1', 'v3'])).toEqual({
      OR: [
        { venueId: { in: ['v2'] } },
        {
          staffVenues: {
            some: {
              venueId: { in: ['v2'] },
              deletedAt: null,
              staff: { venueId: { in: ['v1', 'v3'] } },
            },
          },
        },
        {
          staffVenues: {
            some: {
              venueId: { in: ['v2'] },
              deletedAt: null,
              staff: { workProfile: 'ADMIN_ONLY' },
            },
          },
        },
      ],
    })
    expect(staffVenueAccessWhere([], [])).toEqual({ id: { in: [] } })
  })

  it('returns the live extra venues only while the home venue shares STAFF', async () => {
    prisma.staffVenue.findMany.mockResolvedValue([{ venueId: 'v2' }, { venueId: 'v3' }])
    await expect(liveSharedVenueIdsForStaff('s1')).resolves.toEqual(['v2', 'v3'])
    expect(prisma.staffVenue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ staffId: 's1', deletedAt: null }),
      }),
    )

    prisma.staff.findFirst.mockResolvedValue({
      id: 's1',
      venueId: 'v1',
      workProfile: 'OPERATIONAL',
      venue: { id: 'v1', isActive: true, deletedAt: null, sharingEnabled: false, sharingScopes: null },
    })
    await expect(liveSharedVenueIdsForStaff('s1')).resolves.toEqual([])

    // ADMIN_ONLY links bypass the home sharing gate (#421).
    prisma.staffVenue.findMany.mockResolvedValue([{ venueId: 'v2' }])
    prisma.staff.findFirst.mockResolvedValue({
      id: 's1',
      venueId: 'v1',
      workProfile: 'ADMIN_ONLY',
      venue: { id: 'v1', isActive: true, deletedAt: null, sharingEnabled: false, sharingScopes: null },
    })
    await expect(liveSharedVenueIdsForStaff('s1')).resolves.toEqual(['v2'])
    expect(prisma.staffVenue.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deletedAt: null, venue: { deletedAt: null, isActive: true } }),
      }),
    )
  })

  it('lists only venues whose master gate and STAFF scope are on', async () => {
    prisma.venue.findMany.mockResolvedValue([
      { id: 'v1', isActive: true, deletedAt: null, sharingEnabled: true, sharingScopes: null },
      { id: 'v2', isActive: true, deletedAt: null, sharingEnabled: true, sharingScopes: { staff: false } },
      { id: 'v3', isActive: false, deletedAt: null, sharingEnabled: true, sharingScopes: null },
    ])
    await expect(staffShareSourceVenueIds()).resolves.toEqual(['v1'])
  })
})

describe('syncStaffVenueAssignments', () => {
  it('soft-deletes removed venues and revives a returning one in place', async () => {
    prisma.staffVenue.findMany.mockResolvedValue([
      { id: 'sv1', venueId: 'v2', deletedAt: null },
      { id: 'sv2', venueId: 'v3', deletedAt: new Date() },
    ])
    prisma.staffVenue.updateMany.mockResolvedValue({ count: 1 })

    const result = await syncStaffVenueAssignments('s1', ['v1', 'v3'])
    expect(result).toEqual({
      revoked: 1,
      granted: 2,
      revokedVenueIds: ['v2'],
      grantedVenueIds: ['v1', 'v3'],
    })
    expect(prisma.staffVenue.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['sv1'] } },
      data: { deletedAt: expect.any(Date) },
    })
    expect(prisma.staffVenue.upsert).toHaveBeenCalledWith({
      where: { staffId_venueId: { staffId: 's1', venueId: 'v3' } },
      update: { deletedAt: null },
      create: { staffId: 's1', venueId: 'v3' },
    })
    expect(prisma.staffVenue.upsert).toHaveBeenCalledWith({
      where: { staffId_venueId: { staffId: 's1', venueId: 'v1' } },
      update: { deletedAt: null },
      create: { staffId: 's1', venueId: 'v1' },
    })
  })
})
