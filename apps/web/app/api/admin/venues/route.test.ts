import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  venueFindMany: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: { venue: { findMany: mocks.venueFindMany } } }))

import { GET } from './route'
import { encryptSecret } from '@/lib/secret-encryption.server'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue({
    user: { role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
  })
})

describe('GET /api/admin/venues — SwiftDOSnet token redaction', () => {
  it('requires a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await GET()).status).toBe(401)
  })

  it('never serialises the encrypted token, only the masked state', async () => {
    const ciphertext = encryptSecret('sdos_ListToken1234')
    mocks.venueFindMany.mockResolvedValue([
      {
        id: 'v1',
        name: 'VENUE',
        swiftPosAuthMode: 'TOKEN',
        swiftPosAuthToken: ciphertext,
        departments: [],
      },
    ])

    const res = await GET()
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body[0].swiftPosAuthToken).toBeUndefined()
    expect(body[0]).toMatchObject({
      id: 'v1',
      swiftPosAuthMode: 'TOKEN',
      authConfigured: true,
      authHint: '****1234',
    })
    // Neither the raw token nor the encrypted envelope leaves the server.
    expect(JSON.stringify(body)).not.toContain('sdos_ListToken1234')
    expect(JSON.stringify(body)).not.toContain(ciphertext)
  })

  it('serialises the effective shared SwiftPOS + location source, hides the source token hint, and fails closed when broken (#423)', async () => {
    const sourceCipher = encryptSecret('sdos_SharedSource9999')
    const SOURCE_SWIFT = {
      id: 'v2',
      name: 'SOURCE VENUE',
      isActive: true,
      deletedAt: null,
      sharingEnabled: true,
      sharingScopes: { swiftpos: true, location: true },
      sharedSwiftPosVenueId: null,
      sharedLocationVenueId: null,
      swiftPosBaseUrl: 'http://source-swift:5080',
      swiftPosAuthMode: 'TOKEN',
      swiftPosAuthToken: sourceCipher,
      swiftPosTokenUpdatedAt: new Date('2026-12-01T00:00:00.000Z'),
      swiftPosTradingDayStart: '07:00',
      swiftPosSalesPullTime: '07:15',
      swiftPosSalesRefreshMinutes: 10,
      swiftPosDocketRefreshSeconds: 15,
      latitude: -36.827,
      longitude: 174.795,
      locationLabel: 'DEVONPORT',
    }
    mocks.venueFindMany.mockResolvedValue([
      {
        id: 'v1',
        name: 'RECEIVER',
        sharingEnabled: true,
        sharingScopes: { swiftpos: true, location: true },
        sharedSwiftPosVenueId: 'v2',
        sharedLocationVenueId: 'v2',
        swiftPosBaseUrl: null,
        latitude: null,
        longitude: null,
        locationLabel: null,
        sharedSwiftPosVenue: SOURCE_SWIFT,
        sharedLocationVenue: SOURCE_SWIFT,
        departments: [],
      },
    ])

    const res = await GET()
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body[0]).toMatchObject({
      id: 'v1',
      sharedSwiftPosVenueId: 'v2',
      sharedSwiftPosVenueName: 'SOURCE VENUE',
      swiftPosShared: true,
      swiftPosBaseUrl: 'http://source-swift:5080',
      swiftPosAuthMode: 'TOKEN',
      swiftPosTradingDayStart: '07:00',
      swiftPosSalesPullTime: '07:15',
      swiftPosSalesRefreshMinutes: 10,
      swiftPosDocketRefreshSeconds: 15,
      authConfigured: true,
      authHint: null,
      tokenUpdatedAt: null,
      sharedLocationVenueId: 'v2',
      sharedLocationVenueName: 'SOURCE VENUE',
      locationShared: true,
      latitude: -36.827,
      longitude: 174.795,
      locationLabel: 'DEVONPORT',
    })
    expect(body[0].sharedSwiftPosVenue).toBeUndefined()
    expect(body[0].sharedLocationVenue).toBeUndefined()
    const text = JSON.stringify(body)
    expect(text).not.toContain('sdos_SharedSource9999')
    expect(text).not.toContain('****9999')

    // Broken source → fail closed (no receiver fallback values shown).
    mocks.venueFindMany.mockResolvedValue([
      {
        id: 'v1',
        name: 'RECEIVER',
        sharingEnabled: true,
        sharedSwiftPosVenueId: 'v2',
        sharedLocationVenueId: 'v2',
        swiftPosBaseUrl: 'http://receiver-own:5080',
        swiftPosAuthMode: 'TOKEN',
        swiftPosAuthToken: encryptSecret('sdos_OwnToken1234'),
        latitude: -36.1,
        longitude: 174.1,
        locationLabel: 'OWN LABEL',
        sharedSwiftPosVenue: { ...SOURCE_SWIFT, sharingScopes: null },
        sharedLocationVenue: { ...SOURCE_SWIFT, sharingScopes: null },
        departments: [],
      },
    ])
    const broken = await (await GET()).json()
    expect(broken[0]).toMatchObject({
      swiftPosShared: true,
      swiftPosBaseUrl: null,
      authConfigured: false,
      authHint: null,
      locationShared: true,
      latitude: null,
      longitude: null,
      locationLabel: null,
    })
  })
})

describe('GET /api/admin/venues — worker food-safety temperature picker (#498)', () => {
  it('returns the stored picker setting (or null when unset)', async () => {
    const picker = { defaultC: 2.5, minC: 1, maxC: 6, stepC: 0.25 }
    mocks.venueFindMany.mockResolvedValue([
      { id: 'v1', name: 'VENUE', foodSafetyTemperaturePicker: picker, departments: [] },
      { id: 'v2', name: 'OTHER', foodSafetyTemperaturePicker: null, departments: [] },
    ])
    const res = await GET()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body[0].foodSafetyTemperaturePicker).toEqual(picker)
    expect(body[1].foodSafetyTemperaturePicker).toBeNull()
  })
})
