import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  venueUpdate: vi.fn(),
  venueUpdateMany: vi.fn(),
  venueFindUnique: vi.fn(),
  venueFindFirst: vi.fn(),
  venueFindMany: vi.fn(),
  weatherCacheUpdateMany: vi.fn(),
  canManageVenueSharing: vi.fn(),
  canShareFromVenue: vi.fn(),
  recordVenueShareEvent: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), canManageVenueSharing: mocks.canManageVenueSharing }))
vi.mock('@/lib/venue-sharing.server', () => ({
  canShareFromVenue: mocks.canShareFromVenue,
  recordVenueShareEvent: mocks.recordVenueShareEvent,
}))
vi.mock('@hospo-ops/db', () => ({
  prisma: {
    venue: {
      update: mocks.venueUpdate,
      updateMany: mocks.venueUpdateMany,
      findUnique: mocks.venueFindUnique,
      findFirst: mocks.venueFindFirst,
      findMany: mocks.venueFindMany,
    },
    weatherCache: { updateMany: mocks.weatherCacheUpdateMany },
  },
  Prisma: { DbNull: 'DbNull' },
}))

import { PUT } from './route'
import { encryptSecret } from '@/lib/secret-encryption.server'

function request(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/admin/venues/venue-1', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const params = { params: { id: 'venue-1' } }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue({
    user: { role: 'ADMIN', venueId: 'venue-1', availableVenueIds: ['venue-1'] },
  })
  mocks.venueUpdate.mockResolvedValue({ id: 'venue-1', workerSessionTimeoutMinutes: 15 })
  // Default: the stored URL already matches the normalised form used in the
  // "saves a normalised URL" case, so saving it is not a target change.
  mocks.venueFindUnique.mockResolvedValue({ swiftPosBaseUrl: 'http://10.88.0.2:5080' })
  mocks.venueFindFirst.mockResolvedValue(null)
  mocks.venueFindMany.mockResolvedValue([])
  mocks.venueUpdateMany.mockResolvedValue({ count: 0 })
  mocks.weatherCacheUpdateMany.mockResolvedValue({ count: 1 })
  mocks.canManageVenueSharing.mockResolvedValue(true)
  mocks.canShareFromVenue.mockResolvedValue({
    ok: true,
    venue: { id: 'venue-2', name: 'TWO', isActive: true, deletedAt: null, sharingEnabled: true, sharingScopes: null },
  })
  mocks.recordVenueShareEvent.mockResolvedValue(undefined)
})

describe('PUT /api/admin/venues/[id] — sharing gate (#322 review B3)', () => {
  function lastData(): Record<string, unknown> {
    const calls = mocks.venueUpdate.mock.calls
    return calls[calls.length - 1][0].data as Record<string, unknown>
  }

  it('refuses a restricted manager enabling sharing', async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'MANAGER', venueId: 'venue-1', availableVenueIds: ['venue-1'] },
    })
    mocks.canManageVenueSharing.mockResolvedValue(false)

    const res = await PUT(request({ sharingEnabled: true }), params)
    expect(res.status).toBe(403)
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it('refuses a restricted manager linking another venue’s Woo connection', async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'MANAGER', venueId: 'venue-1', availableVenueIds: ['venue-1'] },
    })
    mocks.canManageVenueSharing.mockResolvedValue(false)

    const res = await PUT(request({ sharedWooVenueId: 'venue-1' }), params)
    expect(res.status).toBe(403)
    expect(mocks.canShareFromVenue).not.toHaveBeenCalled()
  })

  it('lets an unrestricted manager save sharing', async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'MANAGER', venueId: 'venue-1', availableVenueIds: ['venue-1', 'venue-2'] },
    })
    mocks.venueFindUnique.mockResolvedValue({
      sharedWooVenueId: 'venue-2',
      sharedIvvyVenueId: null,
      sharingEnabled: false,
      swiftPosBaseUrl: null,
    })

    const res = await PUT(request({ sharingEnabled: true, sharedWooVenueId: 'venue-2' }), params)
    expect(res.status).toBe(200)
    expect(lastData()).toMatchObject({ sharingEnabled: true, sharedWooVenueId: 'venue-2' })
  })

  it('does not write a duplicate GRANT when the link is unchanged', async () => {
    mocks.venueFindUnique.mockResolvedValue({
      sharedWooVenueId: 'venue-2',
      sharedIvvyVenueId: null,
      sharingEnabled: true,
      swiftPosBaseUrl: null,
    })
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'ADMIN', venueId: 'venue-1', availableVenueIds: ['venue-1', 'venue-2'] },
    })

    const res = await PUT(request({ sharedWooVenueId: 'venue-2' }), params)
    expect(res.status).toBe(200)
    expect(mocks.recordVenueShareEvent).not.toHaveBeenCalled()
  })
})

describe('PUT /api/admin/venues/[id] — SwiftDOSnet auth', () => {
  function lastData(): Record<string, unknown> {
    const calls = mocks.venueUpdate.mock.calls
    return calls[calls.length - 1][0].data as Record<string, unknown>
  }

  it('encrypts a new token, invalidates the cached check and never returns it', async () => {
    const token = 'sdos_NewTokenForVenue1234'
    mocks.venueUpdate.mockResolvedValue({
      id: 'venue-1',
      swiftPosAuthMode: 'TOKEN',
      swiftPosAuthToken: encryptSecret(token),
    })

    const res = await PUT(
      request({ swiftPosAuthMode: 'TOKEN', swiftPosAuthToken: `  ${token}  ` }),
      params,
    )
    const body = await res.json()
    const data = lastData()

    expect(res.status).toBe(200)
    expect(data.swiftPosAuthMode).toBe('TOKEN')
    expect(String(data.swiftPosAuthToken)).toMatch(/^v1:/)
    expect(String(data.swiftPosAuthToken)).not.toContain(token)
    expect(data.swiftPosTokenUpdatedAt).toBeInstanceOf(Date)
    expect(data.swiftPosLastCheckAt).toBeNull()
    expect(data.swiftPosLastCheckOk).toBeNull()
    expect(data.swiftPosLastCheck).toBe('DbNull')
    expect(body.swiftPosAuthToken).toBeUndefined()
    expect(body.authConfigured).toBe(true)
    expect(body.authHint).toBe('****1234')
    expect(JSON.stringify(body)).not.toContain(token)
  })

  it('keeps the stored token when the field is blank — and does not move the rotation stamp', async () => {
    await PUT(request({ swiftPosAuthMode: 'TOKEN', swiftPosAuthToken: '   ' }), params)
    const data = lastData()
    expect(data.swiftPosAuthMode).toBe('TOKEN')
    expect(data).not.toHaveProperty('swiftPosAuthToken')
    expect(data).not.toHaveProperty('swiftPosTokenUpdatedAt')
  })

  it('does not move the rotation stamp on a mode-only save', async () => {
    await PUT(request({ swiftPosAuthMode: 'TOKEN' }), params)
    const data = lastData()
    expect(data.swiftPosAuthMode).toBe('TOKEN')
    expect(data).not.toHaveProperty('swiftPosTokenUpdatedAt')
  })

  it('clears the token with the explicit flag, resets the mode to NONE and nulls the stamp', async () => {
    await PUT(request({ clearSwiftPosAuthToken: true }), params)
    const data = lastData()
    expect(data.swiftPosAuthToken).toBeNull()
    expect(data.swiftPosTokenUpdatedAt).toBeNull()
    expect(data.swiftPosAuthMode).toBe('NONE')
    expect(data.swiftPosLastCheckAt).toBeNull()
  })

  it('keeps an explicitly requested TOKEN mode when clearing the token', async () => {
    await PUT(
      request({ clearSwiftPosAuthToken: true, swiftPosAuthMode: 'TOKEN' }),
      params,
    )
    const data = lastData()
    expect(data.swiftPosAuthToken).toBeNull()
    expect(data.swiftPosAuthMode).toBe('TOKEN')
    expect(data.swiftPosTokenUpdatedAt).toBeNull()
  })

  it('returns tokenUpdatedAt in the PUT response and never the token or ciphertext', async () => {
    const token = 'sdos_StampResponseToken1234'
    const ciphertext = encryptSecret(token)
    mocks.venueUpdate.mockResolvedValue({
      id: 'venue-1',
      swiftPosAuthMode: 'TOKEN',
      swiftPosAuthToken: ciphertext,
      swiftPosTokenUpdatedAt: new Date('2026-12-01T08:30:00.000Z'),
    })

    const res = await PUT(request({ swiftPosAuthToken: token }), params)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.tokenUpdatedAt).toBe('2026-12-01T08:30:00.000Z')
    expect(body.swiftPosAuthToken).toBeUndefined()
    expect(body.swiftPosTokenUpdatedAt).toBeUndefined()
    const serialised = JSON.stringify(body)
    expect(serialised).not.toContain(token)
    expect(serialised).not.toContain(ciphertext)
  })

  it('does not move the rotation stamp on a URL save', async () => {
    await PUT(request({ swiftPosBaseUrl: 'http://10.88.0.2:5080/' }), params)
    expect(lastData()).not.toHaveProperty('swiftPosTokenUpdatedAt')
  })

  it('rejects an unknown auth mode (422)', async () => {
    const res = await PUT(request({ swiftPosAuthMode: 'BEARER' }), params)
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('AUTH MODE MUST BE NONE OR TOKEN')
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it('rejects a token with spaces or line breaks (422)', async () => {
    const res = await PUT(request({ swiftPosAuthToken: 'sdos_bad token' }), params)
    expect(res.status).toBe(422)
    expect((await res.json()).error).toMatch(/SPACES OR LINE BREAKS/)
    expect(mocks.venueUpdate).not.toHaveBeenCalled()

    const newline = await PUT(request({ swiftPosAuthToken: 'sdos_bad\ntoken' }), params)
    expect(newline.status).toBe(422)
  })

  it('rejects an over-long token (422)', async () => {
    const res = await PUT(request({ swiftPosAuthToken: 'x'.repeat(513) }), params)
    expect(res.status).toBe(422)
    expect((await res.json()).error).toMatch(/512 CHARACTERS OR FEWER/)
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })
})

describe('PUT /api/admin/venues/[id] — docket refresh setting (#312)', () => {
  function lastData(): Record<string, unknown> {
    const calls = mocks.venueUpdate.mock.calls
    return calls[calls.length - 1][0].data as Record<string, unknown>
  }

  it.each([5, 60])('saves a whole value of %i seconds', async (seconds) => {
    const res = await PUT(request({ swiftPosDocketRefreshSeconds: seconds }), params)
    expect(res.status).toBe(200)
    expect(lastData()).toEqual({ swiftPosDocketRefreshSeconds: seconds })
  })

  it('rejects 4, 61, non-numeric, fractional and blank values with 400 and writes nothing', async () => {
    for (const invalid of [4, 61, 'abc', 5.5, '', null, true]) {
      const res = await PUT(request({ swiftPosDocketRefreshSeconds: invalid }), params)
      expect(res.status).toBe(400)
      expect((await res.json()).error).toContain('BETWEEN 5 AND 60')
    }
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it("lets the venue's own manager save it", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'MANAGER', venueId: 'venue-1', availableVenueIds: ['venue-1'] },
    })
    const res = await PUT(request({ swiftPosDocketRefreshSeconds: 15 }), params)
    expect(res.status).toBe(200)
    expect(lastData()).toEqual({ swiftPosDocketRefreshSeconds: 15 })
  })

  it('is 403 for a manager of another venue and writes nothing', async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'MANAGER', venueId: 'venue-2', availableVenueIds: ['venue-2'] },
    })
    const res = await PUT(request({ swiftPosDocketRefreshSeconds: 15 }), params)
    expect(res.status).toBe(403)
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })
})

describe('PUT /api/admin/venues/[id] — worker session timeout', () => {
  it('returns 400 for a non-numeric timeout instead of coercing it', async () => {
    const res = await PUT(request({ workerSessionTimeoutMinutes: 'abc' }), params)
    expect(res.status).toBe(400)
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it('clamps a negative value to the 5-minute minimum', async () => {
    const res = await PUT(request({ workerSessionTimeoutMinutes: -10 }), params)
    expect(res.status).toBe(200)
    expect(mocks.venueUpdate).toHaveBeenCalledWith({
      where: { id: 'venue-1' },
      data: { workerSessionTimeoutMinutes: 5 },
    })
  })

  it('maps blank and 0 to null (server fallback)', async () => {
    await PUT(request({ workerSessionTimeoutMinutes: 0 }), params)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: { workerSessionTimeoutMinutes: null },
    })

    await PUT(request({ workerSessionTimeoutMinutes: '' }), params)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: { workerSessionTimeoutMinutes: null },
    })
  })
})

describe('PUT /api/admin/venues/[id] — licence notification emails (#417)', () => {
  function lastData(): Record<string, unknown> {
    const calls = mocks.venueUpdate.mock.calls
    return calls[calls.length - 1][0].data as Record<string, unknown>
  }

  it('saves trimmed DLC and police emails without clobbering other fields', async () => {
    const res = await PUT(
      request({
        dlcNotificationEmail: '  dlc@example.org ',
        policeNotificationEmail: 'police@example.org',
        loadedRosterUrl: 'https://example.org/roster',
      }),
      params,
    )
    expect(res.status).toBe(200)
    expect(lastData()).toEqual({
      dlcNotificationEmail: 'dlc@example.org',
      policeNotificationEmail: 'police@example.org',
      loadedRosterUrl: 'https://example.org/roster',
    })
  })

  it('clears blank and null emails', async () => {
    await PUT(request({ dlcNotificationEmail: '   ', policeNotificationEmail: null }), params)
    expect(lastData()).toEqual({ dlcNotificationEmail: null, policeNotificationEmail: null })
  })

  it('rejects malformed emails with 422 and writes nothing', async () => {
    const dlc = await PUT(request({ dlcNotificationEmail: 'not-an-email' }), params)
    expect(dlc.status).toBe(422)
    expect((await dlc.json()).error).toContain('DLC NOTIFICATION EMAIL')

    const police = await PUT(request({ policeNotificationEmail: 'a@b' }), params)
    expect(police.status).toBe(422)
    expect((await police.json()).error).toContain('POLICE NOTIFICATION EMAIL')
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it("lets the venue's own manager save the emails", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'MANAGER', venueId: 'venue-1', availableVenueIds: ['venue-1'] },
    })
    const res = await PUT(request({ dlcNotificationEmail: 'dlc@example.org' }), params)
    expect(res.status).toBe(200)
    expect(lastData()).toEqual({ dlcNotificationEmail: 'dlc@example.org' })
  })

  it('leaves both emails untouched when omitted', async () => {
    await PUT(request({ loadedRosterUrl: 'https://example.org/roster' }), params)
    expect(lastData()).not.toHaveProperty('dlcNotificationEmail')
    expect(lastData()).not.toHaveProperty('policeNotificationEmail')
  })
})

describe('PUT /api/admin/venues/[id] — sells alcohol toggle (#431)', () => {
  function lastData(): Record<string, unknown> {
    const calls = mocks.venueUpdate.mock.calls
    return calls[calls.length - 1][0].data as Record<string, unknown>
  }

  it('saves a boolean sellsAlcohol alongside the notification emails', async () => {
    const res = await PUT(
      request({
        sellsAlcohol: true,
        dlcNotificationEmail: 'dlc@example.org',
        policeNotificationEmail: 'police@example.org',
      }),
      params,
    )
    expect(res.status).toBe(200)
    expect(lastData()).toEqual({
      sellsAlcohol: true,
      dlcNotificationEmail: 'dlc@example.org',
      policeNotificationEmail: 'police@example.org',
    })
  })

  it('can turn sellsAlcohol off', async () => {
    const res = await PUT(request({ sellsAlcohol: false }), params)
    expect(res.status).toBe(200)
    expect(lastData()).toEqual({ sellsAlcohol: false })
  })

  it('leaves sellsAlcohol untouched when omitted', async () => {
    await PUT(request({ loadedRosterUrl: 'https://example.org/roster' }), params)
    expect(lastData()).not.toHaveProperty('sellsAlcohol')
  })

  it('ignores a non-boolean sellsAlcohol value without writing', async () => {
    for (const invalid of ['yes', 1, null]) {
      await PUT(request({ sellsAlcohol: invalid }), params)
      expect(lastData()).not.toHaveProperty('sellsAlcohol')
    }
  })

  it("lets the venue's own manager save sellsAlcohol", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'MANAGER', venueId: 'venue-1', availableVenueIds: ['venue-1'] },
    })
    const res = await PUT(request({ sellsAlcohol: true }), params)
    expect(res.status).toBe(200)
    expect(lastData()).toEqual({ sellsAlcohol: true })
  })
})

describe('PUT /api/admin/venues/[id] — worker food-safety screen toggle (#406)', () => {
  function lastData(): Record<string, unknown> {
    const calls = mocks.venueUpdate.mock.calls
    return calls[calls.length - 1][0].data as Record<string, unknown>
  }

  it('saves a boolean workerFoodSafetyEnabled', async () => {
    const res = await PUT(request({ workerFoodSafetyEnabled: true }), params)
    expect(res.status).toBe(200)
    expect(lastData()).toEqual({ workerFoodSafetyEnabled: true })
  })

  it('can turn workerFoodSafetyEnabled off', async () => {
    const res = await PUT(request({ workerFoodSafetyEnabled: false }), params)
    expect(res.status).toBe(200)
    expect(lastData()).toEqual({ workerFoodSafetyEnabled: false })
  })

  it('leaves workerFoodSafetyEnabled untouched when omitted', async () => {
    await PUT(request({ loadedRosterUrl: 'https://example.org/roster' }), params)
    expect(lastData()).not.toHaveProperty('workerFoodSafetyEnabled')
  })

  it('ignores a non-boolean workerFoodSafetyEnabled value without writing', async () => {
    for (const invalid of ['yes', 1, null]) {
      await PUT(request({ workerFoodSafetyEnabled: invalid }), params)
      expect(lastData()).not.toHaveProperty('workerFoodSafetyEnabled')
    }
  })

  it("lets the venue's own manager save workerFoodSafetyEnabled", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'MANAGER', venueId: 'venue-1', availableVenueIds: ['venue-1'] },
    })
    const res = await PUT(request({ workerFoodSafetyEnabled: true }), params)
    expect(res.status).toBe(200)
    expect(lastData()).toEqual({ workerFoodSafetyEnabled: true })
  })
})

describe('PUT /api/admin/venues/[id] — worker food-safety temperature picker (#498)', () => {
  function lastData(): Record<string, unknown> {
    const calls = mocks.venueUpdate.mock.calls
    return calls[calls.length - 1][0].data as Record<string, unknown>
  }

  const SETTING = { defaultC: 2.5, minC: 1, maxC: 6, stepC: 0.25 }

  it('saves a valid picker setting and returns the stored value in the venue response', async () => {
    mocks.venueUpdate.mockResolvedValue({
      id: 'venue-1',
      foodSafetyTemperaturePicker: SETTING,
    })
    const res = await PUT(request({ foodSafetyTemperaturePicker: SETTING }), params)
    expect(res.status).toBe(200)
    expect(lastData()).toEqual({ foodSafetyTemperaturePicker: SETTING })
    expect((await res.json()).foodSafetyTemperaturePicker).toEqual(SETTING)
  })

  it('null clears the setting back to the defaults', async () => {
    const res = await PUT(request({ foodSafetyTemperaturePicker: null }), params)
    expect(res.status).toBe(200)
    expect(lastData()).toEqual({ foodSafetyTemperaturePicker: 'DbNull' })
  })

  it('leaves the setting untouched when omitted', async () => {
    await PUT(request({ loadedRosterUrl: 'https://example.org/roster' }), params)
    expect(lastData()).not.toHaveProperty('foodSafetyTemperaturePicker')
  })

  it('rejects malformed and out-of-range payloads with 422 and writes nothing', async () => {
    const invalid: [unknown, string][] = [
      ['not-an-object', 'OBJECT OR NULL'],
      [{ defaultC: 4.5, minC: 0, maxC: 10 }, 'MUST BE NUMBERS'],
      [{ defaultC: 4.5, minC: 10, maxC: 0, stepC: 0.5 }, 'MIN MUST BE BELOW MAX'],
      [{ defaultC: 4.5, minC: 0, maxC: 10, stepC: 0 }, 'STEP MUST BE GREATER THAN 0'],
      [{ defaultC: 20, minC: 0, maxC: 10, stepC: 0.5 }, 'DEFAULT MUST BE WITHIN MIN AND MAX'],
    ]
    for (const [payload, message] of invalid) {
      const res = await PUT(request({ foodSafetyTemperaturePicker: payload }), params)
      expect(res.status).toBe(422)
      expect((await res.json()).error).toContain(message)
    }
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it("lets the venue's own manager save the setting", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'MANAGER', venueId: 'venue-1', availableVenueIds: ['venue-1'] },
    })
    const res = await PUT(request({ foodSafetyTemperaturePicker: SETTING }), params)
    expect(res.status).toBe(200)
    expect(lastData()).toEqual({ foodSafetyTemperaturePicker: SETTING })
  })
})

describe('PUT /api/admin/venues/[id] — council form contact/signatory settings (#434)', () => {
  function lastData(): Record<string, unknown> {
    const calls = mocks.venueUpdate.mock.calls
    return calls[calls.length - 1][0].data as Record<string, unknown>
  }

  it('trims, collapses whitespace, caps and saves all four settings in one save', async () => {
    const res = await PUT(
      request({
        alcoholContactPhone: '  09   555   0100 ',
        alcoholContactFax: ' 09 555 0101 ',
        alcoholSignatoryName: 'N'.repeat(150),
        alcoholSignatoryPosition: '  Director  ',
      }),
      params,
    )
    expect(res.status).toBe(200)
    expect(lastData()).toEqual({
      alcoholContactPhone: '09 555 0100',
      alcoholContactFax: '09 555 0101',
      alcoholSignatoryName: 'N'.repeat(120),
      alcoholSignatoryPosition: 'Director',
    })
  })

  it('clears blank/null values and leaves omitted settings untouched', async () => {
    await PUT(
      request({
        alcoholContactPhone: '   ',
        alcoholContactFax: null,
        alcoholSignatoryName: '',
        loadedRosterUrl: 'https://example.org/roster',
      }),
      params,
    )
    expect(lastData()).toEqual({
      alcoholContactPhone: null,
      alcoholContactFax: null,
      alcoholSignatoryName: null,
      loadedRosterUrl: 'https://example.org/roster',
    })
    expect(lastData()).not.toHaveProperty('alcoholSignatoryPosition')
  })

  it('rejects non-string values with 422 and writes nothing', async () => {
    for (const [key, expected] of [
      ['alcoholContactPhone', 'CONTACT PHONE MUST BE TEXT'],
      ['alcoholContactFax', 'CONTACT FAX MUST BE TEXT'],
      ['alcoholSignatoryName', 'SIGNATORY NAME MUST BE TEXT'],
      ['alcoholSignatoryPosition', 'SIGNATORY POSITION MUST BE TEXT'],
    ] as const) {
      const res = await PUT(request({ [key]: 123 }), params)
      expect(res.status).toBe(422)
      expect((await res.json()).error).toBe(expected)
    }
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it("lets the venue's own manager save the settings", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'MANAGER', venueId: 'venue-1', availableVenueIds: ['venue-1'] },
    })
    const res = await PUT(
      request({ alcoholContactPhone: '09 555 0100', alcoholSignatoryName: 'JANE LICENSEE' }),
      params,
    )
    expect(res.status).toBe(200)
    expect(lastData()).toEqual({
      alcoholContactPhone: '09 555 0100',
      alcoholSignatoryName: 'JANE LICENSEE',
    })
  })

  it('is 403 for a manager of another venue and writes nothing', async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'MANAGER', venueId: 'venue-2', availableVenueIds: ['venue-2'] },
    })
    const res = await PUT(request({ alcoholContactPhone: '09 555 0100' }), params)
    expect(res.status).toBe(403)
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })
})

describe('PUT /api/admin/venues/[id] — availability comment deletion', () => {
  it('saves the staff comment-delete toggle', async () => {
    const res = await PUT(request({ staffCanDeleteAvailabilityComments: true }), params)
    expect(res.status).toBe(200)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: { staffCanDeleteAvailabilityComments: true },
    })
  })

  it('coerces anything other than true to false', async () => {
    await PUT(request({ staffCanDeleteAvailabilityComments: 'yes' }), params)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: { staffCanDeleteAvailabilityComments: false },
    })
  })
})

describe('PUT /api/admin/venues/[id] — calendar import switch', () => {
  it('persists the switch for an admin', async () => {
    const res = await PUT(request({ calendarImportEnabled: false }), params)
    expect(res.status).toBe(200)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: { calendarImportEnabled: false },
    })
  })

  it('coerces anything other than true to false', async () => {
    await PUT(request({ calendarImportEnabled: 'yes' }), params)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: { calendarImportEnabled: false },
    })
  })

  it("lets the venue's own manager save it", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'MANAGER', venueId: 'venue-1', availableVenueIds: ['venue-1'] },
    })
    const res = await PUT(request({ calendarImportEnabled: true }), params)
    expect(res.status).toBe(200)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: { calendarImportEnabled: true },
    })
  })

  it('is 403 for a manager of another venue and writes nothing', async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'MANAGER', venueId: 'venue-2', availableVenueIds: ['venue-2'] },
    })
    const res = await PUT(request({ calendarImportEnabled: false }), params)
    expect(res.status).toBe(403)
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })
})

describe('PUT /api/admin/venues/[id] — weather location', () => {
  it('refuses to enable weather without coordinates', async () => {
    const res = await PUT(request({ weatherEnabled: true }), params)
    expect(res.status).toBe(422)
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it('rejects invalid latitude/longitude', async () => {
    expect((await PUT(request({ latitude: 120, longitude: 174.7 }), params)).status).toBe(422)
    expect((await PUT(request({ latitude: -36.8, longitude: 200 }), params)).status).toBe(422)
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it('saves coordinates, an UPPERCASE label and the weather toggle', async () => {
    const res = await PUT(
      request({
        latitude: -36.8276,
        longitude: 174.7953,
        locationLabel: ' devonport · auckland ',
        weatherEnabled: true,
      }),
      params,
    )
    expect(res.status).toBe(200)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: {
        latitude: -36.8276,
        longitude: 174.7953,
        locationLabel: 'DEVONPORT · AUCKLAND',
        weatherEnabled: true,
        weatherLastFetchedAt: null,
      },
    })
    expect(mocks.weatherCacheUpdateMany).toHaveBeenCalled()
  })

  it('invalidates the cached forecast when coordinates move', async () => {
    mocks.venueFindUnique.mockResolvedValue({ latitude: -36.8, longitude: 174.7, timezone: 'Pacific/Auckland' })
    await PUT(request({ latitude: -36.9, longitude: 174.8 }), params)
    expect(mocks.weatherCacheUpdateMany).toHaveBeenCalledWith({
      where: { venueId: 'venue-1', deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
  })

  it('invalidates the cached forecast when the timezone changes', async () => {
    mocks.venueFindUnique.mockResolvedValue({ latitude: -36.8, longitude: 174.7, timezone: 'Pacific/Auckland' })
    const res = await PUT(request({ timezone: 'Australia/Sydney' }), params)
    expect(res.status).toBe(200)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: { timezone: 'Australia/Sydney', weatherLastFetchedAt: null },
    })
    expect(mocks.weatherCacheUpdateMany).toHaveBeenCalled()
  })

  it('keeps the cache when coordinates and timezone are unchanged', async () => {
    mocks.venueFindUnique.mockResolvedValue({ latitude: -36.8, longitude: 174.7, timezone: 'Pacific/Auckland' })
    await PUT(request({ latitude: -36.8, longitude: 174.7 }), params)
    expect(mocks.weatherCacheUpdateMany).not.toHaveBeenCalled()
  })
})

describe('PUT /api/admin/venues/[id] — SwiftDOSnet URL validation', () => {
  it('saves a normalised http/https URL (trailing slash stripped)', async () => {
    const res = await PUT(request({ swiftPosBaseUrl: ' http://10.88.0.2:5080/ ' }), params)
    expect(res.status).toBe(200)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: { swiftPosBaseUrl: 'http://10.88.0.2:5080' },
    })
  })

  it('clears the URL and the cached connection check when blank', async () => {
    await PUT(request({ swiftPosBaseUrl: '   ' }), params)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: {
        swiftPosBaseUrl: null,
        swiftPosLastCheckAt: null,
        swiftPosLastCheckOk: null,
        swiftPosLastCheck: 'DbNull',
      },
    })
  })

  it('clears the cached connection check when the target URL changes', async () => {
    mocks.venueFindUnique.mockResolvedValue({ swiftPosBaseUrl: 'http://old:5080' })

    const res = await PUT(request({ swiftPosBaseUrl: 'http://new:5080' }), params)

    expect(res.status).toBe(200)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: {
        swiftPosBaseUrl: 'http://new:5080',
        swiftPosLastCheckAt: null,
        swiftPosLastCheckOk: null,
        swiftPosLastCheck: 'DbNull',
      },
    })
  })

  it('keeps the cached connection check when the URL is unchanged', async () => {
    await PUT(request({ swiftPosBaseUrl: 'http://10.88.0.2:5080/' }), params)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: { swiftPosBaseUrl: 'http://10.88.0.2:5080' },
    })
  })

  it('rejects SQL Server schemes with 422 and writes nothing', async () => {
    const res = await PUT(request({ swiftPosBaseUrl: 'sqlserver://sa:pass@sql:1433' }), params)
    expect(res.status).toBe(422)
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it('rejects ports 1433/1434 with 422 and writes nothing', async () => {
    const res = await PUT(request({ swiftPosBaseUrl: 'http://sql:1433' }), params)
    expect(res.status).toBe(422)
    expect((await res.json()).error).toMatch(/1433\/1434/)
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })
})

describe('PUT /api/admin/venues/[id] — SwiftPOS sales refresh minutes (#315)', () => {
  function lastData(): Record<string, unknown> {
    const calls = mocks.venueUpdate.mock.calls
    return calls[calls.length - 1][0].data as Record<string, unknown>
  }

  it('saves a valid whole minute value from 1 to 60', async () => {
    for (const minutes of [1, 5, 60]) {
      const res = await PUT(request({ swiftPosSalesRefreshMinutes: minutes }), params)
      expect(res.status).toBe(200)
      expect(lastData()).toEqual({ swiftPosSalesRefreshMinutes: minutes })
    }
  })

  it('blank/null falls back to the 5-minute default', async () => {
    for (const value of [null, '', '  ']) {
      const res = await PUT(request({ swiftPosSalesRefreshMinutes: value }), params)
      expect(res.status).toBe(200)
      expect(lastData()).toEqual({ swiftPosSalesRefreshMinutes: 5 })
    }
  })

  it('rejects 0, 61, fractional, non-numeric and boolean values with 422 and writes nothing', async () => {
    for (const invalid of [0, 61, -1, 5.5, 'abc', true]) {
      const res = await PUT(request({ swiftPosSalesRefreshMinutes: invalid }), params)
      expect(res.status).toBe(422)
      expect((await res.json()).error).toContain('1 TO 60 MINUTES')
    }
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it("lets the venue's own manager save it", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'MANAGER', venueId: 'venue-1', availableVenueIds: ['venue-1'] },
    })
    const res = await PUT(request({ swiftPosSalesRefreshMinutes: 10 }), params)
    expect(res.status).toBe(200)
    expect(lastData()).toEqual({ swiftPosSalesRefreshMinutes: 10 })
  })

  it('is 403 for a manager of another venue and writes nothing', async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'MANAGER', venueId: 'venue-2', availableVenueIds: ['venue-2'] },
    })
    const res = await PUT(request({ swiftPosSalesRefreshMinutes: 10 }), params)
    expect(res.status).toBe(403)
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it('exposes the value in the public venue response', async () => {
    mocks.venueUpdate.mockResolvedValue({
      id: 'venue-1',
      swiftPosSalesRefreshMinutes: 10,
      swiftPosAuthToken: 'encrypted-secret',
    })
    const res = await PUT(request({ swiftPosSalesRefreshMinutes: 10 }), params)
    const body = await res.json()
    expect(body.swiftPosSalesRefreshMinutes).toBe(10)
    expect(body.swiftPosAuthToken).toBeUndefined()
  })
})

describe('PUT /api/admin/venues/[id] — SwiftPOS trading day + sales pull time (#123)', () => {
  function lastData(): Record<string, unknown> {
    const calls = mocks.venueUpdate.mock.calls
    return calls[calls.length - 1][0].data as Record<string, unknown>
  }

  it('saves valid HH:mm trading-day start and pull time', async () => {
    const res = await PUT(
      request({ swiftPosTradingDayStart: '04:30', swiftPosSalesPullTime: '07:15' }),
      params,
    )
    expect(res.status).toBe(200)
    expect(lastData()).toMatchObject({
      swiftPosTradingDayStart: '04:30',
      swiftPosSalesPullTime: '07:15',
    })
  })

  it('rejects malformed times with 422 and writes nothing', async () => {
    const badStart = await PUT(request({ swiftPosTradingDayStart: '6:00' }), params)
    expect(badStart.status).toBe(422)
    expect((await badStart.json()).error).toContain('TRADING DAY START')
    expect(mocks.venueUpdate).not.toHaveBeenCalled()

    const badPull = await PUT(request({ swiftPosSalesPullTime: '25:00' }), params)
    expect(badPull.status).toBe(422)
    expect((await badPull.json()).error).toContain('SALES PULL TIME')
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it('blank values fall back to 06:00 and 06:05', async () => {
    const res = await PUT(
      request({ swiftPosTradingDayStart: '  ', swiftPosSalesPullTime: '' }),
      params,
    )
    expect(res.status).toBe(200)
    expect(lastData()).toMatchObject({
      swiftPosTradingDayStart: '06:00',
      swiftPosSalesPullTime: '06:05',
    })
  })
})

describe('PUT /api/admin/venues/[id] — shared SwiftPOS + location settings sync (#423)', () => {
  const SOURCE_SWIFT = {
    id: 'venue-2',
    name: 'SOURCE VENUE',
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: { swiftpos: true },
    sharedSwiftPosVenueId: null,
    swiftPosBaseUrl: 'http://source:5080',
    swiftPosAuthMode: 'NONE',
    swiftPosAuthToken: null,
    swiftPosTokenUpdatedAt: null,
    swiftPosTradingDayStart: '06:00',
    swiftPosSalesPullTime: '06:05',
    swiftPosSalesRefreshMinutes: 5,
    swiftPosDocketRefreshSeconds: 5,
  }
  const SOURCE_LOCATION = {
    id: 'venue-2',
    name: 'SOURCE VENUE',
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: { location: true },
    sharedLocationVenueId: null,
    latitude: -36.8,
    longitude: 174.7,
    locationLabel: 'OLD LABEL',
  }
  const receiverCurrent = (overrides: Record<string, unknown> = {}) => ({
    id: 'venue-1',
    name: 'RECEIVER',
    timezone: 'Pacific/Auckland',
    latitude: null,
    longitude: null,
    locationLabel: null,
    sharingEnabled: true,
    sharingScopes: { swiftpos: true, location: true },
    sharedWooVenueId: null,
    sharedIvvyVenueId: null,
    sharedSwiftPosVenueId: 'venue-2',
    sharedSwiftPosVenue: SOURCE_SWIFT,
    sharedLocationVenueId: null,
    sharedLocationVenue: null,
    swiftPosBaseUrl: null,
    swiftPosAuthMode: 'NONE',
    swiftPosAuthToken: null,
    swiftPosTokenUpdatedAt: null,
    swiftPosTradingDayStart: '06:00',
    swiftPosSalesPullTime: '06:05',
    swiftPosSalesRefreshMinutes: 5,
    swiftPosDocketRefreshSeconds: 5,
    ...overrides,
  })

  it('writes shared SwiftPOS edits from the receiver to the single source record, invalidates snapshots and hides the hint', async () => {
    mocks.venueFindUnique.mockResolvedValue(receiverCurrent())
    mocks.venueUpdate.mockImplementation(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({
      ...(where.id === 'venue-2' ? SOURCE_SWIFT : receiverCurrent()),
      id: where.id,
      ...data,
    }))

    const res = await PUT(
      request({ swiftPosAuthMode: 'TOKEN', swiftPosAuthToken: 'sdos_SharedEdit1234', swiftPosSalesPullTime: '08:30' }),
      params,
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    const sourceCall = mocks.venueUpdate.mock.calls.find((c) => c[0].where.id === 'venue-2')
    expect(sourceCall).toBeTruthy()
    expect(sourceCall![0].data).toMatchObject({
      swiftPosAuthMode: 'TOKEN',
      swiftPosSalesPullTime: '08:30',
      swiftPosLastCheckAt: null,
      swiftPosLastCheckOk: null,
    })
    expect(String(sourceCall![0].data.swiftPosAuthToken)).toMatch(/^v1:/)
    // The receiver row only records local fields — the shared fields are not copied locally.
    const receiverCall = mocks.venueUpdate.mock.calls.find((c) => c[0].where.id === 'venue-1')
    expect(receiverCall![0].data).toEqual({})
    expect(mocks.venueUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ sharedSwiftPosVenueId: 'venue-2' }),
      }),
    )
    expect(body).toMatchObject({
      id: 'venue-1',
      swiftPosBaseUrl: 'http://source:5080',
      swiftPosAuthMode: 'TOKEN',
      swiftPosSalesPullTime: '08:30',
      authConfigured: true,
      authHint: null,
      tokenUpdatedAt: null,
      sharedSwiftPosVenueId: 'venue-2',
      sharedSwiftPosVenueName: 'SOURCE VENUE',
      swiftPosShared: true,
    })
    const text = JSON.stringify(body)
    expect(text).not.toContain('sdos_SharedEdit1234')
    expect(text).not.toContain('****1234')
  })

  it('fails closed with 409 when the receiver edits settings while the shared source scope is off', async () => {
    mocks.venueFindUnique.mockResolvedValue(
      receiverCurrent({
        sharedSwiftPosVenue: { ...SOURCE_SWIFT, sharingScopes: null },
      }),
    )
    const res = await PUT(request({ swiftPosSalesPullTime: '08:30' }), params)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('NOT SHARING SWIFTPOS')
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it('validates and audits new sharing pointers (SWIFTPOS / LOCATION)', async () => {
    mocks.venueFindUnique.mockResolvedValue({
      ...receiverCurrent(),
      sharedSwiftPosVenueId: null,
      sharedSwiftPosVenue: null,
      sharedLocationVenueId: null,
      sharedLocationVenue: null,
    })
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'ADMIN', venueId: 'venue-1', availableVenueIds: ['venue-1', 'venue-2'] },
    })

    const res = await PUT(
      request({ sharedSwiftPosVenueId: 'venue-2', sharedLocationVenueId: 'venue-2' }),
      params,
    )
    expect(res.status).toBe(200)
    expect(mocks.canShareFromVenue).toHaveBeenCalledWith('venue-2', 'SWIFTPOS')
    expect(mocks.canShareFromVenue).toHaveBeenCalledWith('venue-2', 'LOCATION')
    expect(mocks.venueUpdate).toHaveBeenCalledWith({
      where: { id: 'venue-1' },
      data: expect.objectContaining({
        sharedSwiftPosVenueId: 'venue-2',
        sharedLocationVenueId: 'venue-2',
        swiftPosLastCheckAt: null,
        weatherLastFetchedAt: null,
      }),
    })
    expect(mocks.recordVenueShareEvent).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'SWIFTPOS', action: 'GRANT' }),
    )
    expect(mocks.recordVenueShareEvent).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'LOCATION', action: 'GRANT' }),
    )
    expect(mocks.weatherCacheUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'venue-1', deletedAt: null } }),
    )
  })

  it('refuses a restricted manager changing the new sharing pointers', async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'MANAGER', venueId: 'venue-1', availableVenueIds: ['venue-1'] },
    })
    mocks.canManageVenueSharing.mockResolvedValue(false)
    const res = await PUT(request({ sharedLocationVenueId: 'venue-2' }), params)
    expect(res.status).toBe(403)
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it('clears a shared SwiftPOS link, audits REVOKE and invalidates the receiver snapshot', async () => {
    mocks.venueFindUnique.mockResolvedValue(receiverCurrent())
    const res = await PUT(request({ sharedSwiftPosVenueId: null }), params)
    expect(res.status).toBe(200)
    expect(mocks.venueUpdate).toHaveBeenCalledWith({
      where: { id: 'venue-1' },
      data: expect.objectContaining({ sharedSwiftPosVenueId: null }),
    })
    expect(mocks.recordVenueShareEvent).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'SWIFTPOS', action: 'REVOKE' }),
    )
  })

  it('writes shared location edits from the receiver to the source record and invalidates all affected caches', async () => {
    mocks.venueFindUnique.mockResolvedValue(
      receiverCurrent({
        sharedSwiftPosVenueId: null,
        sharedSwiftPosVenue: null,
        sharedLocationVenueId: 'venue-2',
        sharedLocationVenue: SOURCE_LOCATION,
      }),
    )
    mocks.venueFindMany.mockResolvedValue([{ id: 'venue-1' }])
    mocks.venueUpdate.mockImplementation(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({
      ...(where.id === 'venue-2' ? SOURCE_LOCATION : receiverCurrent()),
      id: where.id,
      ...data,
    }))

    const res = await PUT(
      request({ latitude: -36.9, longitude: 174.8, locationLabel: ' new label ', weatherEnabled: true }),
      params,
    )
    const body = await res.json()
    expect(res.status).toBe(200)
    const sourceCall = mocks.venueUpdate.mock.calls.find((c) => c[0].where.id === 'venue-2')
    expect(sourceCall![0].data).toEqual({
      latitude: -36.9,
      longitude: 174.8,
      locationLabel: 'NEW LABEL',
      weatherLastFetchedAt: null,
    })
    expect(mocks.venueUpdate.mock.calls.find((c) => c[0].where.id === 'venue-1')![0].data).toEqual({
      weatherEnabled: true,
    })
    expect(mocks.weatherCacheUpdateMany).toHaveBeenCalledWith({
      where: { venueId: { in: ['venue-2', 'venue-1'] }, deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
    expect(mocks.venueUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: ['venue-2', 'venue-1'] } },
      data: { weatherLastFetchedAt: null },
    })
    expect(body).toMatchObject({
      latitude: -36.9,
      longitude: 174.8,
      locationLabel: 'NEW LABEL',
      weatherEnabled: true,
      sharedLocationVenueId: 'venue-2',
      sharedLocationVenueName: 'SOURCE VENUE',
      locationShared: true,
    })
  })

  it('validates weatherEnabled against shared effective coordinates and fails closed when broken', async () => {
    mocks.venueFindUnique.mockResolvedValue(
      receiverCurrent({
        sharedSwiftPosVenueId: null,
        sharedSwiftPosVenue: null,
        sharedLocationVenueId: 'venue-2',
        sharedLocationVenue: SOURCE_LOCATION,
      }),
    )
    const ok = await PUT(request({ weatherEnabled: true }), params)
    expect(ok.status).toBe(200)

    mocks.venueFindUnique.mockResolvedValue(
      receiverCurrent({
        sharedSwiftPosVenueId: null,
        sharedSwiftPosVenue: null,
        sharedLocationVenueId: 'venue-2',
        sharedLocationVenue: { ...SOURCE_LOCATION, latitude: null, longitude: null },
      }),
    )
    const refused = await PUT(request({ weatherEnabled: true }), params)
    expect(refused.status).toBe(422)

    mocks.venueFindUnique.mockResolvedValue(
      receiverCurrent({
        sharedSwiftPosVenueId: null,
        sharedSwiftPosVenue: null,
        sharedLocationVenueId: 'venue-2',
        sharedLocationVenue: { ...SOURCE_LOCATION, sharingScopes: null },
      }),
    )
    const failed = await PUT(request({ latitude: -36.9 }), params)
    expect(failed.status).toBe(409)
  })

  it('invalidates receiving venues when the owner changes the shared coordinates', async () => {
    mocks.venueFindUnique.mockResolvedValue({
      ...receiverCurrent(),
      sharedSwiftPosVenueId: null,
      sharedSwiftPosVenue: null,
      sharedLocationVenueId: null,
      sharedLocationVenue: null,
      latitude: -36.8,
      longitude: 174.7,
    })
    mocks.venueFindMany.mockResolvedValue([{ id: 'venue-r' }])
    const res = await PUT(request({ latitude: -36.9, longitude: 174.8 }), params)
    expect(res.status).toBe(200)
    expect(mocks.venueFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { deletedAt: null, sharedLocationVenueId: 'venue-1' },
      }),
    )
    expect(mocks.venueUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: ['venue-r'] } },
      data: { weatherLastFetchedAt: null },
    })
    expect(mocks.weatherCacheUpdateMany).toHaveBeenCalledWith({
      where: { venueId: { in: ['venue-r'] }, deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
  })
})

describe('PUT /api/admin/venues/[id] — shared FTP pointer (#424)', () => {
  const SOURCE_FTP = {
    id: 'venue-2',
    name: 'SOURCE VENUE',
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: { ftp: true },
    sharedFtpVenueId: null,
  }

  function lastData(): Record<string, unknown> {
    const calls = mocks.venueUpdate.mock.calls
    return calls[calls.length - 1][0].data as Record<string, unknown>
  }

  it('sets sharedFtpVenueId to an accessible FTP source, writes the pointer and records a GRANT audit', async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'ADMIN', venueId: 'venue-1', availableVenueIds: ['venue-1', 'venue-2'] },
    })
    mocks.venueFindUnique.mockResolvedValue({ sharedFtpVenueId: null })
    mocks.canShareFromVenue.mockResolvedValue({ ok: true, venue: SOURCE_FTP })

    const res = await PUT(request({ sharedFtpVenueId: 'venue-2' }), params)

    expect(res.status).toBe(200)
    expect(mocks.canShareFromVenue).toHaveBeenCalledWith('venue-2', 'FTP')
    expect(lastData()).toEqual({ sharedFtpVenueId: 'venue-2' })
    expect(mocks.venueUpdate).toHaveBeenCalledWith({
      where: { id: 'venue-1' },
      data: { sharedFtpVenueId: 'venue-2' },
    })
    expect(mocks.recordVenueShareEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceVenueId: 'venue-2',
        targetVenueId: 'venue-1',
        scope: 'FTP',
        action: 'GRANT',
        itemCount: 1,
      }),
    )
  })

  it.each([
    ['null', null],
    ['empty string', ''],
  ])('clears sharedFtpVenueId with %s and records a REVOKE audit', async (_label, clearValue) => {
    mocks.venueFindUnique.mockResolvedValue({ sharedFtpVenueId: 'venue-2' })

    const res = await PUT(request({ sharedFtpVenueId: clearValue }), params)

    expect(res.status).toBe(200)
    expect(lastData()).toEqual({ sharedFtpVenueId: null })
    expect(mocks.canShareFromVenue).not.toHaveBeenCalled()
    expect(mocks.recordVenueShareEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceVenueId: 'venue-2',
        targetVenueId: 'venue-1',
        scope: 'FTP',
        action: 'REVOKE',
        itemCount: 1,
      }),
    )
  })

  it('does not re-audit when the FTP source is unchanged', async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'ADMIN', venueId: 'venue-1', availableVenueIds: ['venue-1', 'venue-2'] },
    })
    mocks.venueFindUnique.mockResolvedValue({ sharedFtpVenueId: 'venue-2' })
    mocks.canShareFromVenue.mockResolvedValue({ ok: true, venue: SOURCE_FTP })

    const res = await PUT(request({ sharedFtpVenueId: 'venue-2' }), params)

    expect(res.status).toBe(200)
    expect(mocks.venueUpdate).toHaveBeenCalledWith({
      where: { id: 'venue-1' },
      data: { sharedFtpVenueId: 'venue-2' },
    })
    expect(mocks.recordVenueShareEvent).not.toHaveBeenCalled()
  })

  it('refuses a source venue outside the session access with 403 and writes nothing', async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'ADMIN', venueId: 'venue-1', availableVenueIds: ['venue-1'] },
    })

    const res = await PUT(request({ sharedFtpVenueId: 'venue-2' }), params)

    expect(res.status).toBe(403)
    expect((await res.json()).error).toBe('SOURCE VENUE NOT AVAILABLE TO THIS SESSION')
    expect(mocks.canShareFromVenue).not.toHaveBeenCalled()
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
    expect(mocks.recordVenueShareEvent).not.toHaveBeenCalled()
  })

  it('rejects a source without FTP sharing (scope off or master sharing off) and writes nothing', async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'ADMIN', venueId: 'venue-1', availableVenueIds: ['venue-1', 'venue-2'] },
    })
    const failures = [
      {
        status: 422,
        error: 'FTP SHARING IS OFF FOR SOURCE VENUE — ENABLE IT IN SETTINGS → SHARING',
      },
      {
        status: 422,
        error: 'VENUE SHARING IS DISABLED FOR SOURCE VENUE — ENABLE IT IN SETTINGS → SHARING',
      },
    ]
    for (const failure of failures) {
      mocks.canShareFromVenue.mockResolvedValue({ ok: false, ...failure })

      const res = await PUT(request({ sharedFtpVenueId: 'venue-2' }), params)

      expect(res.status).toBe(failure.status)
      expect((await res.json()).error).toBe(failure.error)
      expect(mocks.venueUpdate).not.toHaveBeenCalled()
      expect(mocks.recordVenueShareEvent).not.toHaveBeenCalled()
    }
  })

  it('clears a self-link (and audits REVOKE of the previous source)', async () => {
    mocks.venueFindUnique.mockResolvedValue({ sharedFtpVenueId: 'venue-2' })

    const res = await PUT(request({ sharedFtpVenueId: 'venue-1' }), params)

    expect(res.status).toBe(200)
    expect(lastData()).toEqual({ sharedFtpVenueId: null })
    expect(mocks.canShareFromVenue).not.toHaveBeenCalled()
    expect(mocks.recordVenueShareEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceVenueId: 'venue-2',
        targetVenueId: 'venue-1',
        scope: 'FTP',
        action: 'REVOKE',
      }),
    )
  })

  it('rejects a chained FTP source (single hop only) with 409 and writes nothing', async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'ADMIN', venueId: 'venue-1', availableVenueIds: ['venue-1', 'venue-2'] },
    })
    mocks.venueFindUnique.mockResolvedValue({ sharedFtpVenueId: null })
    mocks.canShareFromVenue.mockResolvedValue({
      ok: true,
      venue: { ...SOURCE_FTP, sharedFtpVenueId: 'venue-9' },
    })

    const res = await PUT(request({ sharedFtpVenueId: 'venue-2' }), params)

    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('SINGLE-HOP')
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
    expect(mocks.recordVenueShareEvent).not.toHaveBeenCalled()
  })

  it('refuses a restricted manager setting the FTP pointer (403)', async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'MANAGER', venueId: 'venue-1', availableVenueIds: ['venue-1'] },
    })
    mocks.canManageVenueSharing.mockResolvedValue(false)

    const res = await PUT(request({ sharedFtpVenueId: 'venue-2' }), params)

    expect(res.status).toBe(403)
    expect((await res.json()).error).toBe('ONLY AN ADMIN OR UNRESTRICTED MANAGER CAN CHANGE SHARING')
    expect(mocks.canShareFromVenue).not.toHaveBeenCalled()
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it('refuses an unrestricted manager linking a source outside their venue access (403)', async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'MANAGER', venueId: 'venue-1', availableVenueIds: ['venue-1'] },
    })
    mocks.canManageVenueSharing.mockResolvedValue(true)

    const res = await PUT(request({ sharedFtpVenueId: 'venue-2' }), params)

    expect(res.status).toBe(403)
    expect((await res.json()).error).toBe('SOURCE VENUE NOT AVAILABLE TO THIS SESSION')
    expect(mocks.canShareFromVenue).not.toHaveBeenCalled()
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })
})

describe('PUT /api/admin/venues/[id] SwiftPOS configured locations (#443)', () => {
  function lastData(): Record<string, unknown> {
    const calls = mocks.venueUpdate.mock.calls
    return calls[calls.length - 1][0].data as Record<string, unknown>
  }

  it('saves validated, deduped, sorted swiftPosLocationIds', async () => {
    const res = await PUT(request({ swiftPosLocationIds: ['10', 2, '1', '2'] }), params)
    expect(res.status).toBe(200)
    expect(lastData()).toMatchObject({ swiftPosLocationIds: ['1', '2', '10'] })
  })

  it('clears the configured locations with an empty list', async () => {
    const res = await PUT(request({ swiftPosLocationIds: [] }), params)
    expect(res.status).toBe(200)
    expect(lastData()).toMatchObject({ swiftPosLocationIds: [] })
  })

  it('rejects invalid location ids with 422 and writes nothing', async () => {
    for (const bad of [['0'], ['abc'], [32768], 'nope']) {
      const res = await PUT(request({ swiftPosLocationIds: bad }), params)
      expect(res.status).toBe(422)
      expect((await res.json()).error).toMatch(/INVALID SWIFT POS LOCATION|MUST BE A LIST/)
    }
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it('returns 409 naming the venue when a location is already claimed by another family venue (#483)', async () => {
    const current = {
      id: 'venue-1',
      name: 'EATERY',
      isActive: true,
      deletedAt: null,
      sharingEnabled: true,
      sharingScopes: { swiftpos: true },
      sharedSwiftPosVenueId: null,
      swiftPosLocationIds: ['1'],
      swiftPosLastCheck: null,
    }
    const receiver = {
      id: 'venue-2',
      name: 'EVENTS UPSTAIRS',
      isActive: true,
      deletedAt: null,
      sharingEnabled: true,
      sharingScopes: { swiftpos: true },
      sharedSwiftPosVenueId: 'venue-1',
      swiftPosLocationIds: ['2'],
      swiftPosLastCheck: null,
    }
    mocks.venueFindMany.mockImplementation(
      async (args: { where?: Record<string, unknown>; take?: number }) => {
        if (args?.take === 1 && args?.where?.id === 'venue-1') return [current]
        if (args?.where?.sharedSwiftPosVenueId === 'venue-1') return [receiver]
        return []
      },
    )

    const res = await PUT(request({ swiftPosLocationIds: ['1', '2'] }), params)
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.error).toContain('LOCATION 2')
    expect(body.error).toContain('EVENTS UPSTAIRS')
    expect(body.conflicts).toEqual([
      { locationKey: '2', venueId: 'venue-2', venueName: 'EVENTS UPSTAIRS' },
    ])
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it('keeps single-venue location saves unchanged even when other venues exist (#483)', async () => {
    const current = {
      id: 'venue-1',
      name: 'EATERY',
      isActive: true,
      deletedAt: null,
      sharingEnabled: false,
      sharingScopes: null,
      sharedSwiftPosVenueId: null,
      swiftPosLocationIds: [],
      swiftPosLastCheck: null,
    }
    mocks.venueFindMany.mockImplementation(
      async (args: { where?: Record<string, unknown>; take?: number }) =>
        args?.take === 1 && args?.where?.id === 'venue-1' ? [current] : [],
    )
    const res = await PUT(request({ swiftPosLocationIds: ['1', '2'] }), params)
    expect(res.status).toBe(200)
    expect(lastData()).toMatchObject({ swiftPosLocationIds: ['1', '2'] })
  })
})

describe('PUT /api/admin/venues/[id] SwiftPOS master group mapping (#482)', () => {
  function lastData(): Record<string, unknown> {
    const calls = mocks.venueUpdate.mock.calls
    return calls[calls.length - 1][0].data as Record<string, unknown>
  }

  it('saves a normalised, deduped, sorted map (numeric ids, uppercased names)', async () => {
    const res = await PUT(
      request({ swiftPosMasterGroupLocationMap: { '2': ['11', 10, '10'], '1': ['Coffee', '2'] } }),
      params,
    )
    expect(res.status).toBe(200)
    expect(lastData()).toMatchObject({
      swiftPosMasterGroupLocationMap: {
        '1': ['2', 'COFFEE'],
        '2': ['10', '11'],
      },
    })
  })

  it('clears the map with {} or null', async () => {
    const empty = await PUT(request({ swiftPosMasterGroupLocationMap: {} }), params)
    expect(empty.status).toBe(200)
    expect(lastData()).toEqual({ swiftPosMasterGroupLocationMap: 'DbNull' })

    const cleared = await PUT(request({ swiftPosMasterGroupLocationMap: null }), params)
    expect(cleared.status).toBe(200)
    expect(lastData()).toEqual({ swiftPosMasterGroupLocationMap: 'DbNull' })
  })

  it('rejects bad shapes, invalid locations and blank keys with 422 and writes nothing', async () => {
    for (const bad of [
      'nope',
      [],
      { '0': ['10'] },
      { '32768': ['10'] },
      { abc: ['10'] },
      { '1': 'Food' },
      { '1': [''] },
      { '1': [0] },
    ]) {
      const res = await PUT(request({ swiftPosMasterGroupLocationMap: bad }), params)
      expect(res.status).toBe(422)
      expect((await res.json()).error.length).toBeGreaterThan(0)
    }
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it('rejects a master group mapped to more than one location with 422', async () => {
    const res = await PUT(
      request({ swiftPosMasterGroupLocationMap: { '1': ['10'], '2': ['10'] } }),
      params,
    )
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe(
      'MASTER GROUP 10 IS MAPPED TO MORE THAN ONE LOCATION (1 AND 2)',
    )
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it('is consumer-scoped: a receiver keeps its own map and never writes it to the shared source', async () => {
    const SOURCE = {
      id: 'venue-2',
      name: 'SOURCE VENUE',
      isActive: true,
      deletedAt: null,
      sharingEnabled: true,
      sharingScopes: { swiftpos: true },
      sharedSwiftPosVenueId: null,
      swiftPosBaseUrl: 'http://source:5080',
      swiftPosAuthMode: 'NONE',
      swiftPosAuthToken: null,
      swiftPosTokenUpdatedAt: null,
      swiftPosTradingDayStart: '06:00',
      swiftPosSalesPullTime: '06:05',
      swiftPosSalesRefreshMinutes: 5,
      swiftPosDocketRefreshSeconds: 5,
    }
    const receiver = {
      id: 'venue-1',
      name: 'RECEIVER',
      timezone: 'Pacific/Auckland',
      sharingEnabled: true,
      sharingScopes: { swiftpos: true },
      sharedWooVenueId: null,
      sharedIvvyVenueId: null,
      sharedSwiftPosVenueId: 'venue-2',
      sharedSwiftPosVenue: SOURCE,
      sharedLocationVenueId: null,
      sharedLocationVenue: null,
      swiftPosBaseUrl: null,
      swiftPosAuthMode: 'NONE',
      swiftPosAuthToken: null,
      swiftPosTokenUpdatedAt: null,
      swiftPosTradingDayStart: '06:00',
      swiftPosSalesPullTime: '06:05',
      swiftPosSalesRefreshMinutes: 5,
      swiftPosDocketRefreshSeconds: 5,
    }
    mocks.venueFindUnique.mockResolvedValue(receiver)
    mocks.venueUpdate.mockImplementation(
      async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({
        ...(where.id === 'venue-2' ? SOURCE : receiver),
        id: where.id,
        ...data,
      }),
    )

    const res = await PUT(
      request({
        swiftPosBaseUrl: 'http://new-source:5080',
        swiftPosMasterGroupLocationMap: { '1': ['10'] },
      }),
      params,
    )

    expect(res.status).toBe(200)
    const sourceCall = mocks.venueUpdate.mock.calls.find((c) => c[0].where.id === 'venue-2')
    expect(sourceCall).toBeTruthy()
    expect(sourceCall![0].data).not.toHaveProperty('swiftPosMasterGroupLocationMap')
    expect(sourceCall![0].data).toMatchObject({ swiftPosBaseUrl: 'http://new-source:5080' })
    const receiverCall = mocks.venueUpdate.mock.calls.find((c) => c[0].where.id === 'venue-1')
    expect(receiverCall![0].data).toEqual({ swiftPosMasterGroupLocationMap: { '1': ['10'] } })
    const body = await res.json()
    expect(body.swiftPosMasterGroupLocationMap).toEqual({ '1': ['10'] })
  })
})

describe('PUT /api/admin/venues/[id] PENDING SALES excluded table numbers (#558)', () => {
  function lastData(): Record<string, unknown> {
    const calls = mocks.venueUpdate.mock.calls
    return calls[calls.length - 1][0].data as Record<string, unknown>
  }

  it('saves validated, deduped, sorted swiftPosExcludedTableNumbers', async () => {
    const res = await PUT(
      request({ swiftPosExcludedTableNumbers: ['12', 5, '05', '12', '20'] }),
      params,
    )
    expect(res.status).toBe(200)
    expect(lastData()).toMatchObject({
      swiftPosExcludedTableNumbers: ['5', '12', '20'],
    })
  })

  it('clears the exclusions with an empty list and leaves them untouched when omitted', async () => {
    const cleared = await PUT(request({ swiftPosExcludedTableNumbers: [] }), params)
    expect(cleared.status).toBe(200)
    expect(lastData()).toMatchObject({ swiftPosExcludedTableNumbers: [] })

    mocks.venueUpdate.mockClear()
    await PUT(request({ sellsAlcohol: true }), params)
    expect(lastData()).not.toHaveProperty('swiftPosExcludedTableNumbers')
  })

  it('rejects invalid table numbers with 422 and writes nothing', async () => {
    for (const bad of [
      'nope',
      null,
      12,
      ['0'],
      ['abc'],
      [''],
      [-1],
      [1.5],
      [true],
    ]) {
      const res = await PUT(request({ swiftPosExcludedTableNumbers: bad }), params)
      expect(res.status).toBe(422)
      expect((await res.json()).error).toMatch(/INVALID EXCLUDED TABLE NUMBER|MUST BE A LIST/)
    }
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it("lets the venue's own manager save the exclusions", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'MANAGER', venueId: 'venue-1', availableVenueIds: ['venue-1'] },
    })
    const res = await PUT(request({ swiftPosExcludedTableNumbers: ['12'] }), params)
    expect(res.status).toBe(200)
    expect(lastData()).toMatchObject({ swiftPosExcludedTableNumbers: ['12'] })
  })

  it('is consumer-scoped: a receiver keeps its own list and never writes it to the shared source', async () => {
    const receiver = {
      id: 'venue-1',
      name: 'RECEIVER',
      timezone: 'Pacific/Auckland',
      sharingEnabled: true,
      sharingScopes: { swiftpos: true },
      sharedSwiftPosVenueId: 'venue-2',
      sharedSwiftPosVenue: {
        id: 'venue-2',
        name: 'SOURCE VENUE',
        isActive: true,
        deletedAt: null,
        sharingEnabled: true,
        sharingScopes: { swiftpos: true },
        sharedSwiftPosVenueId: null,
        swiftPosBaseUrl: 'http://source:5080',
      },
      swiftPosBaseUrl: null,
    }
    mocks.venueFindUnique.mockResolvedValue(receiver)
    mocks.venueUpdate.mockImplementation(
      async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({
        ...receiver,
        id: where.id,
        ...data,
      }),
    )

    const res = await PUT(request({ swiftPosExcludedTableNumbers: ['12'] }), params)

    expect(res.status).toBe(200)
    const calls = mocks.venueUpdate.mock.calls.filter((c) => c[0].where.id === 'venue-1')
    expect(calls).toHaveLength(1)
    expect(calls[0][0].data).toEqual({ swiftPosExcludedTableNumbers: ['12'] })
    expect(mocks.venueUpdate.mock.calls.some((c) => c[0].where.id === 'venue-2')).toBe(false)
    const body = await res.json()
    expect(body.swiftPosExcludedTableNumbers).toEqual(['12'])
  })
})

describe('PUT /api/admin/venues/[id] — print branding (#538)', () => {
  function lastData(): Record<string, unknown> {
    const calls = mocks.venueUpdate.mock.calls
    return calls[calls.length - 1][0].data as Record<string, unknown>
  }

  it('saves trimmed brand fields and normalises the logo upload reference', async () => {
    const res = await PUT(
      request({
        brandName: '  Harbour Bar  ',
        brandPhone: ' 09 555 0000 ',
        brandEmail: ' hello@harbour.nz ',
        brandWebsite: ' harbour.nz ',
        brandLogoFile: '/api/upload/print-logo.png',
      }),
      params,
    )
    expect(res.status).toBe(200)
    expect(lastData()).toEqual({
      brandName: 'Harbour Bar',
      brandPhone: '09 555 0000',
      brandEmail: 'hello@harbour.nz',
      brandWebsite: 'harbour.nz',
      brandLogoFile: 'print-logo.png',
    })
  })

  it('clears blank/null brand fields and leaves omitted ones untouched', async () => {
    await PUT(
      request({
        brandName: '   ',
        brandEmail: null,
        brandLogoFile: '',
        loadedRosterUrl: 'https://example.org/roster',
      }),
      params,
    )
    expect(lastData()).toEqual({
      brandName: null,
      brandEmail: null,
      brandLogoFile: null,
      loadedRosterUrl: 'https://example.org/roster',
    })
    expect(lastData()).not.toHaveProperty('brandPhone')
    expect(lastData()).not.toHaveProperty('brandWebsite')
  })

  it('rejects invalid email, non-raster/remote logos and over-long fields with 422 and writes nothing', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ brandEmail: 'not-an-email' }, 'PRINT BRAND EMAIL IS NOT A VALID EMAIL'],
      [{ brandLogoFile: 'https://evil.example/logo.png' }, 'PRINT BRAND LOGO MUST BE AN UPLOADED'],
      [{ brandLogoFile: 'logo.svg' }, 'PRINT BRAND LOGO MUST BE AN UPLOADED'],
      [{ brandName: 'N'.repeat(101) }, 'PRINT BRAND NAME MUST BE 100 CHARACTERS OR FEWER'],
      [{ brandPhone: 123 }, 'PRINT BRAND PHONE MUST BE TEXT'],
    ]
    for (const [payload, expected] of cases) {
      const res = await PUT(request(payload), params)
      expect(res.status).toBe(422)
      expect((await res.json()).error).toContain(expected)
    }
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it("lets the venue's own manager save the branding and returns the fields", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'MANAGER', venueId: 'venue-1', availableVenueIds: ['venue-1'] },
    })
    mocks.venueUpdate.mockResolvedValue({
      id: 'venue-1',
      brandName: 'Harbour Bar',
      brandLogoFile: 'print-logo.png',
    })
    const res = await PUT(request({ brandName: 'Harbour Bar', brandLogoFile: 'print-logo.png' }), params)
    expect(res.status).toBe(200)
    expect(lastData()).toEqual({ brandName: 'Harbour Bar', brandLogoFile: 'print-logo.png' })
    const body = await res.json()
    expect(body.brandName).toBe('Harbour Bar')
    expect(body.brandLogoFile).toBe('print-logo.png')
  })

  it('is 403 for a manager of another venue and writes nothing', async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'MANAGER', venueId: 'venue-2', availableVenueIds: ['venue-2'] },
    })
    const res = await PUT(request({ brandName: 'Harbour Bar' }), params)
    expect(res.status).toBe(403)
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })
})

describe('PUT /api/admin/venues/[id] — SwiftPOS gift-card mapping (#568 Phase 2)', () => {
  function lastData(): Record<string, unknown> {
    const calls = mocks.venueUpdate.mock.calls
    return calls[calls.length - 1][0].data as Record<string, unknown>
  }

  it('saves the strictly validated consumer-scoped config on the venue', async () => {
    const res = await PUT(
      request({
        swiftPosGiftCardConfig: {
          enabled: true,
          syncStartDate: '2026-12-01',
          purchaseProductCodes: ['gc-1'],
          purchaseMasterGroups: ['12'],
          redemptionMediaIds: ['3'],
          media: [
            { mediaId: '1', mediaName: 'EFTPOS', fundingSource: 'ON_SITE' },
            {
              mediaId: '2',
              mediaName: 'Board Room Charge',
              fundingSource: 'OTHER',
              label: 'Board Room',
            },
          ],
        },
      }),
      params,
    )
    expect(res.status).toBe(200)
    expect(lastData()).toEqual({
      swiftPosGiftCardConfig: {
        version: 1,
        enabled: true,
        syncStartDate: '2026-12-01',
        purchaseProductCodes: ['GC-1'],
        purchaseMasterGroups: ['12'],
        redemptionMediaIds: ['3'],
        media: [
          { mediaId: '1', mediaName: 'EFTPOS', fundingSource: 'ON_SITE', label: null },
          {
            mediaId: '2',
            mediaName: 'Board Room Charge',
            fundingSource: 'OTHER',
            label: 'Board Room',
          },
        ],
      },
    })
  })

  it('clears the mapping to NULL for null or an empty config', async () => {
    const cleared = await PUT(request({ swiftPosGiftCardConfig: null }), params)
    expect(cleared.status).toBe(200)
    expect(lastData()).toEqual({ swiftPosGiftCardConfig: 'DbNull' })

    await PUT(
      request({
        swiftPosGiftCardConfig: {
          enabled: false,
          syncStartDate: null,
          purchaseProductCodes: [],
          purchaseMasterGroups: [],
          redemptionMediaIds: [],
          media: [],
        },
      }),
      params,
    )
    expect(lastData()).toEqual({ swiftPosGiftCardConfig: 'DbNull' })
  })

  it.each([
    [{ media: [{ mediaId: '1', fundingSource: 'UNMAPPED' }] }, 'FUNDING SOURCE MUST BE ONE OF'],
    [{ media: [{ mediaId: '1', fundingSource: 'OTHER' }] }, 'NEEDS A READABLE LABEL FOR OTHER'],
    [{ syncStartDate: '2026-02-30' }, 'SYNC START DATE MUST BE YYYY-MM-DD'],
    [{ purchaseProductCodes: 'GC-1' }, 'PURCHASE PRODUCTS MUST BE A LIST'],
    [
      {
        media: [
          { mediaId: '1', fundingSource: 'ON_SITE' },
          { mediaId: '1', fundingSource: 'WOOCOMMERCE' },
        ],
      },
      'MAPPED MORE THAN ONCE',
    ],
  ])('rejects an invalid mapping with 422 and writes nothing', async (payload, message) => {
    const res = await PUT(request({ swiftPosGiftCardConfig: payload }), params)
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain(message)
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it('keeps the mapping local when the venue receives a shared SwiftPOS connection', async () => {
    const SOURCE_SWIFT = {
      id: 'venue-2',
      name: 'SOURCE VENUE',
      isActive: true,
      deletedAt: null,
      sharingEnabled: true,
      sharingScopes: { swiftpos: true },
      sharedSwiftPosVenueId: null,
      swiftPosBaseUrl: 'http://source:5080',
      swiftPosAuthMode: 'NONE',
      swiftPosAuthToken: null,
      swiftPosTokenUpdatedAt: null,
      swiftPosTradingDayStart: '06:00',
      swiftPosSalesPullTime: '06:05',
      swiftPosSalesRefreshMinutes: 5,
      swiftPosDocketRefreshSeconds: 5,
    }
    mocks.venueFindUnique.mockResolvedValue({
      id: 'venue-1',
      name: 'RECEIVER',
      timezone: 'Pacific/Auckland',
      latitude: null,
      longitude: null,
      locationLabel: null,
      sharingEnabled: true,
      sharingScopes: { swiftpos: true },
      sharedWooVenueId: null,
      sharedIvvyVenueId: null,
      sharedSwiftPosVenueId: 'venue-2',
      sharedSwiftPosVenue: SOURCE_SWIFT,
      sharedLocationVenueId: null,
      sharedLocationVenue: null,
      swiftPosBaseUrl: null,
      swiftPosAuthMode: 'NONE',
      swiftPosAuthToken: null,
      swiftPosTokenUpdatedAt: null,
      swiftPosTradingDayStart: '06:00',
      swiftPosSalesPullTime: '06:05',
      swiftPosSalesRefreshMinutes: 5,
      swiftPosDocketRefreshSeconds: 5,
    })

    const res = await PUT(
      request({ swiftPosGiftCardConfig: { enabled: true, purchaseProductCodes: ['GC-1'] } }),
      params,
    )
    expect(res.status).toBe(200)
    const localCall = mocks.venueUpdate.mock.calls.find(
      (call) => call[0].where.id === 'venue-1',
    )
    expect(localCall![0].data).toEqual({
      swiftPosGiftCardConfig: expect.objectContaining({
        enabled: true,
        purchaseProductCodes: ['GC-1'],
      }),
    })
    const sourceCall = mocks.venueUpdate.mock.calls.find(
      (call) => call[0].where.id === 'venue-2',
    )
    expect(sourceCall).toBeUndefined()
  })
})

describe('PUT /api/admin/venues/[id] — review request settings (#537)', () => {
  function lastData(): Record<string, unknown> {
    const calls = mocks.venueUpdate.mock.calls
    return calls[calls.length - 1][0].data as Record<string, unknown>
  }

  it('saves an http(s) Google review URL and clears it on blank', async () => {
    const saved = await PUT(request({ googleReviewUrl: 'https://g.page/r/harbour/review' }), params)
    expect(saved.status).toBe(200)
    expect(lastData()).toMatchObject({ googleReviewUrl: 'https://g.page/r/harbour/review' })

    const cleared = await PUT(request({ googleReviewUrl: '  ' }), params)
    expect(cleared.status).toBe(200)
    expect(lastData()).toMatchObject({ googleReviewUrl: null })
  })

  it('rejects a non-http(s) Google review URL with 422 before writing', async () => {
    for (const bad of ['javascript:alert(1)', 'ftp://example.com/review', 'not a url']) {
      const res = await PUT(request({ googleReviewUrl: bad }), params)
      expect(res.status).toBe(422)
    }
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it('clamps the cooldown 1-365, resets blank/null to 30 and rejects non-numeric values', async () => {
    expect((await PUT(request({ reviewRequestCooldownDays: 45 }), params)).status).toBe(200)
    expect(lastData()).toMatchObject({ reviewRequestCooldownDays: 45 })

    expect((await PUT(request({ reviewRequestCooldownDays: 999 }), params)).status).toBe(200)
    expect(lastData()).toMatchObject({ reviewRequestCooldownDays: 365 })

    expect((await PUT(request({ reviewRequestCooldownDays: 0 }), params)).status).toBe(200)
    expect(lastData()).toMatchObject({ reviewRequestCooldownDays: 1 })

    expect((await PUT(request({ reviewRequestCooldownDays: '' }), params)).status).toBe(200)
    expect(lastData()).toMatchObject({ reviewRequestCooldownDays: 30 })

    expect((await PUT(request({ reviewRequestCooldownDays: null }), params)).status).toBe(200)
    expect(lastData()).toMatchObject({ reviewRequestCooldownDays: 30 })

    expect((await PUT(request({ reviewRequestCooldownDays: 'abc' }), params)).status).toBe(422)
  })
})
