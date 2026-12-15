import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@hospo-ops/db', () => ({
  prisma: {
    venue: { findUnique: vi.fn() },
  },
}))

import { prisma } from '@hospo-ops/db'
import { encryptSecret } from './secret-encryption.server'
import { swiftPosDataHealthForVenue } from './data-health.server'

const venueMock = prisma.venue as unknown as { findUnique: ReturnType<typeof vi.fn> }

const NOW = new Date('2026-11-12T16:00:00Z')

function venueRow(overrides: Record<string, unknown> = {}) {
  return {
    swiftPosBaseUrl: 'http://swift-v1:5080',
    swiftPosAuthMode: 'NONE',
    swiftPosAuthToken: null,
    timezone: 'Pacific/Auckland',
    swiftPosLastCheckAt: new Date('2026-11-12T15:55:00Z'),
    swiftPosLastCheckOk: true,
    swiftPosLastCheck: {
      checkedAt: '2026-11-12T15:55:00Z',
      ok: true,
      identity: { status: 'OK' },
      health: {
        source: 'HEALTH',
        available: true,
        ok: true,
        degraded: false,
        unreadable: false,
        lastSyncAt: '2026-11-12T15:56:00Z',
        sources: [
          {
            name: 'raw',
            state: 'fresh',
            expected: true,
            lastError: 'SECRET VENDOR DETAIL',
            lastSuccess: { finishedAt: '2026-11-12T15:56:00Z' },
          },
          { name: 'tabletracking', state: 'fresh', expected: true },
        ],
      },
    },
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  venueMock.findUnique.mockResolvedValue(venueRow())
})

describe('swiftPosDataHealthForVenue', () => {
  it('returns null when the venue is missing or has no SwiftDOSNet URL', async () => {
    venueMock.findUnique.mockResolvedValue(null)
    expect(await swiftPosDataHealthForVenue('missing', NOW)).toBeNull()

    venueMock.findUnique.mockResolvedValue(venueRow({ swiftPosBaseUrl: '   ' }))
    expect(await swiftPosDataHealthForVenue('v1', NOW)).toBeNull()
  })

  it('reads the cached snapshot with zero network calls', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const view = await swiftPosDataHealthForVenue('v1', NOW)

    expect(view).toMatchObject({
      configured: true,
      tone: 'OK',
      identityStatus: 'OK',
      authMode: 'NONE',
      authConfigured: false,
      stale: false,
      failed: false,
    })
    expect(view?.sources.map((s) => s.name)).toEqual(['RAW', 'TABLETRACKING'])
    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
  })

  it('reports token configured without exposing the token, hint, baseUrl or lastError', async () => {
    const token = 'sdos_DataHealthSecretToken1234'
    venueMock.findUnique.mockResolvedValue(
      venueRow({
        swiftPosAuthMode: 'TOKEN',
        swiftPosAuthToken: encryptSecret(token),
      }),
    )

    const view = await swiftPosDataHealthForVenue('v1', NOW)
    expect(view?.authConfigured).toBe(true)
    const serialised = JSON.stringify(view)
    expect(serialised).not.toContain(token)
    expect(serialised).not.toContain('****1234')
    expect(serialised).not.toContain('swift-v1')
    expect(serialised).not.toContain('SECRET VENDOR DETAIL')
    expect(serialised).not.toContain('lastError')
    expect(serialised).not.toContain('baseUrl')
    expect(serialised).not.toContain('authHint')
  })

  it('treats an undecryptable token as not configured', async () => {
    venueMock.findUnique.mockResolvedValue(
      venueRow({
        swiftPosAuthMode: 'TOKEN',
        swiftPosAuthToken: 'v1:bad:bad:bad',
      }),
    )
    const view = await swiftPosDataHealthForVenue('v1', NOW)
    expect(view?.authConfigured).toBe(false)
  })

  it('warns on a stale cached check and fails on a failed check', async () => {
    venueMock.findUnique.mockResolvedValue(
      venueRow({
        swiftPosLastCheckAt: new Date('2026-11-10T16:00:00Z'),
        swiftPosLastCheck: {
          checkedAt: '2026-11-10T16:00:00Z',
          ok: true,
          identity: { status: 'OK' },
          health: { source: 'NONE', available: false },
        },
      }),
    )
    const stale = await swiftPosDataHealthForVenue('v1', NOW)
    expect(stale?.tone).toBe('WARN')
    expect(stale?.stale).toBe(true)
    expect(stale?.warnings.length).toBeGreaterThan(0)

    venueMock.findUnique.mockResolvedValue(
      venueRow({
        swiftPosLastCheckOk: false,
        swiftPosLastCheck: { checkedAt: '2026-11-12T15:55:00Z', ok: false, identity: { status: 'OK' } },
      }),
    )
    const failed = await swiftPosDataHealthForVenue('v1', NOW)
    expect(failed?.tone).toBe('DANGER')
    expect(failed?.failed).toBe(true)
  })

  it('handles junk cached JSON without throwing', async () => {
    venueMock.findUnique.mockResolvedValue(venueRow({ swiftPosLastCheck: 'corrupt' }))
    const view = await swiftPosDataHealthForVenue('v1', NOW)
    expect(view?.configured).toBe(true)
    expect(view?.sources).toEqual([])
  })
})
