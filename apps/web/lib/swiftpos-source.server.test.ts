import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: { venue: { findFirst: vi.fn() } },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import { encryptSecret } from './secret-encryption.server'
import {
  publicSwiftPosSourceState,
  resolveSwiftPosVenue,
  type SwiftPosSourceFields,
} from './swiftpos-source.server'

const SOURCE_BASE: SwiftPosSourceFields = {
  id: 'v2',
  name: 'SOURCE VENUE',
  isActive: true,
  deletedAt: null,
  sharingEnabled: true,
  sharingScopes: { swiftpos: true },
  sharedSwiftPosVenueId: null,
  swiftPosBaseUrl: 'http://source-swift:5080',
  swiftPosAuthMode: 'NONE',
  swiftPosAuthToken: null,
  swiftPosTokenUpdatedAt: null,
  swiftPosTradingDayStart: '07:00',
  swiftPosSalesPullTime: '07:15',
  swiftPosSalesRefreshMinutes: 10,
  swiftPosDocketRefreshSeconds: 15,
}

function consumer(overrides: Record<string, unknown> = {}) {
  return {
    id: 'v1',
    name: 'CONSUMER VENUE',
    timezone: 'Pacific/Auckland',
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: { swiftpos: true },
    sharedSwiftPosVenueId: null,
    sharedSwiftPosVenue: null,
    swiftPosBaseUrl: null,
    swiftPosAuthMode: 'NONE',
    swiftPosAuthToken: null,
    swiftPosTokenUpdatedAt: null,
    swiftPosTradingDayStart: null,
    swiftPosSalesPullTime: null,
    swiftPosSalesRefreshMinutes: null,
    swiftPosDocketRefreshSeconds: null,
    ...overrides,
  }
}

function sharedConsumer(source: Partial<SwiftPosSourceFields> | null = SOURCE_BASE) {
  return consumer({
    sharedSwiftPosVenueId: 'v2',
    sharedSwiftPosVenue: source,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.venue.findFirst.mockResolvedValue(null)
})

describe('resolveSwiftPosVenue — own connection', () => {
  it('resolves the venue own connection + config and decrypts the token server-side only', async () => {
    const token = 'sdos_SourceSecretToken1234'
    const result = await resolveSwiftPosVenue('v1', {
      venue: consumer({
        sharedSwiftPosVenue: undefined,
        swiftPosBaseUrl: 'http://own-swift:5080/',
        swiftPosAuthMode: 'TOKEN',
        swiftPosAuthToken: encryptSecret(token),
        swiftPosTradingDayStart: '05:30',
        swiftPosSalesPullTime: '05:45',
        swiftPosSalesRefreshMinutes: 3,
        swiftPosDocketRefreshSeconds: 12,
      }),
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    const ctx = result.context
    expect(ctx.shared).toBe(false)
    expect(ctx.sourceVenueId).toBe('v1')
    expect(ctx.sourceVenueName).toBe('CONSUMER VENUE')
    expect(ctx.baseUrl).toBe('http://own-swift:5080/')
    expect(ctx.connection).toMatchObject({
      baseUrl: 'http://own-swift:5080/',
      authMode: 'TOKEN',
      authToken: token,
    })
    expect(ctx.authConfigured).toBe(true)
    expect(ctx.config).toEqual({
      tradingDayStart: '05:30',
      salesPullTime: '05:45',
      salesRefreshMinutes: 3,
      docketRefreshSeconds: 12,
    })
    // The own manager UI may receive the masked hint.
    expect(publicSwiftPosSourceState(ctx)).toMatchObject({
      shared: false,
      authConfigured: true,
      authHint: '****1234',
    })
  })

  it('returns a null connection when unconfigured and defaults the config', async () => {
    const result = await resolveSwiftPosVenue('v1', {
      venue: consumer({ sharedSwiftPosVenue: undefined }),
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.context.connection).toBeNull()
    expect(result.context.baseUrl).toBeNull()
    expect(result.context.config).toEqual({
      tradingDayStart: '06:00',
      salesPullTime: '06:05',
      salesRefreshMinutes: 5,
      docketRefreshSeconds: 5,
    })
  })

  it('loads the consumer row through prisma.findFirst when not preloaded', async () => {
    prisma.venue.findFirst.mockResolvedValueOnce(
      consumer({ sharedSwiftPosVenue: undefined, swiftPosBaseUrl: 'http://own:5080' }),
    )
    const result = await resolveSwiftPosVenue('v1')
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.context.baseUrl).toBe('http://own:5080')
    expect(prisma.venue.findFirst).toHaveBeenCalledTimes(1)
  })
})

describe('resolveSwiftPosVenue — shared source', () => {
  it('uses the source connection + shared config while keeping the consumer identity/timezone', async () => {
    const sourceToken = 'sdos_SharedSourceToken5678'
    const result = await resolveSwiftPosVenue('v1', {
      venue: sharedConsumer({
        ...SOURCE_BASE,
        swiftPosAuthMode: 'TOKEN',
        swiftPosAuthToken: encryptSecret(sourceToken),
      }),
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    const ctx = result.context
    expect(ctx.shared).toBe(true)
    expect(ctx.consumerVenueId).toBe('v1')
    expect(ctx.consumerVenueName).toBe('CONSUMER VENUE')
    expect(ctx.consumerTimezone).toBe('Pacific/Auckland')
    expect(ctx.sourceVenueId).toBe('v2')
    expect(ctx.sourceVenueName).toBe('SOURCE VENUE')
    expect(ctx.baseUrl).toBe('http://source-swift:5080')
    expect(ctx.connection).toMatchObject({
      baseUrl: 'http://source-swift:5080',
      authMode: 'TOKEN',
      authToken: sourceToken,
    })
    expect(ctx.config).toEqual({
      tradingDayStart: '07:00',
      salesPullTime: '07:15',
      salesRefreshMinutes: 10,
      docketRefreshSeconds: 15,
    })
    // Receiver state never carries the source token hint or stamp.
    const state = publicSwiftPosSourceState(ctx)
    expect(state).toMatchObject({
      shared: true,
      sharedSwiftPosVenueId: 'v2',
      sharedSwiftPosVenueName: 'SOURCE VENUE',
      authConfigured: true,
      authHint: null,
      tokenUpdatedAt: null,
    })
    expect(JSON.stringify(state)).not.toContain(sourceToken)
    expect(JSON.stringify(state)).not.toContain('****5678')
  })

  it('resolves the shared source when the receiver own outbound SWIFTPOS scope is off (#577)', async () => {
    const result = await resolveSwiftPosVenue('v1', {
      venue: { ...sharedConsumer(), sharingScopes: { swiftpos: false } },
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.context).toMatchObject({ shared: true, sourceVenueId: 'v2' })
  })

  it('fetches the source through prisma when the nested relation was not loaded', async () => {
    prisma.venue.findFirst.mockResolvedValueOnce(SOURCE_BASE)
    const result = await resolveSwiftPosVenue('v1', {
      venue: consumer({ sharedSwiftPosVenueId: 'v2', sharedSwiftPosVenue: undefined }),
    })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.context.sourceVenueId).toBe('v2')
    expect(prisma.venue.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'v2' } }),
    )
  })

  it('fails closed for the full matrix — consumer gate, source state, scope, self-link and chains', async () => {
    // Consumer master gate off.
    const gateOff = await resolveSwiftPosVenue('v1', {
      venue: { ...sharedConsumer(), sharingEnabled: false },
    })
    expect(gateOff).toMatchObject({ ok: false, status: 409 })
    if (!gateOff.ok) expect(gateOff.error).toContain('SHARING IS OFF')

    // Source missing / deleted / inactive / master off.
    const missing = await resolveSwiftPosVenue('v1', { venue: sharedConsumer(null) })
    expect(missing).toMatchObject({ ok: false, status: 409 })
    if (!missing.ok) expect(missing.error).toContain('NO LONGER EXISTS')

    const deleted = await resolveSwiftPosVenue('v1', {
      venue: sharedConsumer({ ...SOURCE_BASE, deletedAt: new Date() }),
    })
    expect(deleted).toMatchObject({ ok: false, status: 409 })

    const inactive = await resolveSwiftPosVenue('v1', {
      venue: sharedConsumer({ ...SOURCE_BASE, isActive: false }),
    })
    expect(inactive).toMatchObject({ ok: false, status: 409 })
    if (!inactive.ok) expect(inactive.error).toContain('INACTIVE')

    const sourceGateOff = await resolveSwiftPosVenue('v1', {
      venue: sharedConsumer({ ...SOURCE_BASE, sharingEnabled: false }),
    })
    expect(sourceGateOff).toMatchObject({ ok: false, status: 409 })
    if (!sourceGateOff.ok) expect(sourceGateOff.error).toContain('HAS SHARING DISABLED')

    // Source SWIFTPOS scope off — including legacy null (defaults OFF for #423).
    const scopeOffNull = await resolveSwiftPosVenue('v1', {
      venue: sharedConsumer({ ...SOURCE_BASE, sharingScopes: null }),
    })
    expect(scopeOffNull).toMatchObject({ ok: false, status: 409 })
    if (!scopeOffNull.ok) expect(scopeOffNull.error).toContain('NOT SHARING SWIFTPOS')

    const scopeOff = await resolveSwiftPosVenue('v1', {
      venue: sharedConsumer({ ...SOURCE_BASE, sharingScopes: { swiftpos: false } }),
    })
    expect(scopeOff).toMatchObject({ ok: false, status: 409 })

    // Self-link.
    const self = await resolveSwiftPosVenue('v1', {
      venue: consumer({
        sharedSwiftPosVenueId: 'v1',
        sharedSwiftPosVenue: { ...SOURCE_BASE, id: 'v1' },
      }),
    })
    expect(self).toMatchObject({ ok: false, status: 409 })
    if (!self.ok) expect(self.error).toContain('THIS VENUE')

    // Chain rejected (single hop only).
    const chain = await resolveSwiftPosVenue('v1', {
      venue: sharedConsumer({ ...SOURCE_BASE, sharedSwiftPosVenueId: 'v3' }),
    })
    expect(chain).toMatchObject({ ok: false, status: 409 })
    if (!chain.ok) expect(chain.error).toContain('SINGLE-HOP')
  })

  it('changes the fingerprint when the source URL, token or shared config rotates', async () => {
    const fp = async (overrides: Partial<SwiftPosSourceFields>) => {
      const r = await resolveSwiftPosVenue('v1', {
        venue: sharedConsumer({ ...SOURCE_BASE, ...overrides }),
      })
      return r.ok ? r.context.fingerprint : ''
    }
    const base = await fp({})
    const url = await fp({ swiftPosBaseUrl: 'http://other:5080' })
    const token = await fp({ swiftPosAuthMode: 'TOKEN', swiftPosAuthToken: encryptSecret('sdos_One') })
    const tokenRotated = await fp({
      swiftPosAuthMode: 'TOKEN',
      swiftPosAuthToken: encryptSecret('sdos_Two'),
    })
    const config = await fp({ swiftPosSalesPullTime: '08:00' })

    expect(url).not.toBe(base)
    expect(token).not.toBe(base)
    expect(tokenRotated).not.toBe(token)
    expect(config).not.toBe(base)
  })
})
