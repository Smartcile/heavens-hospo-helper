import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn(), findMany: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import { liveSharedSwiftPosFamilyVenueIds } from './clock-transfer.server'

const venue = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: id.toUpperCase(),
  isActive: true,
  deletedAt: null,
  sharingEnabled: true,
  sharingScopes: { swiftpos: true },
  sharedSwiftPosVenueId: null,
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
})

describe('liveSharedSwiftPosFamilyVenueIds (#542)', () => {
  it('returns the live shared family root + linked receivers, excluding inactive/gate-off/deleted/other members', async () => {
    const root = venue('v1')
    const receiver = venue('v2', { sharedSwiftPosVenueId: 'v1' })
    const scopeOff = venue('v3', {
      sharedSwiftPosVenueId: 'v1',
      sharingScopes: { swiftpos: false },
    })
    const inactive = venue('v4', { sharedSwiftPosVenueId: 'v1', isActive: false })
    const gateOff = venue('v6', { sharedSwiftPosVenueId: 'v1', sharingEnabled: false })
    const deleted = venue('v7', { sharedSwiftPosVenueId: 'v1', deletedAt: new Date() })
    const other = venue('v8')
    prisma.venue.findUnique.mockResolvedValue(root)
    prisma.venue.findMany.mockResolvedValue([root, receiver, scopeOff, inactive, gateOff, deleted, other])

    await expect(liveSharedSwiftPosFamilyVenueIds('v1')).resolves.toEqual(['v1', 'v2', 'v3'])
  })

  it('resolves a receiver source to the root family', async () => {
    const root = venue('v1')
    const receiver = venue('v2', { sharedSwiftPosVenueId: 'v1' })
    const second = venue('v5', { sharedSwiftPosVenueId: 'v1' })
    prisma.venue.findUnique.mockResolvedValue(receiver)
    prisma.venue.findMany.mockResolvedValue([root, receiver, second])

    const ids = await liveSharedSwiftPosFamilyVenueIds('v2')
    expect(ids).toEqual(['v1', 'v2', 'v5'])
    expect(ids).toContain('v5')
    expect(ids).not.toContain('v9')
  })

  it('fails closed when the root does not share SWIFTPOS, is chained or inactive', async () => {
    const rootNoScope = venue('v1', { sharingScopes: { swiftpos: false } })
    const receiver = venue('v2', { sharedSwiftPosVenueId: 'v1' })
    prisma.venue.findUnique.mockResolvedValue(rootNoScope)
    prisma.venue.findMany.mockResolvedValue([rootNoScope, receiver])
    await expect(liveSharedSwiftPosFamilyVenueIds('v1')).resolves.toEqual([])

    const chainedRoot = venue('v1', { sharedSwiftPosVenueId: 'root0' })
    prisma.venue.findUnique.mockResolvedValue(chainedRoot)
    prisma.venue.findMany.mockResolvedValue([chainedRoot, receiver])
    await expect(liveSharedSwiftPosFamilyVenueIds('v1')).resolves.toEqual([])

    const inactiveRoot = venue('v1', { isActive: false })
    prisma.venue.findUnique.mockResolvedValue(inactiveRoot)
    prisma.venue.findMany.mockResolvedValue([inactiveRoot, receiver])
    await expect(liveSharedSwiftPosFamilyVenueIds('v1')).resolves.toEqual([])
  })

  it('fails closed for an inactive or master-gate-off receiver or an unshared solo venue', async () => {
    const root = venue('v1')
    const inactiveReceiver = venue('v2', { sharedSwiftPosVenueId: 'v1', isActive: false })
    prisma.venue.findUnique.mockResolvedValue(inactiveReceiver)
    prisma.venue.findMany.mockResolvedValue([root, inactiveReceiver])
    await expect(liveSharedSwiftPosFamilyVenueIds('v2')).resolves.toEqual([])

    const gateOffReceiver = venue('v2', {
      sharedSwiftPosVenueId: 'v1',
      sharingEnabled: false,
    })
    prisma.venue.findUnique.mockResolvedValue(gateOffReceiver)
    prisma.venue.findMany.mockResolvedValue([root, gateOffReceiver])
    await expect(liveSharedSwiftPosFamilyVenueIds('v2')).resolves.toEqual([])

    const solo = venue('v9')
    prisma.venue.findUnique.mockResolvedValue(solo)
    prisma.venue.findMany.mockResolvedValue([solo])
    const soloIds = await liveSharedSwiftPosFamilyVenueIds('v9')
    expect(soloIds).toEqual(['v9'])
    expect(soloIds).not.toContain('v1')
  })

  it('includes a linked receiver whose own SWIFTPOS scope is off in both directions (#577)', async () => {
    const root = venue('v1', { sharingScopes: { swiftpos: true } })
    const receiver = venue('v2', {
      sharedSwiftPosVenueId: 'v1',
      sharingScopes: { staff: true, rooms: true, swiftpos: false },
    })
    prisma.venue.findMany.mockResolvedValue([root, receiver])

    prisma.venue.findUnique.mockResolvedValue(root)
    await expect(liveSharedSwiftPosFamilyVenueIds('v1')).resolves.toEqual(['v1', 'v2'])

    prisma.venue.findUnique.mockResolvedValue(receiver)
    await expect(liveSharedSwiftPosFamilyVenueIds('v2')).resolves.toEqual(['v1', 'v2'])
  })
})
