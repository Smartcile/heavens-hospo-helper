import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, markSecretBrokerTest, secretBrokerTestCooldown, testSecretBroker } =
  vi.hoisted(() => ({
    getServerSession: vi.fn(),
    markSecretBrokerTest: vi.fn(),
    secretBrokerTestCooldown: vi.fn(() => 0),
    testSecretBroker: vi.fn(),
  }))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/automation/secret-broker.server', () => ({
  markSecretBrokerTest,
  secretBrokerTestCooldown,
  testSecretBroker,
}))

import { POST } from './route'

vi.mock('@/lib/permissions', async () => {
  const { NextResponse } = await import('next/server')
  const systemKey = (key?: string) =>
    String(key ?? '').startsWith('settings.') ||
    key === 'team.staff.purge' ||
    key === 'bookings.bookings.override'
  const allowed = (
    session: { user?: { role?: string } } | null | undefined,
    key?: string,
  ) => {
    if (!session) return false
    const role = session.user?.role
    if (role === 'ADMIN') return true
    if (role === 'MANAGER') return !systemKey(key)
    return false
  }
  const deny = (session: unknown) =>
    NextResponse.json(
      { error: session ? 'Forbidden' : 'Unauthorized' },
      { status: session ? 403 : 401 },
    )
  return {
    guardGlobalAccess: vi.fn(async (session: { user?: { role?: string } } | null, key?: string) =>
      allowed(session, key) ? null : deny(session),
    ),
    guardAccess: vi.fn(async (session: { user?: { role?: string } } | null, _req: unknown, key?: string) =>
      allowed(session, key) ? null : deny(session),
    ),
    sessionHasPermissionAnywhere: vi.fn(async (session: { user?: { role?: string } } | null, key?: string) =>
      allowed(session, key),
    ),
    staffHasPermission: vi.fn(async () => true),
    canAccess: vi.fn(async (session: { user?: { role?: string } } | null, _req: unknown, key?: string) =>
      allowed(session, key),
    ),
    canAccessAtVenue: vi.fn(async () => true),
    resolveAccess: (grants: string[], key: string) => grants.includes(key),
    effectiveGrants: vi.fn(async () => ({ grants: [] })),
    guardFtpManage: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.integrations.manage') ? null : deny(session),
    ),
    canManageFtp: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.integrations.manage'),
    ),
    canManageVenueSharing: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.sharing.manage'),
    ),
    guardVenueSharingManage: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.sharing.manage') ? null : deny(session),
    ),
    sessionGrantedAreas: vi.fn(async () => []),
  }
})

const ADMIN = { user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } }
const MANAGER = { user: { id: 'u2', role: 'MANAGER', venueId: 'v1' } }

function req(body: Record<string, unknown> | null) {
  return new NextRequest('http://localhost/api/admin/automation/secret-broker/test', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    ...(body === null ? {} : { body: JSON.stringify(body) }),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  secretBrokerTestCooldown.mockReturnValue(0)
  testSecretBroker.mockResolvedValue({
    ok: true,
    broker: 'vaultwarden',
    fields: { username: true, password: true, totp: false, notes: false },
    durationMs: 42,
  })
})

describe('POST /api/admin/automation/secret-broker/test', () => {
  it('is 401 without a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await POST(req({ secretRef: 'vaultwarden://item/x' }))
    expect(res.status).toBe(401)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(testSecretBroker).not.toHaveBeenCalled()
  })

  it('is ADMIN only', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await POST(req({ secretRef: 'vaultwarden://item/x' }))
    expect(res.status).toBe(403)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(testSecretBroker).not.toHaveBeenCalled()
  })

  it('rejects a missing or blank reference', async () => {
    expect((await POST(req({}))).status).toBe(422)
    expect((await POST(req({ secretRef: '   ' }))).status).toBe(422)
    expect((await POST(req(null))).status).toBe(422)
    expect(testSecretBroker).not.toHaveBeenCalled()
    expect(markSecretBrokerTest).not.toHaveBeenCalled()
  })

  it('throttles repeated tests per process', async () => {
    secretBrokerTestCooldown.mockReturnValue(4_200)
    const res = await POST(req({ secretRef: 'vaultwarden://item/BIDFOOD' }))
    expect(res.status).toBe(429)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(res.headers.get('Retry-After')).toBe('5')
    expect(await res.json()).toEqual({ error: 'TEST COOLDOWN — RETRY IN 5s' })
    expect(testSecretBroker).not.toHaveBeenCalled()
    expect(markSecretBrokerTest).not.toHaveBeenCalled()
  })

  it('returns metadata only and never a credential value', async () => {
    const res = await POST(req({ secretRef: '  vaultwarden://item/BIDFOOD  ' }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({
      ok: true,
      broker: 'vaultwarden',
      fields: { username: true, password: true, totp: false, notes: false },
      durationMs: 42,
    })
    expect(Object.keys(body).sort()).toEqual(['broker', 'durationMs', 'fields', 'ok'])
    expect(Object.values(body.fields).every((value) => typeof value === 'boolean')).toBe(true)
    expect(testSecretBroker).toHaveBeenCalledWith('vaultwarden://item/BIDFOOD')
    expect(markSecretBrokerTest).toHaveBeenCalledTimes(1)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })

  it('passes a typed failure through as metadata', async () => {
    testSecretBroker.mockResolvedValue({
      ok: false,
      broker: 'vaultwarden',
      error: 'VAULT_UNAVAILABLE',
      message: 'LOGIN FAILED — [REDACTED]',
      durationMs: 12,
    })

    const res = await POST(req({ secretRef: 'vaultwarden://item/BIDFOOD' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      ok: false,
      broker: 'vaultwarden',
      error: 'VAULT_UNAVAILABLE',
      message: 'LOGIN FAILED — [REDACTED]',
      durationMs: 12,
    })
  })
})
