import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn(), findMany: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import {
  liveSharedSwiftPosFamilyVenueIds,
  sameLiveSharedSwiftPosFamily,
} from './clock-transfer.server'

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
  it('returns the live shared family root + receivers that share SWIFTPOS, excluding broken/other members', async () => {
    const root = venue('v1')
    const receiver = venue('v2', { sharedSwiftPosVenueId: 'v1' })
    const scopeOff = venue('v3', {
      sharedSwiftPosVenueId: 'v1',
      sharingScopes: { swiftpos: false },
    })
    const inactive = venue('v4', { sharedSwiftPosVenueId: 'v1', isActive: false })
    prisma.venue.findUnique.mockResolvedValue(root)
    prisma.venue.findMany.mockResolvedValue([root, receiver, scopeOff, inactive])

    await expect(liveSharedSwiftPosFamilyVenueIds('v1')).resolves.toEqual(['v1', 'v2'])
    await expect(sameLiveSharedSwiftPosFamily('v1', 'v2')).resolves.toBe(true)
  })

  it('resolves a receiver source to the root family', async () => {
    const root = venue('v1')
    const receiver = venue('v2', { sharedSwiftPosVenueId: 'v1' })
    const second = venue('v5', { sharedSwiftPosVenueId: 'v1' })
    prisma.venue.findUnique.mockResolvedValue(receiver)
    prisma.venue.findMany.mockResolvedValue([root, receiver, second])

    await expect(liveSharedSwiftPosFamilyVenueIds('v2')).resolves.toEqual(['v1', 'v2', 'v5'])
    await expect(sameLiveSharedSwiftPosFamily('v2', 'v5')).resolves.toBe(true)
    await expect(sameLiveSharedSwiftPosFamily('v2', 'v9')).resolves.toBe(false)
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

  it('fails closed for an inactive or scope-off receiver or an unshared solo venue', async () => {
    const root = venue('v1')
    const inactiveReceiver = venue('v2', { sharedSwiftPosVenueId: 'v1', isActive: false })
    prisma.venue.findUnique.mockResolvedValue(inactiveReceiver)
    prisma.venue.findMany.mockResolvedValue([root, inactiveReceiver])
    await expect(liveSharedSwiftPosFamilyVenueIds('v2')).resolves.toEqual([])

    const scopeOffReceiver = venue('v2', {
      sharedSwiftPosVenueId: 'v1',
      sharingScopes: { swiftpos: false },
    })
    prisma.venue.findUnique.mockResolvedValue(scopeOffReceiver)
    await expect(liveSharedSwiftPosFamilyVenueIds('v2')).resolves.toEqual([])

    const solo = venue('v9')
    prisma.venue.findUnique.mockResolvedValue(solo)
    prisma.venue.findMany.mockResolvedValue([solo])
    await expect(sameLiveSharedSwiftPosFamily('v9', 'v1')).resolves.toBe(false)
    await expect(sameLiveSharedSwiftPosFamily('v9', 'v9')).resolves.toBe(false)
  })
})
